/**
 * Batch C — cerebellum `name` server-derivation end-user proof.
 *
 * User ratifications 2026-12-17 (binding, plan ai-module-vertical-stream.md):
 *  - `name` is not data — it is the assistant display-name i18n key, fully
 *    determined by `assistant_key`; the SERVER derives it at write-time,
 *    client input never wins (D1 "sistemale come dovrebbe essere!")
 *  - the 6 junk rows are normalized in the same lane: 4 real rows updated
 *    to the canonical key, 2 e2e residue rows deleted
 *  - display_field/display_name deferred — zero consumers exist (D2)
 *  - HARD CONSTRAINT (2026-12-14): the custom console behavior must not
 *    change — the assistant labels render exactly as before for healthy rows
 *
 * The spec encodes the END-USER result: what the write path stores, what
 * the database holds for real users, and what the console dropdown renders.
 */
import { test, expect } from "@playwright/test";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const AI_BASE = "/svc/nimue/api/v1/entities";
const TS = Date.now();
const E2E_MODEL_ID = `e2e/name-deriv-${TS}`;
const E2E_ASSISTANT_KEY = `e2e_name_${TS}`;
const CANONICAL = `app.smart.${E2E_ASSISTANT_KEY}.ai.cerebellum_name`;

test.describe("cerebellum name server-derivation (Batch C)", () => {
  test("write path: the server derives name — absent or bogus client input never wins", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    const pool = getPool();

    // ── hygiene: drop leftovers from crashed runs ────────────────────────
    await pool.query(`DELETE FROM ai.ai_cerebellum WHERE assistant_key = $1`, [E2E_ASSISTANT_KEY]);
    await pool.query(`DELETE FROM ai.ai_models WHERE model_id = $1`, [E2E_MODEL_ID]);

    // ── parent model (mirrors E.10 — cerebellum binds a catalog variant) ──
    const modelRes = await api.post(`${AI_BASE}/ai_model`, {
      data: { entity: { model_id: E2E_MODEL_ID, name: `E2E NameDeriv ${TS}`, engine_type: "onnx", dtype: "q4f16", working_set_mb: 2500 } },
    });
    expect(modelRes.status(), await modelRes.text()).toBe(201);

    try {
      // ── 1. create WITHOUT name — the server must derive it ─────────────
      //    RED today: the DTO requires name → 400. GREEN: 201 + canonical.
      const createRes = await api.post(`${AI_BASE}/ai_cerebellum`, {
        data: { entity: { assistant_key: E2E_ASSISTANT_KEY, model_id: E2E_MODEL_ID, dtype: "q4f16", temperature: 0.5 } },
      });
      const createBody = await createRes.text();
      expect(createRes.status(), `create without name must succeed — the server derives it: ${createBody}`).toBe(201);
      const created = extJsonParse<{ uuid?: string; name?: string; version?: number | bigint }>(createBody);
      expect(created.name, "the stored name must be the canonical derivation, never client input").toBe(CANONICAL);

      // ── 2. create WITH bogus name (different dtype variant) — the bogus
      //    value must NOT survive: the server derivation always wins. ─────
      const bogusRes = await api.post(`${AI_BASE}/ai_cerebellum`, {
        data: { entity: { assistant_key: E2E_ASSISTANT_KEY, model_id: E2E_MODEL_ID, dtype: "fp16", name: "bogus-handwritten-junk" } },
      });
      const bogusBody = await bogusRes.text();
      expect(bogusRes.status(), bogusBody).toBe(201);
      const bogusRow = extJsonParse<{ uuid?: string; name?: string }>(bogusBody);
      expect(bogusRow.name, "a client-sent bogus name must never persist — derivation wins").toBe(CANONICAL);

      // ── 3. update sending bogus name — the derivation holds on writes ──
      // ext-json decodes version as bigint — Number() is the honest wire
      // conversion; the lock travels INSIDE entity per the canonical write
      // envelope (entity-crud-lifecycle precedent).
      const version = typeof created.version === "bigint" ? Number(created.version) : (created.version ?? 1);
      const updRes = await api.put(`${AI_BASE}/ai_cerebellum/${created.uuid}`, {
        data: { entity: { temperature: 0.7, name: "bogus-update-attempt", version } },
      });
      const updBody = await updRes.text();
      expect(updRes.status(), updBody).toBe(200);
      const reread = await api.get(`${AI_BASE}/ai_cerebellum/${created.uuid}`);
      const after = extJsonParse<{ name?: string }>(await reread.text());
      expect(after.name, "an update carrying a bogus name must not overwrite the derivation").toBe(CANONICAL);
    } finally {
      await pool.query(`DELETE FROM ai.ai_cerebellum WHERE assistant_key = $1`, [E2E_ASSISTANT_KEY]);
      await pool.query(`DELETE FROM ai.ai_models WHERE model_id = $1`, [E2E_MODEL_ID]);
    }
  });

  test("data truth: zero non-canonical names alive — junk normalized, e2e residue gone", async ({ page }) => {
    await loginAsTestAdmin(page);
    const pool = getPool();

    // ── the ratified end-state: every alive row carries the canonical
    //    derivation of its own assistant_key. RED today: 6 junk rows. ─────
    const nonCanonical = await pool.query(
      `SELECT assistant_key, model_id, name FROM ai.ai_cerebellum
       WHERE deleted_at IS NULL AND name <> 'app.smart.' || assistant_key || '.ai.cerebellum_name'`,
    );
    expect(
      nonCanonical.rows,
      `every alive cerebellum row must carry the canonical derived name — found junk: ${extJsonStringify(nonCanonical.rows.slice(0, 5))}`,
    ).toHaveLength(0);

    // ── the ratified deletions: e2e residue rows must not exist ──────────
    const residue = await pool.query(
      `SELECT count(*)::int AS n FROM ai.ai_cerebellum
       WHERE assistant_key LIKE 'e2e\\_%' OR name = 'e2e-gpt2-strict'`,
    );
    expect(residue.rows[0].n, "e2e residue rows must be deleted — test artifacts never live in the real catalog").toBe(0);

    // ── the translation assistant default row carries its canonical key ──
    const translation = await pool.query(
      `SELECT name FROM ai.ai_cerebellum WHERE assistant_key = 'translation' AND is_default AND deleted_at IS NULL`,
    );
    expect(translation.rows.length, "the translation default row must exist").toBe(1);
    expect(translation.rows[0].name).toBe("app.smart.translation.ai.cerebellum_name");
  });

  test("hard constraint: the console assistant labels render unchanged", async ({ page }) => {
    // Regression guard, not a RED target — it passes before AND after the
    // lane and exists to prove the 2026-12-14 hard constraint: healthy rows
    // render the exact same assistant labels in the console dropdown.
    await loginAsTestAdmin(page);

    // The dropdown options derive from the cerebellum rows the console loads
    // async — the canonical readiness protocol (cascade-spec precedent):
    // remote chunk mounted, settings section rendered, real network evidence
    // of the cerebellum list response. Never a timer.
    const consoleData = { cerebellum: false };
    page.on("response", (response) => {
      if (response.url().includes("/entities/ai_cerebellum") && response.status() === 200) consoleData.cerebellum = true;
    });

    await page.goto("/system/nimue/console", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("remote-page-content")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId("ai-settings-models-section")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect.poll(() => consoleData.cerebellum, { timeout: WAIT_BUDGET_MS }).toBe(true);

    const trigger = page.getByTestId("ai-cerebellum-assistant-trigger");
    await expect(trigger, "the console cerebellum assistant dropdown must exist").toBeVisible({ timeout: WAIT_BUDGET_MS });
    await trigger.click();
    const menu = page.getByRole("listbox");
    await expect(menu, "the assistant dropdown must open").toBeVisible({ timeout: WAIT_BUDGET_MS });
    const labels = (await menu.allTextContents()).join(" ");
    for (const expected of ["User Guide", "JSON Configurator", "Regex Configurator"]) {
      expect(labels, `the console must still render "${expected}" — the hard constraint is behavior preservation`).toContain(expected);
    }
  });
});
