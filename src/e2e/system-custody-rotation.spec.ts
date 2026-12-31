/**
 * E2E — M9 KMS rotation ceremony + sweep machinery: the rotation as the
 * platform operator lives it in the browser, the sweep state machine as the
 * platform's own truth, and data readability across the whole cycle.
 *
 * End-user contract under test (ratified in ai-plans/feature-field-security-fle.md
 * piece 10 FINAL SHAPE — 13 punti, contratto mai riaprire — + derivazioni
 * D9.1-D9.8 ledgered 2026-12-17):
 *
 *   THE ROTATION CEREMONY (piece 10.2/10.3 — sempre umana, mai cron):
 *     - the custody dashboard offers rotation to the operator — same guided
 *       chrome as genesis (recipients, REAL step-up TOTP, VL1 copy-forced
 *       passphrase, VL2 mailbox-driven confirmations, K=2 threshold commit)
 *       but rotation copy: the operator is ROTATING the root, not birthing it
 *     - custodian refresh is free-form: the operator may choose DIFFERENT
 *       custodians than genesis — rotation re-distributes from scratch
 *     - a second rotation initiated while one is in-flight is REFUSED
 *       honestly (D9.3 — the state machine is singular by design)
 *
 *   THE SWEEP STATE MACHINE (piece 10.5 fork C ratificata):
 *     - commit enters rotating→sweeping: the dashboard shows the in-progress
 *       rotation with per-schema completion truth — NEVER key material
 *     - owner services rewrap their own <schema>.crypto_keys rows
 *       (event+pull propagation); a DOWN service cannot sweep — the rotation
 *       visibly stays in-progress, never silently completes, never forces
 *       retirement (piece 10.5: retirement MAI forzato — sarebbe data death)
 *     - boot self-heal: when the down service boots, it pulls the rotation
 *       state and executes its pending sweep in background — the rotation
 *       completes WITHOUT any operator action
 *     - retirement happens only after total completion: the old generation
 *       leaves the mesh, the anchor, the rendezvous
 *
 *   DATA READABILITY (piece 10.7 — mixed-generation is a LEGAL steady state):
 *     - a customer written BEFORE the rotation reads correctly DURING the
 *       sweep and AFTER retirement — the window guarantees continuity, the
 *       sweep preserves it, retirement never kills live data
 *     - writes AFTER the commit are born into the NEW generation
 *
 *   THE DR ARITHMETIC (piece 10.2 — la copia-anchor re-wrappata atomicamente):
 *     - after retirement the anchor holds ONLY the new generation, wrapped
 *       with the NEW passphrase — opening it with the ceremony passphrase
 *       yields 32 bytes of root material (the AEAD-intrinsic proof that
 *       disaster recovery would work with the only passphrase anyone holds)
 *
 * Harness doctrine: same shape as the M8 genesis spec — ephemeral role-granted
 * operator (kms.rotate + custody leaf + crm customer permissions — never the
 * isAdmin bypass), KMS owned by the spec (KMS_FIXTURE=1), codes read from the
 * dev mailbox exactly like a custodian. The avalon service is stopped BEFORE
 * the ceremony so the fork-C down-service truth is exercised for real, and
 * restarted mid-suite to prove boot self-heal. Rotation is non-destructive by
 * construction (piece 10): dev ends at generation+1 fully rewrapped — the
 * rehearsal a healthy platform performs routinely.
 *
 * Locators use data-testid exclusively (brittle-on-purpose convention).
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createDecipheriv, scryptSync } from "node:crypto";
import {
  createE2eFleActor,
  destroyE2eFleActor,
  updateE2eRolePermissions,
  loginE2eActorCookie,
} from "./helpers/test-users";
import { generateTotp } from "./helpers/totp";
import { getPool } from "./helpers/db";
import { assertDestructiveSpecGuard, testMailbox } from "./helpers/dev-stack-guard";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";

const FLE_ROLE = "e2e_fle";
const KMS_PORT = 3100;
const BE_BASE = process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
const KMS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "primebrick-us-v3", "kms");
const WORKSPACE_SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "primebrick-workspace", "scripts");
const CRM = "/svc/crm/api/v1/entities/customer";

/** Rotation custodians — deliberately DIFFERENT people than genesis:
 *  custodian refresh is free-form by derivation D9.6. */
assertDestructiveSpecGuard("system-custody-rotation");
const ROTATION_CUSTODIANS = [
  testMailbox(`e2erotcustodian1-${Date.now()}`),
  testMailbox(`e2erotcustodian2-${Date.now()}`),
  testMailbox(`e2erotcustodian3-${Date.now()}`),
];

/** Least privilege on purpose: the custody access leaf, the ratified
 *  kms.rotate permission, and the customer crud + fieldsecurity read leaf
 *  the data-readability proof needs. Never the isAdmin bypass — the
 *  permission wiring itself is under test. */
const OPERATOR_PERMISSIONS = [
  "access.system.settings.custody",
  "kms.rotate",
  "access.crm.*",
  "customer.read.all",
  "customer.read.single",
  "customer.create.single",
  "fieldsecurity.customer.email.read",
];

const TS = Date.now();
const PRE_ROTATION_NAME = `E2E RotPre ${TS}`;
const PRE_ROTATION_EMAIL = testMailbox(`e2erotpre-${TS}`);
const POST_ROTATION_NAME = `E2E RotPost ${TS}`;
const POST_ROTATION_EMAIL = testMailbox(`e2erotpost-${TS}`);

let totpSecret = "";
let kmsProc: ChildProcess | null = null;
let capturedPassphrase = "";
let baselineGeneration = 0;
let storageStoppedBySpec = false;
const custodianCodes = new Map<string, string>();

test.describe.configure({ mode: "serial" });
test.setTimeout(420_000); // ceremony + sweep + service lifecycle — larger budget class than M8
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

/** Browser login for the MFA-enrolled operator — password first, then the
 *  genuine TOTP challenge (M8 spec identical shape). */
async function loginAsOperator(page: Page): Promise<void> {
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  await page.getByTestId("login-username-input").fill(process.env.E2E_FLE_USERNAME ?? "");
  await page.getByTestId("login-password-input").fill(process.env.E2E_FLE_PASSWORD ?? "");
  // Diagnostics-first login postmortem (the run-9 lesson): when the MFA
  // challenge never renders, the ONLY honest evidence is what the wire
  // actually answered — capture it before the wait so a failure carries
  // its own explanation instead of a bare timeout.
  let loginWireEvidence = "<no login response observed>";
  page.on("response", async (res) => {
    if (res.url().includes("/api/v1/auth/login")) {
      loginWireEvidence = `${res.status()} ${(await res.text().catch(() => "<unreadable>")).slice(0, 240)}`;
    }
  });
  await page.getByTestId("login-submit-button").click();
  const mfaCodeInput = page.getByTestId("mfa-code-input");
  try {
    await mfaCodeInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  } catch (err) {
    throw new Error(`mfa-code-input never rendered — wire evidence: ${loginWireEvidence} | url: ${page.url()}`, { cause: err });
  }
  await mfaCodeInput.fill(generateTotp(totpSecret));
  try {
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  } catch {
    await page.getByTestId("mfa-verify-button").click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  }
}

/** Spawn the real KMS service against the dev substrate — the M8/M2 pattern. */
async function bootKms(): Promise<void> {
  kmsProc = spawn("bun", ["src/index.ts"], {
    cwd: KMS_DIR,
    env: { ...process.env, KMS_FIXTURE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let bootLog = "";
  kmsProc.stdout?.on("data", (d) => { bootLog += d; });
  kmsProc.stderr?.on("data", (d) => { bootLog += d; });
  kmsProc.on("error", (e) => { bootLog += `\nSPAWN ERROR: ${e.message}`; });
  kmsProc.on("exit", (code) => { bootLog += `\nPROCESS EXITED code=${code}`; });
  let up = false;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${KMS_PORT}/health`);
      if (res.ok) { up = true; break; }
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  expect(up, `KMS service becomes healthy — boot log tail: ${bootLog.slice(-400)}`).toBe(true);
  let proxyReady = false;
  for (let i = 0; i < 60; i++) {
    try {
      const probe = await fetch(`${BE_BASE}/svc/galahad/api/v1/actions/kms-status`);
      if (probe.status !== 404 && probe.status !== 502 && probe.status !== 503) { proxyReady = true; break; }
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  expect(proxyReady, "KMS becomes reachable through the BE proxy").toBe(true);
}

/** Governed dev-stack lifecycle for the avalon service — the fork-C
 *  down-service actor. The dev-stack manager owns the process truth
 *  (pid files, tree-kill, restart) — never a raw kill by port guess. */
function storageService(action: "stop" | "start"): void {
  const res = spawnSync("node", [join(WORKSPACE_SCRIPTS, "dev-stack.mjs"), action, "avalon"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  expect(res.status, `dev-stack ${action} avalon succeeds: ${(res.stderr ?? "").slice(-200)}`).toBe(0);
}

/** Read the dev mailbox — fake-brevo captures (M8 spec identical shape). */
async function readMailbox(): Promise<Array<{ received_at: number; body: unknown }>> {
  const pool = getPool();
  const prov = await pool.query(`SELECT api_endpoint FROM herald.providers WHERE provider = 'brevo'`);
  const endpoint = (prov.rows[0]?.api_endpoint as string | null) ?? "";
  if (!endpoint) return [];
  const caps = await (await fetch(`${endpoint}/__captures`)).text().then((t) => extJsonParse<unknown>(t));
  return caps as Array<{ received_at: number; body: unknown }>;
}

/** Poll the mailbox until all three rotation custodian shares arrive —
 *  same hardened extraction as M8. */
async function awaitCustodianEmails(): Promise<void> {
  const deadline = Date.now() + WAIT_BUDGET_MS * 4;
  while (Date.now() < deadline) {
    const caps = await readMailbox();
    for (const custodian of ROTATION_CUSTODIANS) {
      if (custodianCodes.has(custodian)) continue;
      const mail = caps.find((c) => extJsonStringify(c.body ?? {}).includes(custodian));
      if (!mail) continue;
      const text = extJsonStringify(mail.body ?? {});
      const match = text.match(/(?<![A-Za-z0-9_-])[0-9a-f]{8}(?![A-Za-z0-9_-])/);
      if (match) custodianCodes.set(custodian, match[0]);
    }
    if (custodianCodes.size === ROTATION_CUSTODIANS.length) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  expect(custodianCodes.size, `all three rotation custodian emails arrive in the dev mailbox (got ${custodianCodes.size}/3)`).toBe(ROTATION_CUSTODIANS.length);
}

async function fillRecipients(page: Page): Promise<void> {
  await page.getByTestId("ceremony-recipient-input-1").locator("input").first().fill(ROTATION_CUSTODIANS[0]);
  await page.getByTestId("ceremony-recipient-input-2").locator("input").first().fill(ROTATION_CUSTODIANS[1]);
  await page.getByTestId("ceremony-recipient-input-3").locator("input").first().fill(ROTATION_CUSTODIANS[2]);
}

/** Create a customer through the REAL governed write path — ciphertext is
 *  genuinely produced by the wrap machinery, never a SQL-inserted fake. */
async function createCustomer(page: Page, displayName: string, email: string): Promise<string> {
  const created = await page.request.post(CRM, {
    data: { entity: { status: "ACTIVE", display_name: displayName, email } },
  });
  expect(created.status(), "the customer create lands through the real write path").toBeLessThan(400);
  const body = extJsonParse<{ uuid?: string; row?: { uuid?: string }; entity?: { uuid?: string } }>(await created.text());
  const uuid = (body.uuid ?? body.row?.uuid ?? body.entity?.uuid) as string;
  expect(uuid, "the create returns the row identity").toBeTruthy();
  return uuid;
}

/** Read the customer back through the real read path — the server-side
 *  decrypt proof: the plaintext comes back only if unwrap works. */
async function readCustomerEmail(page: Page, uuid: string): Promise<string | null> {
  const res = await page.request.get(`${CRM}/${encodeURIComponent(uuid)}`);
  expect(res.status(), "the customer read lands").toBeLessThan(400);
  const body = extJsonParse<{ email?: string; entity?: { email?: string } }>(await res.text());
  return body.email ?? body.entity?.email ?? null;
}

/** DR arithmetic proof — open an anchor blob with the ceremony passphrase
 *  using the same AEAD-intrinsic contract as the machine: scrypt-derived key,
 *  GCM tag verification. Returns the plaintext root bytes or null. */
function openAnchorWithPassphrase(passphrase: string, blob: string): Buffer | null {
  const parts = blob.split(":");
  if (parts.length !== 5 || `${parts[0]}:${parts[1]}` !== "anchorseal:v1") return null;
  const salt = Buffer.from(parts[2], "base64url");
  const iv = Buffer.from(parts[3], "base64url");
  const raw = Buffer.from(parts[4], "base64url");
  if (raw.length < 17) return null;
  const key = scryptSync(passphrase, salt, 32);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]);
  } catch {
    return null;
  }
}

test.describe("system custody — the rotation ceremony + sweep machinery (M9)", () => {
  test.beforeAll(async () => {
    await createE2eFleActor();
    await updateE2eRolePermissions(FLE_ROLE, OPERATOR_PERMISSIONS);
    // TOTP enrollment through the REAL ceremony (M8 spec identical shape).
    const cookie = await loginE2eActorCookie(process.env.E2E_FLE_USERNAME ?? "", process.env.E2E_FLE_PASSWORD ?? "");
    const headers = { "content-type": "application/json", cookie };
    const begin = await fetch(`${BE_BASE}/api/v1/auth/mfa/enroll/begin`, { method: "POST", headers, body: extJsonStringify({ current_password: process.env.E2E_FLE_PASSWORD ?? "" }) });
    const beginBody = await begin.text().then((t) => extJsonParse<{ secret?: string; enrollment_token?: string; recovery_codes?: string[] }>(t));
    expect(begin.ok, `enroll/begin succeeds through the real ceremony (got ${begin.status})`).toBe(true);
    totpSecret = beginBody.secret as string;
    const finish = await fetch(`${BE_BASE}/api/v1/auth/mfa/enroll/finish`, {
      method: "POST",
      headers,
      body: extJsonStringify({ enrollment_token: beginBody.enrollment_token, passcode: generateTotp(totpSecret), recovery_echo: (beginBody.recovery_codes ?? [])[0], label: "e2e-rotation" }),
    });
    expect(finish.ok, `enroll/finish completes the real ceremony (got ${finish.status})`).toBe(true);

    // Precondition truth: the platform is SEALED (rotation rotates, never
    // births — genesis is M8 territory). No reset: rotation is non-destructive
    // by construction, the rehearsal a healthy platform performs routinely.
    const pool = getPool();
    const anchorCheck = await pool.query("select count(*)::int as n, max(generation)::int as gen from kms.root_anchor");
    expect((anchorCheck.rows[0]?.n ?? 0), "the platform is sealed before rotation — genesis is a precondition, never part of this spec").toBeGreaterThan(0);
    baselineGeneration = anchorCheck.rows[0]?.gen ?? 0;
    expect(baselineGeneration, "a baseline generation exists").toBeGreaterThan(0);

    await bootKms();

    // Rehearsal hygiene: a prior incomplete run may have left a pending
    // ceremony mid-flight — resumable BY DESIGN (the volatile channel
    // survives restarts for the ratified multi-day VL2 window), so the
    // platform honestly offers resumption and hides the fresh-start CTA.
    // The operator-honest reset is the abort path itself, never DB
    // surgery: abort-harmless is the ratified recovery semantics.
    // The status read must be an AUTHENTICATED 200 — the proxy answers
    // 401/503 before the service registration lands, and an unexamined
    // non-ok body silently skips the cleanup (the run-3 lesson).
    let statusBody: { ceremony?: unknown } = {};
    let statusReady = false;
    for (let i = 0; i < 30; i++) {
      const statusProbe = await fetch(`${BE_BASE}/svc/galahad/api/v1/actions/kms-status`, { headers: { cookie } });
      if (statusProbe.ok) {
        statusBody = await statusProbe.text().then((t) => extJsonParse<{ ceremony?: unknown }>(t));
        statusReady = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(statusReady, "the authenticated custody status becomes readable through the proxy — registration truth, never a 401 shadow").toBe(true);
    if (statusBody.ceremony !== null && statusBody.ceremony !== undefined) {
      const abort = await fetch(`${BE_BASE}/svc/galahad/api/v1/actions/kms-ceremony-abort`, { method: "POST", headers, body: "{}" });
      expect(abort.ok, `a stale pending ceremony aborts through the operator path — abort-harmless by design (got ${abort.status})`).toBe(true);
    }

    // The fork-C down-service actor: storage is stopped BEFORE the ceremony
    // so its schema cannot sweep — the rotation must visibly stay in-progress.
    storageService("stop");
    storageStoppedBySpec = true;
  });

  test.afterAll(async () => {
    // The platform must never end with a service down because of a spec —
    // storage restart is unconditional, and its boot self-heal completes any
    // pending sweep the suite left mid-flight (the legal mixed state).
    if (storageStoppedBySpec) {
      try {
        storageService("start");
      } catch (err) {
        console.error("[m9] afterAll storage restart failed — DEV HAS STORAGE DOWN:", err);
      }
    }
    if (kmsProc) {
      try { kmsProc.kill("SIGTERM"); } catch { /* already down */ }
      kmsProc = null;
    }
    // Customer cleanup — logical-only refs by doctrine: the sidecar PII
    // custody row dies keyed by customer uuid, never a dangling orphan.
    try {
      const pool = getPool();
      await pool.query(
        `DELETE FROM crm.customers_pii WHERE entity_uuid IN
           (SELECT uuid FROM crm.customers WHERE display_name IN ($1, $2))`,
        [PRE_ROTATION_NAME, POST_ROTATION_NAME],
      );
      await pool.query("DELETE FROM crm.customers WHERE display_name IN ($1, $2)", [PRE_ROTATION_NAME, POST_ROTATION_NAME]);
    } catch (err) {
      console.error("[m9] afterAll customer cleanup error:", err);
    }
    await updateE2eRolePermissions(FLE_ROLE, []);
    await destroyE2eFleActor();
  });

  test("rotation ceremony — dashboard offers rotation, the guided chrome drives recipients/step-up/VL1-copy-forced with rotation truth", async ({ page }) => {
    await loginAsOperator(page);

    // The readability baseline is written BEFORE the rotation — generation-N
    // ciphertext, the exact custody the sweep must preserve.
    const preUuid = await createCustomer(page, PRE_ROTATION_NAME, PRE_ROTATION_EMAIL);
    expect(await readCustomerEmail(page, preUuid), "the pre-rotation customer reads before anything happens").toBe(PRE_ROTATION_EMAIL);

    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("custody-dashboard"), "the custody page exists").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-state-sealed"),
      "pre-rotation the dashboard shows the sealed truth",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-rotation-start"),
      "the rotation CTA is offered to the operator — rotation is a routine human ceremony, always manual",
    ).toBeVisible();

    await page.getByTestId("custody-rotation-start").click();
    await expect(
      page.getByTestId("kms-ceremony-dialog"),
      "the guided ceremony dialog opens — the same chrome inheritance as genesis, never a bare popup",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("ceremony-step-recipients"),
      "the first step collects the custodians",
    ).toBeVisible();

    const proceed = page.getByTestId("ceremony-recipients-continue");
    await expect(proceed, "proceed is gated on three valid recipients").toBeDisabled();
    await fillRecipients(page);
    await expect(proceed).toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await proceed.click();

    // Step-up — the ratified kms.rotate protection, REAL TOTP in the browser.
    const stepUpInput = page.getByTestId("mfa-stepup-code-input");
    await expect(stepUpInput, "rotation initiate is step-up protected").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await stepUpInput.fill(generateTotp(totpSecret));

    // VL1 — the NEW passphrase, copy-forced exactly like genesis.
    const passphraseBox = page.getByTestId("ceremony-vl1-passphrase");
    await expect(passphraseBox, "the new passphrase surface opens after the verified step-up").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const selectable = await passphraseBox.evaluate((el) => getComputedStyle(el).userSelect);
    expect(selectable, "text selection is DISABLED — the copy button is the only capture path").toBe("none");
    await page.getByTestId("ceremony-vl1-copy").click();
    capturedPassphrase = await page.evaluate(() => navigator.clipboard.readText());
    expect(capturedPassphrase.length, "the clipboard carries the new passphrase").toBeGreaterThan(16);

    await expect(
      page.getByTestId("ceremony-step-vl2"),
      "the VL2 step opens after the copy-driven VL1 ack",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // VL2 — mailbox-driven confirmations to the threshold commit.
    await awaitCustodianEmails();
    for (const [i, custodian] of ROTATION_CUSTODIANS.entries()) {
      const input = page.getByTestId(`ceremony-vl2-input-${i + 1}`);
      await expect(input, `share ${i + 1} has its dedicated code input`).toBeVisible();
      if (i < 2) {
        await input.locator("input").first().fill(custodianCodes.get(custodian) ?? "");
        await page.getByTestId(`ceremony-vl2-confirm-${i + 1}`).click();
        if (i + 1 < 2) {
          // the non-committing confirmation leaves the VL2 step in place —
          // the confirmed chip IS the acceptance proof.
          await expect(
            page.getByTestId(`ceremony-vl2-confirmed-${i + 1}`),
            `share ${i + 1} confirmation is accepted`,
          ).toBeVisible({ timeout: WAIT_BUDGET_MS });
        }
        // the committing confirmation (share 2 at K=2) jumps the dialog
        // straight to completion — the chip never renders on it (the M8
        // lesson the comment below already encoded but the loop ignored:
        // the run-10 failure was exactly this self-contradiction).
      }
    }
    // K=2 reached — the commit happens AT the threshold: the completion
    // surface IS the proof (the transient confirmed chip never renders on
    // the committing confirmation — M8 lesson).
    await expect(
      page.getByTestId("ceremony-complete"),
      "the threshold commit completes the rotation ceremony",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("sweeping visibility + readability mid-cycle + new-gen writes + singular-machine refusal", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });

    // The rotation state is visible — and because storage is DOWN, it cannot
    // complete: the sweeping truth persists observably (piece 10.5 ratified:
    // servizio down → rotation resta in sweeping visibile in FE).
    await expect(
      page.getByTestId("custody-rotation-in-progress"),
      "the dashboard shows the in-progress rotation — never silent, never a false completion",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-rotation-schema-pending-avalon"),
      "the avalon schema is visibly pending — the down service cannot sweep",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Data readability mid-cycle — the LEGAL mixed-generation steady state:
    // the pre-rotation customer reads through the window BEFORE any sweep
    // completion is even possible for the whole fleet.
    const preUuidRows = await getPool().query("SELECT uuid FROM crm.customers WHERE display_name = $1", [PRE_ROTATION_NAME]);
    const preUuid = preUuidRows.rows[0]?.uuid as string;
    expect(await readCustomerEmail(page, preUuid), "the pre-rotation customer reads correctly DURING the sweep — the window guarantees continuity").toBe(PRE_ROTATION_EMAIL);

    // New writes post-commit are born into the NEW generation — at-rest proof
    // on the wrapped blob itself (the attacker-view class of evidence).
    const postUuid = await createCustomer(page, POST_ROTATION_NAME, POST_ROTATION_EMAIL);
    const blobRow = await getPool().query(
      `SELECT wrapped_dek FROM crm.crypto_keys WHERE subject_id = $1`,
      [postUuid],
    );
    const blob = blobRow.rows[0]?.wrapped_dek as string;
    expect(blob?.startsWith(`wrapped:v1:${baselineGeneration + 1}:`), `the post-commit write is born into generation ${baselineGeneration + 1} — blob: ${blob?.slice(0, 24)}…`).toBe(true);

    // The singular machine: a second rotation while one is in-flight is
    // REFUSED honestly — never overlapping windows (D9.3).
    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByTestId("custody-rotation-start"),
      "the rotation CTA is NOT offered while a rotation is in-flight — the machine is singular",
    ).toHaveCount(0);
  });

  test("boot self-heal completion + retirement + final truth + DR arithmetic", async ({ page }) => {
    // Boot the downed service — piece 10.5 ratified: boot self-heal pulla lo
    // stato rotation ed esegue lo sweep pendente in background, mai blocking.
    storageService("start");
    storageStoppedBySpec = false;

    // The rotation completes WITHOUT any operator action — retirement only
    // after total completion. Poll the ground truth, never a fixed timer.
    const pool = getPool();
    await expect
      .poll(
        async () => {
          const rows = await pool.query("SELECT count(*)::int as n FROM kms.root_anchor");
          return rows.rows[0]?.n ?? 0;
        },
        {
          message: "retirement completes — the anchor converges to the single live generation after total sweep completion",
          timeout: 240_000,
          intervals: [2000, 3000, 5000],
        },
      )
      .toBe(1);

    await loginAsOperator(page);
    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByTestId("custody-state-sealed"),
      "post-retirement the dashboard returns to the sealed truth",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-generation"),
      "the generation reflects the rotation",
    ).toContainText(`${baselineGeneration + 1}`, { timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-rotation-in-progress"),
      "no rotation is in-flight anymore",
    ).toHaveCount(0);

    // Data readability AFTER retirement — the deepest proof: generation-N
    // ciphertext rewrapped to N+1 reads identically. The data never died.
    const preUuidRows = await pool.query("SELECT uuid FROM crm.customers WHERE display_name = $1", [PRE_ROTATION_NAME]);
    const preUuid = preUuidRows.rows[0]?.uuid as string;
    expect(await readCustomerEmail(page, preUuid), "the pre-rotation customer reads correctly AFTER retirement — the sweep preserved continuity").toBe(PRE_ROTATION_EMAIL);

    // At-rest fleet truth: every live wrapped_dek across every schema is a
    // new-generation blob — the sweep left nothing behind. The census is
    // derived by physical inspection exactly like the implementation does
    // (D9.10) — never a hardcoded list that can drift from reality.
    const censusRows = await pool.query(
      `SELECT table_schema FROM information_schema.tables
       WHERE table_name = 'crypto_keys' AND table_schema NOT IN ('pg_catalog', 'information_schema', 'kms')`,
    );
    const schemas = (censusRows.rows as { table_schema: string }[]).map((r) => r.table_schema);
    expect(schemas.length, "the sweep participant census is non-empty").toBeGreaterThan(0);
    for (const schema of schemas) {
      const stale = await pool.query(
        `SELECT count(*)::int as n FROM ${schema}.crypto_keys WHERE wrapped_dek IS NOT NULL AND substring(wrapped_dek from '^wrapped:v1:([0-9]+):')::int < $1`,
        [baselineGeneration + 1],
      );
      expect(stale.rows[0]?.n ?? 0, `schema ${schema}: zero stale-generation live keys after retirement`).toBe(0);
    }

    // The DR arithmetic — the anchor holds ONLY the new generation and it
    // opens with the ceremony passphrase: disaster recovery works with the
    // only passphrase anyone holds. 32 bytes of root material, AEAD-proven.
    const anchorRows = await pool.query("SELECT generation, wrapped_root FROM kms.root_anchor");
    expect(anchorRows.rows.length, "exactly one generation survives in the anchor").toBe(1);
    const row = anchorRows.rows[0] as { generation: number; wrapped_root: string };
    expect(row.generation, "the surviving generation is the rotation generation").toBe(baselineGeneration + 1);
    const opened = openAnchorWithPassphrase(capturedPassphrase, row.wrapped_root);
    expect(opened, "the anchor opens with the ceremony passphrase — AEAD-intrinsic verification").not.toBeNull();
    expect(opened?.length, "the recovered root is 32 bytes of key material").toBe(32);
  });
});
