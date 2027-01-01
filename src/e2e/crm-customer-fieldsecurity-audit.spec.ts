/**
 * crm-customer-fieldsecurity-audit — M4 slice 4 wire-leak due diligence.
 *
 * The ratified contract (feature-field-security-fle.md — piece 7 punto 11 as
 * EMENDED by the user 2026-12-15, piece 8.5, EXPORT QUESTION CLOSED binding):
 * the audit/version-history surface applies the SAME uniform tri-state
 * doctrine as every other surface, never a special case —
 *
 *   viewer WITH `fieldsecurity.customer.<col>.read` + key alive
 *     → historical values visible in PLAINTEXT (the audit read-path decrypts
 *       server-side; "zero crypto" means zero crypto-MATERIAL on the wire,
 *       never zero-decrypt);
 *   viewer WITHOUT the grant
 *     → the FACT of change per field (the delta KEY is present) with values
 *       ABSENT — locked icon in the UI, never values, never blank;
 *   key destroyed (erased)
 *     → values absent for anyone — physics, not permission. NOT exercised
 *       here: the obliteration path is piece 9, not yet implemented — no
 *       end-user path can produce the erased state in v1 (coverage is
 *       demanded to the decrypt-seam unit level). Honest scope note, never
 *       hidden.
 *
 * In EVERY case: ciphertext (`enc:v1`) NEVER on the wire, in no response
 * shape, in no UI surface.
 *
 * The export contract (binding: "what holds for read holds for export — the
 * permission decides"): `customer.export` is the entity-level ACTION grant;
 * `fieldsecurity.customer.<col>.export` is DATA ACCESS in the export channel.
 * Two users with the action export the same file — the secured column appears
 * only for the leaf-holder. `.read` NEVER suffices for export; export-without-
 * read is absurd but LEGAL (orthogonal data-access channels).
 *
 * The clone contract: duplicate is an entity-level WRITE operation — the
 * clone always copies everything server-side (write/read orthogonal by
 * construction); reading the clone is then gated per-actor as anywhere.
 * This suite is the FIRST end-to-end proof of the re-seal: the clone's
 * ciphertext must be FRESH (different bytes — random-nonce re-seal under
 * the clone's own key, never a verbatim copy) yet decrypt to the SAME
 * plaintext for a granted reader — a re-seal under the wrong subject would
 * be silent functional data-loss.
 *
 * xlsx note: csv and xlsx are written in the SAME generation pass (the same
 * positional rowData feeds both writers) — csv evidence covers the shared
 * pass; html is a separate engine and is asserted directly. xlsx binary
 * verification is delegated to the prova del 9 (zip/deflate — not greppable).
 *
 * Actor: dedicated `e2e_fle_audit_user` / role `e2e_fle_audit` — NEVER the
 * shield-rendering suite's actor: playwright is fullyParallel and two files
 * minting the same fixed-name actor would race the shared DB rows.
 */
import { test, expect } from "@playwright/test";
import { loginAsFleAuditUser } from "./helpers/admin-login";
import {
  createE2eFleAuditActor,
  destroyE2eFleAuditActor,
  updateE2eRolePermissions,
  FLE_AUDIT_BASE_PERMISSIONS,
  FLE_AUDIT_ROLE_NAME,
} from "./helpers/test-users";
import { getPool } from "./helpers/db";
import { extJsonParse } from "@primebrick/core/ext-json";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const TS = Date.now();
const DISPLAY_NAME = `E2E FleAudit ${TS}`;
const EMAIL = `e2e-fleaudit-${TS}@example.com`;
const UPDATED_EMAIL = `e2e-fleaudit-updated-${TS}@example.com`;
const TAX_CODE = `FLEAUDIT${TS}TAX`;

const CRM_BASE = "/svc/crm/api/v1/entities";
const SHIELD = "secured-field-shield";

type AuditEntry = {
  uuid: string;
  action: string;
  delta: Record<string, Record<string, unknown>>;
};

/** Parse an audit wire response tolerantly — the page envelope has used
 *  both `rows` and `data` across the platform (the lifecycle spec reads
 *  both); the assertions never depend on the envelope key itself. */
async function fetchAuditEntries(page: import("@playwright/test").Page, uuid: string): Promise<{ raw: string; entries: AuditEntry[] }> {
  const res = await page.request.get(`${CRM_BASE}/customer/${uuid}/audit?page=1&limit=50`);
  expect(res.status(), "the audit endpoint serves the actor (customer.read.audit is in the base set)").toBe(200);
  const raw = await res.text();
  const body = extJsonParse<{ rows?: AuditEntry[]; data?: AuditEntry[] }>(raw);
  const entries = body.rows ?? body.data ?? [];
  expect(entries.length, "the seeded customer has audit entries (INSERT + UPDATE at minimum)").toBeGreaterThan(0);
  return { raw, entries };
}

/**
 * The disease this suite's UI driving is armored against — the hydration
 * race. The dev stack SSRs the shell fast, then hydration must wait for the
 * module waterfall; interacting with the SSR DOM before it hits dead
 * handlers: the fill lands in inputs that hydration then rebinds empty, the
 * click reaches no listener at all. In the edge era the race is systemic,
 * not marginal — the dev module waterfall through the edge measured in this
 * lane (P14-EXEC: 2776 module requests for the customers list, first row at
 * 4.1-5.2s best-case) stretches hydration seconds past the SSR paint, and
 * host memory pressure (the host is shared across parallel lanes) stretches
 * it further at random.
 */
/**
 * Hydration-race-resilient action — doctrine e2e-browser-session.md verbatim:
 * "if a click may have raced hydration, retry the click inside the poll until
 * the expected element mounts". A click landing before hydration is a no-op
 * by construction (no listener is bound yet), so retrying is safe; the loop
 * ends the moment the expected effect mounts, never after. This is the
 * edge-era answer to the dev module waterfall — correct under arbitrary host
 * pressure, without weakening a single assertion.
 */
async function actUntilMounted(
  act: () => Promise<void>,
  mounted: () => Promise<boolean>,
  { attempts = 12, settleMs = 2_500 }: { attempts?: number; settleMs?: number } = {},
): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if (await mounted()) return;
    // Actions attempted before hydration throw or hang on dead surfaces —
    // expected, never a failure: the next attempt runs a little more hydrated.
    await act().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    if (await mounted()) return;
  }
  // The caller's own assertion fails with its message — the loop never hides it.
}

/**
 * The async export channel (architettura P8 ratificata 2026-12-27 — the sync
 * GET stream is dead, 405 EXPORT_CHANNEL_MIGRATED): the POST returns a 202
 * ack carrying the generation identity and nothing else; Blaise pulls the
 * rows service-to-service under the REQUESTER's permission context, renders
 * with its own template and deposits the file in the requester's Downloads;
 * the bytes are read back through avalon's user-context presigned ticket.
 * The content contract is unchanged — only the delivery is asynchronous.
 *
 * The permission context is captured when the requester's SESSION was minted
 * (P8 measured live): a permission change is visible only to a session born
 * after it — every grant mutation in this suite is followed by a re-login,
 * and the generation inherits exactly that snapshot.
 */
async function exportAndDownload(page: import("@playwright/test").Page, fileType: "csv" | "html"): Promise<string> {
  const submit = await page.request.post(`${CRM_BASE}/customer/export`, {
    data: { file_type: fileType },
  });
  expect(submit.status(), "the export submit is an immediate async ack (202), never a file stream").toBe(202);
  const ack = extJsonParse<{ generation_uuid?: string; uuid?: string }>(await submit.text());
  const generationId = ack.generation_uuid ?? ack.uuid;
  expect(generationId, "the ack carries the generation identity").toBeTruthy();

  const pool = getPool();
  const doneDeadline = Date.now() + 300_000;
  let objectUuid = "";
  while (Date.now() < doneDeadline) {
    const log = await pool.query(`SELECT status, output_object_uuid FROM blaise.generation_logs WHERE request_uuid = $1`, [generationId]);
    const row = log.rows[0] as { status?: string; output_object_uuid?: string } | undefined;
    if (row?.status === "done" && row.output_object_uuid) {
      objectUuid = row.output_object_uuid;
      break;
    }
    // The generation state machine is queued → taken → rendering → delivering
    // → done | failed (blaise generation_request_entity): every non-terminal
    // state is a legitimate in-flight observation — only `failed` condemns the
    // generation. Slow renders under host memory pressure legitimately expose
    // the intermediate states to a 2s poll.
    if (row?.status === "failed") {
      throw new Error(`generation ${generationId} ended in status 'failed' — the export never materializes`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  expect(objectUuid, "the generation completes and deposits the output object").toBeTruthy();

  // Scan writeback is asynchronous itself: a fresh deposit can honestly
  // answer 403 SCAN_GATE for a few seconds — patience, never a failure.
  let ticketUrl = "";
  const ticketDeadline = Date.now() + 90_000;
  while (Date.now() < ticketDeadline) {
    const dl = await page.request.post(`/svc/avalon/api/v1/actions/create_presigned_download_url`, {
      data: { object_uuid: objectUuid },
    });
    if (dl.status() === 200 || dl.status() === 201) {
      const body = extJsonParse<{ url?: string; download_url?: string }>(await dl.text());
      ticketUrl = body.url ?? body.download_url ?? "";
      break;
    }
    const errText = await dl.text();
    if (dl.status() === 403 && errText.includes("SCAN_GATE")) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      continue;
    }
    throw new Error(`download ticket refused: ${dl.status()} ${errText.slice(0, 150)}`);
  }
  expect(ticketUrl, "the download ticket is issued through the user-context surface").toBeTruthy();

  const fileRes = await page.request.get(ticketUrl);
  expect(fileRes.status(), "the exported file downloads through the ticket").toBe(200);
  return fileRes.text();
}

/** The suite-owned customer uuid — resolved once after seeding. */
let customerUuid = "";
/** Clone uuids to clean up — the clone display_name is service-mangled,
 *  so cleanup keys on uuids, never on name patterns. */
const cloneUuids: string[] = [];

test.describe.configure({ mode: "serial" });

test.describe("crm customer fieldsecurity — audit/export/clone wire-leak due diligence", () => {
  test.beforeAll(async () => {
    await createE2eFleAuditActor();
  });

  test.afterAll(async () => {
    const pool = getPool();
    const uuids = [customerUuid, ...cloneUuids].filter(Boolean);
    if (uuids.length > 0) {
      // Logical-only refs (no physical FK cascade by platform doctrine):
      // the sidecar PII custody rows must be cleaned explicitly.
      await pool.query(`DELETE FROM crm.customers_pii WHERE entity_uuid = ANY($1)`, [uuids]);
      await pool.query(`DELETE FROM crm.customers WHERE uuid = ANY($1)`, [uuids]);
    }
    await destroyE2eFleAuditActor();
  });

  test("seed — create via the real write path, update email through the wire (INSERT + UPDATE audit entries)", async ({ page }) => {
    await loginAsFleAuditUser(page);

    // ── CREATE through the real write path — a SQL insert of plaintext
    //    into an encrypted column would be fake custody (forbidden). ──
    await page.goto("/crm/customers/create", { waitUntil: "domcontentloaded" });
    // Fill+submit as one retried unit — pre-hydration fills are wiped by the
    // hydration rebind and pre-hydration clicks reach no listener, so only a
    // fully-hydrated iteration can ever navigate; fills are idempotent and
    // the exactly-one-row assertion below turns any theoretical double-submit
    // into a loud failure, never a silent pass.
    await actUntilMounted(
      async () => {
        await page.getByTestId("entity-form-field-display_name").locator("input").first().fill(DISPLAY_NAME, { timeout: 3_000 });
        await page.getByTestId("entity-form-field-status").locator('[role="combobox"]').click({ timeout: 3_000 });
        await page.getByRole("option", { name: "Active", exact: true }).first().click({ timeout: 3_000 });
        await page.getByTestId("entity-form-field-email").locator("input").first().fill(EMAIL, { timeout: 3_000 });
        await page.getByTestId("entity-form-field-tax_code").locator("input").first().fill(TAX_CODE, { timeout: 3_000 });
        await page.getByTestId("entity-form-submit").click({ timeout: 3_000 });
      },
      () => Promise.resolve(/\/crm\/customers$/.test(page.url())),
      { settleMs: 3_000 },
    );
    await expect.poll(() => page.url(), { timeout: WAIT_BUDGET_MS }).toMatch(/\/crm\/customers$/);

    // Resolve the uuid through the wire list (never a DB shortcut for identity).
    const listRes = await page.request.get(
      `${CRM_BASE}/customer/list?filters[0][field]=display_name&filters[0][op]==&filters[0][value]=${encodeURIComponent(DISPLAY_NAME)}`,
    );
    expect(listRes.status()).toBe(200);
    const listBody = await listRes.text().then((t) => extJsonParse<{ rows?: Array<{ uuid: string; version: number | bigint }>; data?: Array<{ uuid: string; version: number | bigint }> }>(t));
    const rows = listBody.rows ?? listBody.data ?? [];
    expect(rows.length, "exactly one row carries the unique display name").toBe(1);
    customerUuid = rows[0].uuid;

    // ── UPDATE the email through the real wire path — generates the UPDATE
    //    audit entry whose delta is the heart of the tri-state assertions. ──
    const putRes = await page.request.put(`${CRM_BASE}/customer/${customerUuid}`, {
      data: { entity: { email: UPDATED_EMAIL, version: Number(rows[0].version) } },
    });
    expect(putRes.status(), "the email update succeeds through the real write path").toBe(200);

    // ── Custody proof: both versions rest sealed — the audit deltas carry
    //    ciphertext at rest by design (piece 7 ratified). ──
    const pool = getPool();
    const stored = await pool.query(
      `SELECT email, tax_code FROM crm.customers_pii WHERE entity_uuid = $1`,
      [customerUuid],
    );
    expect(stored.rows.length).toBe(1);
    expect(stored.rows[0].email, "the current email rests sealed").toMatch(/^enc:v1:/);
    expect(stored.rows[0].tax_code, "the tax code rests sealed").toMatch(/^enc:v1:/);
  });

  test("audit wire non-granted — zero ciphertext, fact-per-field present, values absent", async ({ page }) => {
    // Deterministic permission state regardless of serial ordering accidents.
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS]);
    await loginAsFleAuditUser(page);

    const { raw, entries } = await fetchAuditEntries(page, customerUuid);

    expect(raw, "ciphertext NEVER on the wire — no enc:v1 anywhere in the audit payload").not.toContain("enc:v1");
    expect(raw, "the plaintext email never reaches a non-granted reader").not.toContain(EMAIL);
    expect(raw, "the updated plaintext never reaches a non-granted reader").not.toContain(UPDATED_EMAIL);
    expect(raw, "the plaintext tax code never reaches a non-granted reader").not.toContain(TAX_CODE);

    // Fact-per-field: the delta KEY survives (the user sees WHICH secured
    // field changed) with values stripped to nothing — never null sentinels.
    const deltaKeys = entries.flatMap((e) => Object.keys(e.delta ?? {}));
    expect(deltaKeys, "the fact-of-change for email is part of the history").toContain("email");
    for (const entry of entries) {
      for (const key of ["email", "tax_code"] as const) {
        const change = entry.delta?.[key];
        if (change !== undefined) {
          expect(
            Object.keys(change),
            `${key} in a ${entry.action} entry carries NO value keys for a non-granted reader — the fact, never the values`,
          ).toHaveLength(0);
        }
      }
    }
  });

  test("audit wire granted — historical plaintext for the granted column, orthogonality per column", async ({ page }) => {
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS, "fieldsecurity.customer.email.read"]);
    await loginAsFleAuditUser(page);

    const { raw, entries } = await fetchAuditEntries(page, customerUuid);

    expect(raw, "ciphertext NEVER on the wire — not even for the granted reader (plaintext-or-absent, always)").not.toContain("enc:v1");

    // The granted column decrypts: the INSERT entry carries the original
    // email as `new`, the UPDATE entry carries original→updated.
    const emailChanges = entries.map((e) => e.delta?.email).filter((c): c is Record<string, unknown> => c !== undefined);
    const newValues = emailChanges.map((c) => c.new);
    const oldValues = emailChanges.map((c) => c.old);
    expect(newValues, "the granted reader sees the original email as the inserted value").toContain(EMAIL);
    expect(newValues, "the granted reader sees the updated email as the new value").toContain(UPDATED_EMAIL);
    expect(oldValues, "the granted reader sees the original email as the old value of the update").toContain(EMAIL);

    // Orthogonality in the SAME response: tax_code — still ungranted —
    // keeps the fact-only shape while email reads plaintext.
    for (const entry of entries) {
      const change = entry.delta?.tax_code;
      if (change !== undefined) {
        expect(
          Object.keys(change),
          "tax_code stays fact-only for the ungranted column while email reads plaintext — grants are per-column orthogonal",
        ).toHaveLength(0);
      }
    }
    expect(raw, "the ungranted tax code plaintext never leaks").not.toContain(TAX_CODE);
  });

  test("version history UI — granted values visible, ungranted shield-marked, ciphertext never rendered", async ({ page }) => {
    // The sheet content is a lazy module island: in the dev-through-edge
    // waterfall (measured in this lane — the anatomy atop this file) the record
    // footer and the badge stream in over tens of seconds and the click's
    // actionability retries need room the 30s default never gives. Per-shape
    // evidence budget, same pattern as the export test below.
    test.setTimeout(120_000);

    // State inherited from the serial predecessor, re-asserted for determinism.
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS, "fieldsecurity.customer.email.read"]);
    await loginAsFleAuditUser(page);

    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
    const row = page.locator("tr").filter({ hasText: DISPLAY_NAME }).first();
    await expect(row, "the seeded row is served in the list").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const sheet = page.getByTestId("entity-record-sheet");
    await actUntilMounted(
      () => row.dblclick({ timeout: 4_000 }),
      () => sheet.isVisible(),
    );
    await expect(sheet, "the record sheet opens").toBeVisible({ timeout: WAIT_BUDGET_MS });

    // The stack is proven structurally: a successful badge click slides the
    // record sheet into the SECONDARY pane — never mounted otherwise.
    const secondaryPane = page.getByTestId("sheet-secondary-pane");
    await actUntilMounted(
      () => page.getByTestId("entity-record-sheet-version-badge").click({ timeout: 4_000 }),
      () => secondaryPane.isVisible(),
    );
    // The stacked version-history sheet mounts as the PRIMARY pane (the
    // record sheet slides into the left secondary one — SheetHost anatomy:
    // the newest sheet is always primary). Scoping every assertion to it
    // keeps the record sheet's own shields and values out of scope.
    const vhPane = page.getByTestId("sheet-primary-pane");
    await expect(vhPane, "the version history panel opens stacked as the primary pane").toBeVisible({ timeout: WAIT_BUDGET_MS });

    // Delta descriptions render inside per-entry expandable details — expand
    // every entry (the toggle copy is locale-dependent, match both).
    const expanders = vhPane.getByRole("button", { name: /detail|dettagl/i });
    await expect(expanders.first(), "at least one expandable audit entry renders").toBeVisible({ timeout: WAIT_BUDGET_MS });
    for (let i = 0; i < (await expanders.count()); i++) {
      await expanders.nth(i).click();
    }

    // GRANTED email: the historical plaintext values are visible — "if I can
    // see the data, I want to see it" (user binding 2026-12-15).
    await expect(vhPane, "the granted reader sees the updated email in the history").toContainText(UPDATED_EMAIL, { timeout: WAIT_BUDGET_MS });
    await expect(vhPane, "the granted reader sees the original email in the history").toContainText(EMAIL);

    // UNGRANTED tax_code: the fact of change is present but the value never
    // is — the locked shield marks the field, never a blank, never the value.
    await expect(vhPane, "the ungranted tax code value never renders").not.toContainText(TAX_CODE);
    await expect(
      vhPane.locator(`[data-testid="${SHIELD}"]`),
      "ungranted secured fields render the locked shield in the history — same uniform doctrine as list and detail",
    ).not.toHaveCount(0);

    // The invariant above everything: ciphertext is NEVER rendered, in no
    // circumstance, for no viewer — today this is exactly what leaks.
    await expect(vhPane, "no ciphertext string ever renders in the version history").not.toContainText("enc:v1");
  });

  test("export per-viewer — leaf export admits the column, read never suffices, no leaf no column", async ({ page }) => {
    // The async channel serializes five real generations below (csv+html twice,
    // csv once) — the sync-era budget is meaningless here.
    test.setTimeout(1_200_000);

    // ── 5a: entity-level ACTION grant only (customer.export), no leaf — the
    //    file must carry NO secured trace: no values, no ciphertext. ──
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS]);
    await loginAsFleAuditUser(page);

    const csvNoLeafText = await exportAndDownload(page, "csv");
    expect(csvNoLeafText, "without the leaf no secured plaintext enters the csv").not.toContain(UPDATED_EMAIL);
    expect(csvNoLeafText, "without the leaf the tax code never enters the csv").not.toContain(TAX_CODE);
    expect(csvNoLeafText, "ciphertext never enters the csv in any case").not.toContain("enc:v1");

    const htmlNoLeafText = await exportAndDownload(page, "html");
    expect(htmlNoLeafText, "without the leaf no secured plaintext enters the html").not.toContain(UPDATED_EMAIL);
    expect(htmlNoLeafText, "ciphertext never enters the html in any case").not.toContain("enc:v1");

    // ── 5b: the leaf `fieldsecurity.customer.email.export` — the column IS
    //    in the file, in plaintext, while tax_code (ungranted) stays out.
    //    Re-login after the grant mutation (P8 measured live): the session
    //    carries the permission snapshot minted at login — the generation
    //    inherits exactly that snapshot, never a fresher one. ──
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS, "fieldsecurity.customer.email.export"]);
    await loginAsFleAuditUser(page);

    const csvWithLeafText = await exportAndDownload(page, "csv");
    expect(
      csvWithLeafText,
      "the export leaf admits the email column into the csv — the data is THEIRS in this channel (decrypt-on-export)",
    ).toContain(UPDATED_EMAIL);
    expect(csvWithLeafText, "the ungranted tax code stays out of the same file — orthogonality per column").not.toContain(TAX_CODE);
    expect(csvWithLeafText, "what enters the file is plaintext, never ciphertext").not.toContain("enc:v1");

    const htmlWithLeafText = await exportAndDownload(page, "html");
    expect(htmlWithLeafText, "the same leaf admits the email column into the html export").toContain(UPDATED_EMAIL);
    expect(htmlWithLeafText, "what enters the html is plaintext, never ciphertext").not.toContain("enc:v1");

    // ── 5c: `.read` WITHOUT `.export` — the column stays OUT: read is data
    //    access in the DISPLAY channel, never in the export channel. ──
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS, "fieldsecurity.customer.email.read"]);
    await loginAsFleAuditUser(page);

    const csvReadOnlyText = await exportAndDownload(page, "csv");
    expect(
      csvReadOnlyText,
      "the read leaf NEVER suffices for export — the channels are orthogonal data accesses, neither implies the other",
    ).not.toContain(UPDATED_EMAIL);
  });

  test("clone re-seal proof — fresh ciphertext, same plaintext for granted, absent for non-granted", async ({ page }) => {
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS, "fieldsecurity.customer.email.read"]);
    await loginAsFleAuditUser(page);

    // ── Duplicate through the real wire path. ──
    const dupRes = await page.request.post(`${CRM_BASE}/customer/duplicate`, {
      data: { uuids: [customerUuid] },
    });
    expect(dupRes.status(), "duplicate.bulk is in the base set — the write operation succeeds").toBe(200);
    const dupBody = await dupRes.text().then((t) => extJsonParse<{ uuids: string[] }>(t));
    const cloneUuid = dupBody.uuids?.[0];
    expect(cloneUuid, "the clone uuid comes back (the response carries uuids only, never rows)").toBeTruthy();
    expect(cloneUuid).not.toBe(customerUuid);
    cloneUuids.push(cloneUuid);

    // ── CUSTODY proof: the clone rests under FRESH ciphertext — never a
    //    verbatim copy of the source ciphertext (re-seal under the clone's
    //    own key, piece 2/4.6 ratified). ──
    const pool = getPool();
    const custody = await pool.query(
      `SELECT entity_uuid, email FROM crm.customers_pii WHERE entity_uuid = ANY($1)`,
      [[customerUuid, cloneUuid]],
    );
    expect(custody.rows.length, "both source and clone rest in the PII custody").toBe(2);
    const sourceCipher = custody.rows.find((r) => r.entity_uuid === customerUuid)?.email as string;
    const cloneCipher = custody.rows.find((r) => r.entity_uuid === cloneUuid)?.email as string;
    expect(cloneCipher, "the clone ciphertext is sealed").toMatch(/^enc:v1:/);
    expect(
      cloneCipher,
      "the clone ciphertext is FRESH — a verbatim copy would prove the missing re-seal (same bytes, wrong subject binding)",
    ).not.toBe(sourceCipher);

    // ── READ proof, granted: the clone decrypts to the SAME plaintext — a
    //    re-seal under the wrong subject would read garbage or fail open. ──
    const cloneGet = await page.request.get(`${CRM_BASE}/customer/${cloneUuid}`);
    expect(cloneGet.status()).toBe(200);
    const cloneRaw = await cloneGet.text();
    expect(cloneRaw, "the single-get of the clone never carries ciphertext").not.toContain("enc:v1");
    const cloneRow = extJsonParse<Record<string, unknown>>(cloneRaw);
    expect(
      cloneRow.email,
      "the clone reads back the SAME plaintext email as the source — the re-seal round-trips correctly",
    ).toBe(UPDATED_EMAIL);
    expect(
      "tax_code" in cloneRow,
      "the ungranted tax_code is absent even on the clone — the read guard is per-actor everywhere",
    ).toBe(false);

    // ── READ proof, non-granted: strip the leaf — the clone yields nothing. ──
    await updateE2eRolePermissions(FLE_AUDIT_ROLE_NAME, [...FLE_AUDIT_BASE_PERMISSIONS]);
    const cloneGetStripped = await page.request.get(`${CRM_BASE}/customer/${cloneUuid}`);
    const strippedRaw = await cloneGetStripped.text();
    expect(strippedRaw).not.toContain("enc:v1");
    const strippedRow = extJsonParse<Record<string, unknown>>(strippedRaw);
    expect("email" in strippedRow, "without the leaf the clone yields no email — absent, never null").toBe(false);
  });

  test("custom-endpoint census — no CRM route serializes entity rows outside the guarded fabric", async ({ page }) => {
    await loginAsFleAuditUser(page);
    const res = await page.request.get(`/svc/crm/api/v1/openapi.json`);
    expect(res.status(), "the CRM openapi spec is served").toBe(200);
    const spec = await res.text().then((t) => extJsonParse<{ paths?: Record<string, unknown> }>(t));
    const paths = Object.keys(spec.paths ?? {});
    expect(paths.length, "the spec carries paths").toBeGreaterThan(0);
    for (const p of paths) {
      // `/api/v1/actions/` is the blessed non-CRUD namespace (api-path-conventions):
      // governed RPC operations (e.g. the dal built-in `sequence-set` counter
      // re-seed) live there in EVERY service — they never serialize entity rows,
      // so they are not custom row-bearing bypasses. The census targets bespoke
      // CRM surfaces outside ALL governed namespaces.
      expect(
        p.includes("/entities/") || p.includes("/module-assets") || p.startsWith("/api/v1/actions/"),
        `path "${p}" escapes the guarded entity fabric — every row-bearing surface must ride the entity router where the wire guard lives`,
      ).toBe(true);
    }
  });
});
