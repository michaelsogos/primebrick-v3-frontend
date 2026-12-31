/**
 * E2E — M8 KMS custody ceremony chrome: the genesis/anchor ceremony as the
 * platform operator lives it in the browser, plus the custody dashboard.
 *
 * End-user contract under test (ratified in ai-plans/feature-field-security-fle.md
 * piece 11 verbatim + M8 derivations ledgered 2026-12-17):
 *
 *   DASHBOARD (/system/settings/custody):
 *     - pre-ceremony: the UNSEALED state is visible — the platform truthfully
 *       says it cannot protect personal data until the ceremony completes
 *     - post-ceremony: SEALED state, generation, last-ceremony timestamp,
 *       recipient delivery metadata (who confirmed) — NEVER key material:
 *       no passphrase, no share, no confirmation code ever renders
 *     - the ceremony CTA is offered only while unsealed
 *     - mid-ceremony: the pending state is visible and the flow RESUMES —
 *       VL2 confirmations arrive async multi-day by design (piece 11), the
 *       operator never holds a dialog open for days
 *
 *   THE GUIDED CEREMONY (piece 11 ratified shape):
 *     1. recipients step — three custodian emails with explanatory copy
 *        (WHAT/HOW/WHY — never a bare popup)
 *     2. initiate requires STEP-UP MFA — the operator completes the REAL
 *        TOTP ceremony in the browser dialog, never a forged token
 *     3. VL1 — the passphrase is shown in a selection-disabled surface; the
 *        ONLY capture path is the copy button (clipboard API); the first
 *        copy passes VL1 (responsibility transfer is explicit)
 *     4. VL2 — one code input per share; the codes travel inside the REAL
 *        emails (read from the dev mailbox — fake-brevo captures, the same
 *        surface the custodian's mail client shows); a wrong code is
 *        rejected without state change; K=2 correct confirmations commit
 *     5. completion state closes the guided flow
 *
 * Harness doctrine: the actor is ephemeral and role-granted (`kms.initialize`
 * + the custody access leaf — never the isAdmin bypass: the permission wiring
 * itself is under test). The platform is reset to the honest pre-ceremony
 * state per the user-ratified fork A (2026-12-17): the write-once anchor row
 * and the volatile ceremony state are deleted, the mesh root is NEVER touched
 * (genesis adoption re-wraps the SAME root — zero ciphertext at risk). KMS is
 * spawned by the spec itself (M2 pattern) AFTER the reset, so its boot
 * observes the truthful pre-ceremony state — RAM-cached status can never lie.
 *
 * Locators use data-testid exclusively (brittle-on-purpose convention).
 */
import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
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

/** Custodian mailboxes — the dev mailbox is fake-brevo; the codes the
 *  operator pastes are read from the real rendered emails, exactly like a
 *  custodian reading their own mail client. */
assertDestructiveSpecGuard("system-custody-ceremony");
const CUSTODIANS = [
  testMailbox(`e2ecustodian1-${Date.now()}`),
  testMailbox(`e2ecustodian2-${Date.now()}`),
  testMailbox(`e2ecustodian3-${Date.now()}`),
];

/** The operator holds exactly what the ceremony needs — least privilege on
 *  purpose: the custody access leaf (page visibility) and the ratified
 *  kms.initialize permission family member the ceremony routes declare. */
const OPERATOR_PERMISSIONS = [
  "access.system.settings.custody",
  "kms.initialize",
];

let totpSecret = "";
let kmsProc: ChildProcess | null = null;
let capturedPassphrase = "";
const custodianCodes = new Map<string, string>();

test.describe.configure({ mode: "serial" });
test.setTimeout(300_000); // KMS boot + real email pipeline + browser ceremony — same budget class as job-chain-live
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

/** Browser login for the MFA-enrolled operator — password first, then the
 *  genuine TOTP challenge. The same screens any operator with MFA drives. */
async function loginAsOperator(page: Page): Promise<void> {
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  await page.getByTestId("login-username-input").fill(process.env.E2E_FLE_USERNAME ?? "");
  await page.getByTestId("login-password-input").fill(process.env.E2E_FLE_PASSWORD ?? "");
  await page.getByTestId("login-submit-button").click();
  const mfaCodeInput = page.getByTestId("mfa-code-input");
  await mfaCodeInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  await mfaCodeInput.fill(generateTotp(totpSecret));
  try {
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  } catch {
    await page.getByTestId("mfa-verify-button").click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  }
}

/** The user-ratified reset (fork A, 2026-12-17): delete the write-once anchor
 *  row and the volatile pending-ceremony state — the mesh root is never
 *  touched, so the re-ceremony re-wraps the SAME root material and no
 *  ciphertext is ever orphaned. Dev ends strictly better than it started:
 *  today the anchor's passphrase distribution is lost (the vault is sealed
 *  with a key nobody holds); after the spec the distribution is real. */
async function resetCustodyToPreCeremony(): Promise<void> {
  const pool = getPool();
  await pool.query(`DELETE FROM kms.root_anchor`);
  await pool.query(`DELETE FROM kms.ceremony_ledger`);
  const redis = spawnSync("docker", ["exec", "primebrick-redis", "redis-cli", "DEL", "kms:ceremony:pending"], {
    encoding: "utf8",
    timeout: WAIT_BUDGET_MS,
  });
  expect(redis.status, "the volatile ceremony state delete reaches redis").toBe(0);
}

/** Spawn the real KMS service against the dev substrate — the M2 pattern:
 *  the spec owns the process, KMS_FIXTURE=1 is the dev-only mailbox debug
 *  channel, and the boot happens AFTER the reset so the RAM-cached status
 *  observes the truthful pre-ceremony state. */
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
  // The end-user path is the BE proxy — registration travels NATS and the
  // registry converges asynchronously; poll, never a fixed timer.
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

/** Read the dev mailbox — fake-brevo captures served over its introspection
 *  endpoint, port discovered via the providers row (the same source the
 *  herald reads). The custodian's mail client truth, never a backdoor. */
async function readMailbox(): Promise<Array<{ received_at: number; body: unknown }>> {
  const pool = getPool();
  const prov = await pool.query(`SELECT api_endpoint FROM herald.providers WHERE provider = 'brevo'`);
  const endpoint = (prov.rows[0]?.api_endpoint as string | null) ?? "";
  if (!endpoint) return [];
  const caps = await (await fetch(`${endpoint}/__captures`)).text().then((t) => extJsonParse<unknown>(t));
  return caps as Array<{ received_at: number; body: unknown }>;
}

/** Poll the mailbox until all three custodian shares arrive, then extract
 *  each confirmation code from the rendered email body — the same hex token
 *  the custodian would copy out of their mail client. */
async function awaitCustodianEmails(): Promise<void> {
  const deadline = Date.now() + WAIT_BUDGET_MS * 4;
  while (Date.now() < deadline) {
    const caps = await readMailbox();
    for (const custodian of CUSTODIANS) {
      if (custodianCodes.has(custodian)) continue;
      const mail = caps.find((c) => extJsonStringify(c.body ?? {}).includes(custodian));
      if (!mail) continue;
      const text = extJsonStringify(mail.body ?? {});
      // Extraction hardened against the two false-positive classes: uuid
      // first-segments (`xxxxxxxx-xxxx…` — hyphen-bounded) and 8-hex
      // fragments inside the base64url SHARE token (boundary chars `-`/`_`
      // are word-adjacent for `\b`). The code is a standalone rendered
      // token — never adjacent to base64url alphabet characters — so the
      // negative boundary class `[A-Za-z0-9_-]` isolates exactly it.
      const match = text.match(/(?<![A-Za-z0-9_-])[0-9a-f]{8}(?![A-Za-z0-9_-])/);
      if (match) custodianCodes.set(custodian, match[0]);
    }
    if (custodianCodes.size === CUSTODIANS.length) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  expect(custodianCodes.size, `all three custodian emails arrive in the dev mailbox (got ${custodianCodes.size}/3)`).toBe(CUSTODIANS.length);
}

/** Drive the recipients step of the guided dialog — shared by the initiation
 *  test; kept tiny and explicit so the serial flow reads like the operator's
 *  own story. */
async function fillRecipients(page: Page): Promise<void> {
  await page.getByTestId("ceremony-recipient-input-1").locator("input").first().fill(CUSTODIANS[0]);
  await page.getByTestId("ceremony-recipient-input-2").locator("input").first().fill(CUSTODIANS[1]);
  await page.getByTestId("ceremony-recipient-input-3").locator("input").first().fill(CUSTODIANS[2]);
}

test.describe("system custody — the KMS ceremony chrome (M8)", () => {
  test.beforeAll(async () => {
    console.log("[m8-probe] step: createE2eFleActor");
    await createE2eFleActor();
    console.log("[m8-probe] step: updateE2eRolePermissions");
    await updateE2eRolePermissions(FLE_ROLE, OPERATOR_PERMISSIONS);
    // TOTP enrollment through the REAL ceremony — same fixture shape as the
    // M7.1 oblivion suite: the secret comes out of the platform response.
    const cookie = await loginE2eActorCookie(process.env.E2E_FLE_USERNAME ?? "", process.env.E2E_FLE_PASSWORD ?? "");
    const headers = { "content-type": "application/json", cookie };
    const begin = await fetch(`${BE_BASE}/api/v1/auth/mfa/enroll/begin`, { method: "POST", headers, body: extJsonStringify({ current_password: process.env.E2E_FLE_PASSWORD ?? "" }) });
    const beginBody = await begin.text().then((t) => extJsonParse<{ secret?: string; enrollment_token?: string; recovery_codes?: string[] }>(t));
    expect(begin.ok, `enroll/begin succeeds through the real ceremony (got ${begin.status})`).toBe(true);
    totpSecret = beginBody.secret as string;
    const finish = await fetch(`${BE_BASE}/api/v1/auth/mfa/enroll/finish`, {
      method: "POST",
      headers,
      body: extJsonStringify({ enrollment_token: beginBody.enrollment_token, passcode: generateTotp(totpSecret), recovery_echo: (beginBody.recovery_codes ?? [])[0], label: "e2e-custody" }),
    });
    expect(finish.ok, `enroll/finish completes the real ceremony (got ${finish.status})`).toBe(true);
    // The ratified reset, THEN the boot — ordering is contract.
    console.log("[m8-probe] step: resetCustodyToPreCeremony");
    await resetCustodyToPreCeremony();
    console.log("[m8-probe] step: bootKms");
    await bootKms();
    console.log("[m8-probe] beforeAll complete");
  });

  test.afterAll(async () => {
    if (kmsProc) {
      try { kmsProc.kill("SIGTERM"); } catch { /* already down */ }
      kmsProc = null;
    }
    // SAFETY NET — the ratified fork-A promise to the user: a mid-run death
    // must never leave dev unsealed. If the anchor row is missing (spec
    // crashed mid-ceremony), complete a REAL ceremony through the real API
    // so dev ends sealed with a real distribution — strictly better than
    // the orphaned pre-reset state. The repair script is idempotent and
    // brute-forces mid-flight pending states; it boots and kills its own
    // KMS instance. Failure here is LOUD, never swallowed silently.
    try {
      const pool = getPool();
      const anchorCheck = await pool.query("select count(*)::int as n from kms.root_anchor");
      if ((anchorCheck.rows[0]?.n ?? 0) === 0) {
        console.log("[m8] afterAll: anchor missing — running the custody repair net");
        const repairScript = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "primebrick-workspace", "scripts", "fle-m8-custody-repair.mjs");
        const repair = spawnSync("node", [repairScript], { encoding: "utf8", timeout: 180_000 });
        console.log(`[m8] repair net stdout: ${(repair.stdout ?? "").slice(-400)}`);
        if (repair.status !== 0) {
          console.error(`[m8] REPAIR NET FAILED — DEV MAY BE UNSEALED: ${(repair.stderr ?? "").slice(-400)}`);
        }
      }
    } catch (err) {
      console.error("[m8] afterAll repair net error — DEV MAY BE UNSEALED:", err);
    }
    await updateE2eRolePermissions(FLE_ROLE, []);
    await destroyE2eFleActor();
  });

  test("dashboard pre-ceremony — the unsealed truth is visible and the ceremony is offered", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("custody-dashboard"), "the custody page exists as a first-class settings surface").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-state-unsealed"),
      "pre-ceremony the dashboard truthfully shows the unsealed state",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-ceremony-start"),
      "the ceremony CTA is offered while the platform is unsealed",
    ).toBeVisible();
    await expect(
      page.getByTestId("custody-state-sealed"),
      "the sealed state is absent before the ceremony",
    ).toHaveCount(0);
  });

  test("ceremony initiation — recipients, explanatory copy, validation gate, REAL step-up, VL1 copy-forced capture", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });
    await page.getByTestId("custody-ceremony-start").click();
    await expect(
      page.getByTestId("kms-ceremony-dialog"),
      "the guided ceremony dialog opens — never a bare popup",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("ceremony-step-recipients"),
      "the first step collects the custodians",
    ).toBeVisible();
    await expect(
      page.getByTestId("ceremony-recipients-explanation"),
      "the ratified explanatory copy is present — WHAT/HOW/WHY",
    ).toBeVisible();
    // Validation: proceed is impossible before three valid emails exist.
    const proceed = page.getByTestId("ceremony-recipients-continue");
    await expect(proceed, "proceed is gated on three valid recipients").toBeDisabled();
    await fillRecipients(page);
    await expect(proceed).toBeEnabled({ timeout: WAIT_BUDGET_MS });
    await proceed.click();
    // The step-up MFA gate — the ratified kms.initialize protection. The
    // operator completes the REAL TOTP ceremony in the browser dialog.
    const stepUpInput = page.getByTestId("mfa-stepup-code-input");
    await expect(
      stepUpInput,
      "initiate is step-up protected — the real MFA dialog appears",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // The OTP pin-input is a single input behind per-digit cells — fill the
    // testid element directly (crm-customer-anonymize precedent: clicking the
    // cell overlay is an interaction quirk of the pin-input anatomy).
    await stepUpInput.fill(generateTotp(totpSecret));

    // ── VL1 — the copy-forced capture surface (piece 11 ratified shape)
    const passphraseBox = page.getByTestId("ceremony-vl1-passphrase");
    await expect(passphraseBox, "the passphrase surface opens after the verified step-up").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const selectable = await passphraseBox.evaluate((el) => getComputedStyle(el).userSelect);
    expect(selectable, "text selection is DISABLED on the passphrase — the copy button is the only capture path").toBe("none");
    const copyButton = page.getByTestId("ceremony-vl1-copy");
    await expect(copyButton, "the copy button is the capture path").toBeVisible();
    await copyButton.click();
    capturedPassphrase = await page.evaluate(() => navigator.clipboard.readText());
    expect(capturedPassphrase.length, "the clipboard carries the passphrase after the copy click").toBeGreaterThan(16);

    // The copy IS the VL1 ack — the VL2 step opens as its consequence.
    await expect(
      page.getByTestId("ceremony-step-vl2"),
      "the VL2 step opens after the copy-driven VL1 ack",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    for (const [i, custodian] of CUSTODIANS.entries()) {
      await expect(
        page.getByTestId(`ceremony-vl2-input-${i + 1}`),
        `share ${i + 1} has its dedicated code input`,
      ).toBeVisible();
      await expect(
        page.getByTestId(`ceremony-vl2-recipient-${i + 1}`),
        `share ${i + 1} is labeled with its custodian`,
      ).toContainText(custodian);
    }
  });

  test("ceremony resumption + VL2 — the pending state survives a fresh session; mailbox codes reach the threshold commit", async ({ page }) => {
    // A FRESH browser session — the operator returns later, exactly like the
    // ratified multi-day VL2 shape. The dashboard must show the pending
    // ceremony and let the flow resume where custody left it.
    await loginAsOperator(page);
    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByTestId("custody-state-pending"),
      "the dashboard truthfully shows the mid-ceremony pending state",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await page.getByTestId("custody-ceremony-resume").click();
    await expect(
      page.getByTestId("ceremony-step-vl2"),
      "the resumed dialog lands on the VL2 step — never a restart, never the passphrase again",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("ceremony-vl1-passphrase"),
      "the passphrase is never re-shown after the VL1 ack",
    ).toHaveCount(0);

    // The codes travel inside the REAL emails — read the dev mailbox like a
    // custodian reading their own mail client.
    await awaitCustodianEmails();

    // A wrong code is rejected without state change — the machine validates
    // fingerprints, never shapes.
    const input1 = page.getByTestId("ceremony-vl2-input-1");
    await input1.locator("input").first().fill("deadbeef");
    await page.getByTestId("ceremony-vl2-confirm-1").click();
    await expect(
      page.getByTestId("ceremony-vl2-error-1"),
      "a wrong code is rejected with a visible error",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });

    // K=2 correct confirmations — the threshold commit happens on the second.
    const code1 = custodianCodes.get(CUSTODIANS[0]) as string;
    await input1.locator("input").first().fill(code1);
    await page.getByTestId("ceremony-vl2-confirm-1").click();
    await expect(
      page.getByTestId("ceremony-vl2-confirmed-1"),
      "the first correct confirmation is accepted",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const code2 = custodianCodes.get(CUSTODIANS[1]) as string;
    await page.getByTestId("ceremony-vl2-input-2").locator("input").first().fill(code2);
    await page.getByTestId("ceremony-vl2-confirm-2").click();
    // The threshold commit is synchronous on the K-th acceptance — the VL2
    // step unmounts as the machine reaches committed, so the confirmed-2 chip
    // never visibly renders. The completion surface IS the proof the second
    // confirmation was accepted (empirically observed shape).
    await expect(
      page.getByTestId("ceremony-complete"),
      "the completion state renders after the threshold commit — the second acceptance made flesh",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });

  test("dashboard post-ceremony — sealed truth, recipient metadata, NEVER key material", async ({ page }) => {
    await loginAsOperator(page);
    await page.goto("/system/settings/custody", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByTestId("custody-state-sealed"),
      "post-ceremony the dashboard shows the sealed state",
    ).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(
      page.getByTestId("custody-generation"),
      "the generation is visible",
    ).toContainText("1");
    await expect(
      page.getByTestId("custody-last-ceremony"),
      "the last-ceremony timestamp is visible",
    ).toBeVisible();
    // Recipient delivery metadata — who confirmed, never what they hold.
    for (const custodian of CUSTODIANS.slice(0, 2)) {
      await expect(
        page.getByTestId("custody-recipients-list"),
        "the confirmed custodians appear in the delivery metadata",
      ).toContainText(custodian);
    }
    // The ceremony CTA is gone — re-ceremony at a write-once generation is
    // meaningless, and the dashboard never offers a lie.
    await expect(
      page.getByTestId("custody-ceremony-start"),
      "the ceremony CTA is not offered once sealed",
    ).toHaveCount(0);
    // The negative proof — no key material EVER renders: not the passphrase,
    // not the confirmation codes, nothing the custodians hold.
    const dashboardHtml = await page.getByTestId("custody-dashboard").innerHTML();
    expect(
      dashboardHtml.includes(capturedPassphrase),
      "the passphrase NEVER renders in the dashboard",
    ).toBe(false);
    for (const code of custodianCodes.values()) {
      expect(
        dashboardHtml.includes(code),
        "no confirmation code ever renders in the dashboard",
      ).toBe(false);
    }
  });
});
