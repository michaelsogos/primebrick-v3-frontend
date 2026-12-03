/**
 * entity-crud-lifecycle — over-the-wire entity CRUD contract test.
 *
 * Runs against the live dev stack (FE :5173 → /api proxy → BE :3001) as the
 * ephemeral E2E admin actor minted by global.setup.ts. All writes target
 * ad-hoc resources created inside the test — never pre-existing rows:
 *
 *   - a customer with `display_name` `E2E Lifecycle` is created (code
 *     auto-allocated — `customers.code` is sequence-bound, literals are
 *     rejected), read, updated, stale-version-rejected, soft-deleted,
 *     restored, and soft-deleted again (the leftover row is a
 *     flagged-deleted — a soft-delete entity can only be removed softly).
 *   - role_mapping purge contract is verified WITHOUT creating a row: the
 *     soft DELETE route 404s for any uuid, the purge route is gated by an
 *     MFA step-up token (403, which runs before the handler's version
 *     check), and meta.actions
 *     advertises `purge.single`/`delete.single` correctly. This keeps the
 *     run residue-free — a real role could only be removed with TOTP.
 *
 * Also verifies the canonical QS filter format end-to-end (bracket notation
 * accepted, JSON-stringified `filters=` rejected with 400).
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { e2eUuidV7 } from "./helpers/uuid";

import { extJsonParse } from '@primebrick/core/ext-json';
const BASE = "/api/v1/entities";
// customer is crm-service-owned — reachable only through the /svc/<service>
// gateway prefix, not the BE-owned /api/v1/entities root.
const CRM_BASE = "/svc/crm/api/v1/entities";
// ai_model / ai_cerebellum are ai-service-owned — reachable only through the
// /svc/<service> gateway prefix, not the BE-owned /api/v1/entities root.
const AI_BASE = "/svc/ai/api/v1/entities";
const TS = Date.now();
const E2E_MODEL_ID = `e2e/lifecycle-${TS}`;
const E2E_ASSISTANT_KEY = `e2e_${TS}`;

test.describe.configure({ mode: "serial" });

test.describe("entity CRUD over the wire", () => {
  let uuid = "";
  let version = 0;

  test("customer: full lifecycle on an ad-hoc row", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;

    // ── @ReasonOf mandate: customer deletes/restores carry a vocabulary
    //    reason — the same wire crm-delete-reason proves end to end. ──
    const vocab = await getPool().query(
      "SELECT label_key FROM crm.customers_deleted_at_reasons WHERE deleted_at IS NULL ORDER BY sort LIMIT 1",
    );
    const reasonKey = String(vocab.rows[0]?.label_key ?? "");
    expect(reasonKey, "the seeded vocabulary serves at least one active reason").toBeTruthy();
    const reasonQS = (v: unknown) => `version=${v}&reasons[deleted_at]=${encodeURIComponent(reasonKey)}`;

    // ── hygiene: soft-delete any leftover E2E customers from previous
    // runs (e.g. a run that crashed mid-lifecycle). `code` is seq-bound —
    // allocated CUST-* values can't carry the marker, so leftovers are
    // identified on `display_name`. Never real data. ────────────────────
    const leftoversRes = await api.get(
      `${CRM_BASE}/customer/list?filters[0][field]=display_name&filters[0][op]=startsWith&filters[0][value]=E2E`,
    );
    if (leftoversRes.ok()) {
      const leftovers = ((await leftoversRes.text().then((t) => extJsonParse<Record<string, unknown>>(t))).rows ?? []) as Array<{ uuid: string; version: number }>;
      for (const row of leftovers) {
        await api.delete(`${CRM_BASE}/customer/${row.uuid}?${reasonQS(row.version)}`);
      }
    }

    // ── create → 201 + entity (version present) ──────────────────────────
    // `code` is seq-bound: OMITTED → the bound default allocates inside
    // the write transaction. A literal would be strict-rejected.
    const createRes = await api.post(`${CRM_BASE}/customer`, {
      data: { entity: { display_name: "E2E Lifecycle", status: "ACTIVE" } },
    });
    expect(createRes.status()).toBe(201);
    const created = await createRes.text().then((t) => extJsonParse<{ uuid: string; code: string; success?: unknown; version: number }>(t));
    expect(created.uuid).toBeTruthy();
    expect(created.code).toMatch(/^CUST-\d{5}$/);
    expect(created.success).toBeUndefined(); // entity, not wrapper
    uuid = created.uuid;
    version = created.version;
    const customerCode = String(created.code);

    // ── get → 200 entity ─────────────────────────────────────────────────
    const getRes = await api.get(`${CRM_BASE}/customer/${uuid}`);
    expect(getRes.status()).toBe(200);

    // ── list with canonical QS bracket filters finds the row ────────────
    const listRes = await api.get(
      `${CRM_BASE}/customer/list?filters[0][field]=code&filters[0][op]==&filters[0][value]=${customerCode}`,
    );
    expect(listRes.status()).toBe(200);
    const listBody = await listRes.text().then((t) => extJsonParse<{ rows?: Array<Record<string, unknown>>; data?: Array<Record<string, unknown>> }>(t));
    const rows = listBody.rows ?? listBody.data ?? [];
    expect(rows.some((r) => r.uuid === uuid)).toBe(true);

    // ── JSON-stringified filters are rejected (wire format removed) ──────
    const jsonRes = await api.get(
      `${CRM_BASE}/customer/list?filters=${encodeURIComponent('[{"field":"code","op":"=","value":"x"}]')}`,
    );
    expect(jsonRes.status()).toBe(400);

    // ── update → 200 entity, version bumped ──────────────────────────────
    const putRes = await api.put(`${CRM_BASE}/customer/${uuid}`, {
      // ext-json decodes version as bigint — the lock counter is small,
      // Number() is the honest wire conversion for a JSON `data:` payload.
      data: { entity: { display_name: "E2E Lifecycle Updated", version: Number(version) } },
    });
    expect(putRes.status()).toBe(200);
    const updated = await putRes.text().then((t) => extJsonParse<{ version: number }>(t));
    expect(updated.version).toBeGreaterThan(version);
    version = updated.version;

    // ── duplicate → 200 + new uuid; audit marks the clone CLONE (E.8) ────
    const dupRes = await api.post(`${CRM_BASE}/customer/duplicate`, {
      data: { uuids: [uuid] },
    });
    expect(dupRes.status()).toBe(200);
    const dupBody = await dupRes.text().then((t) => extJsonParse<{ uuids: string[] }>(t));
    const cloneUuid: string = dupBody.uuids?.[0];
    expect(cloneUuid).toBeTruthy();
    expect(cloneUuid).not.toBe(uuid);
    const cloneAudit = await api.get(`${CRM_BASE}/customer/${cloneUuid}/audit?page=1&limit=10`);
    expect(cloneAudit.status()).toBe(200);
    const cloneAuditBody = await cloneAudit.text().then((t) => extJsonParse<{ rows?: Array<{ action: string }>; data?: Array<{ action: string }> }>(t));
    const cloneActions = (cloneAuditBody.rows ?? cloneAuditBody.data ?? []).map(
      (r: { action: string }) => r.action,
    );
    expect(cloneActions).toContain("CLONE");
    // remove the clone residue (fresh row → version 1)
    const cloneGet = await api.get(`${CRM_BASE}/customer/${cloneUuid}`);
    const cloneVersion = (await cloneGet.text().then((t) => extJsonParse<{ version?: number | bigint }>(t))).version ?? 1;
    await api.delete(`${CRM_BASE}/customer/${cloneUuid}?${reasonQS(cloneVersion)}`);

    // ── delete without version → 400 VERSION_REQUIRED ────────────────────
    const noVer = await api.delete(`${CRM_BASE}/customer/${uuid}`);
    expect(noVer.status()).toBe(400);
    const noVerBody = await noVer.text().then((t) => extJsonParse<{ internal_code?: string }>(t));
    expect(noVerBody.internal_code).toBe("VERSION_REQUIRED");

    // ── delete with STALE version → concurrency error ────────────────────
    const stale = await api.delete(`${CRM_BASE}/customer/${uuid}?${reasonQS(1)}`);
    expect([400, 409]).toContain(stale.status());

    // ── soft delete with the observed version → 200 entity ───────────────
    const del = await api.delete(`${CRM_BASE}/customer/${uuid}?${reasonQS(version)}`);
    expect(del.status()).toBe(200);
    version = Number((await del.text().then((t) => extJsonParse<{ version?: number | bigint }>(t))).version ?? version + 1);

    // ── restore → 200 entity ─────────────────────────────────────────────
    // restore is the mirror transition: the graph matches no mandate, so a
    // provided reason is REFUSED — the undo carries no fresh capture.
    const restore = await api.post(`${CRM_BASE}/customer/${uuid}/restore?version=${version}`);
    expect(restore.status()).toBe(200);
    version = Number((await restore.text().then((t) => extJsonParse<{ version?: number | bigint }>(t))).version ?? version + 1);

    // ── purge is NOT a customer capability → DELETE /:uuid/purge 404 ─────
    const purge404 = await api.delete(`${CRM_BASE}/customer/${uuid}/purge?version=${version}`);
    expect(purge404.status()).toBe(404);

    // ── final soft delete — residue is a flagged-deleted ad-hoc row ──────
    const finalDel = await api.delete(`${CRM_BASE}/customer/${uuid}?${reasonQS(version)}`);
    expect(finalDel.status()).toBe(200);
  });

  test("customer meta.actions: delete.single enabled, purge.single disabled", async ({ page }) => {
    await loginAsTestAdmin(page);
    const res = await page.request.get(`${CRM_BASE}/customer/meta`);
    expect(res.status()).toBe(200);
    const meta = await res.text().then((t) => extJsonParse<{ actions: Array<{ op: string; enabled?: boolean }> }>(t));
    const byOp = Object.fromEntries(meta.actions.map((a) => [a.op, a]));
    expect(byOp["delete.single"].enabled).toBe(true);
    expect(byOp["purge.single"].enabled).toBe(false);
    expect(byOp["restore.single"].enabled).toBe(true);
    expect(byOp["duplicate.bulk"].enabled).toBe(true); // E.8: customer opted IN
  });

  test("role_mapping: hard-delete contract without touching any row", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    const rand = e2eUuidV7();

    // soft DELETE route does not exist → 404 for any uuid
    const soft = await api.delete(`${BASE}/role_mapping/${rand}?version=1`);
    expect(soft.status()).toBe(404);

    // purge (with or without ?version) → MFA step-up gate runs BEFORE the
    // handler body, so the wire contract is 403 + mfa_step_up_required.
    // (VERSION_REQUIRED itself is proven by the customer delete test above.)
    const mfaNoVer = await api.delete(`${BASE}/role_mapping/${rand}/purge`);
    expect(mfaNoVer.status()).toBe(403);
    const mfa = await api.delete(`${BASE}/role_mapping/${rand}/purge?version=1`);
    expect(mfa.status()).toBe(403);
    const mfaBody = await mfa.text().then((t) => extJsonParse<{ extra?: { mfa_step_up_required?: boolean }; mfa_step_up_required?: boolean }>(t));
    expect(mfaBody.extra?.mfa_step_up_required ?? mfaBody.mfa_step_up_required).toBe(true);

    // meta advertises purge.single enabled, delete.single/restore.single off,
    // duplicate.bulk off (E.8 opt-out)
    const metaRes = await api.get(`${BASE}/role_mapping/meta`);
    expect(metaRes.status()).toBe(200);
    const meta = await metaRes.text().then((t) => extJsonParse<{ actions: Array<{ op: string; enabled?: boolean }> }>(t));
    const byOp = Object.fromEntries(meta.actions.map((a) => [a.op, a]));
    expect(byOp["purge.single"].enabled).toBe(true);
    expect(byOp["delete.single"].enabled).toBe(false);
    expect(byOp["restore.single"].enabled).toBe(false);
    expect(byOp["duplicate.bulk"].enabled).toBe(false);

    // E.9 — list delegated to the generic service: read-only check that the
    // wire contract still works (200 + rows array). Hard-delete entity: no
    // deleted_at predicate, no deleter join — a regression would 500 here.
    const list = await api.get(`${BASE}/role_mapping/list?page=1&page_size=5`);
    expect(list.status()).toBe(200);
    const listBody = await list.text().then((t) => extJsonParse<{ rows: Array<Record<string, unknown>> }>(t));
    expect(Array.isArray(listBody.rows)).toBe(true);
    for (const row of listBody.rows) {
      expect(row).toHaveProperty("uuid");
      expect(row).toHaveProperty("idp_role");
    }
  });

  test("customer export: meta-derived pipeline over the wire (E.7)", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;

    // CSV export — meta-derived columns/labels, same filter builder as list.
    const res = await api.get(`${CRM_BASE}/customer/export?file_type=csv`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("text/csv");
    expect(res.headers()["content-disposition"]).toMatch(/attachment; filename="customer-export-.*\.csv"/);
    const csv = await res.text();
    // the template ships 3 column cells (uuid/code/display_name) — the header
    // row is the line whose labels come from `system.entities.customer.fields.*`
    // via the translations service.
    const headerLine = csv.split("\n").find((l) => l.includes("UUID"));
    expect(headerLine).toBeTruthy();
    expect(headerLine!.split(",")).toHaveLength(3);

    // filters propagate into the export stream (same builder as list)
    const filtered = await api.get(
      `${CRM_BASE}/customer/export?file_type=csv&filters[0][field]=code&filters[0][op]==&filters[0][value]=__no_such_code__`,
    );
    expect(filtered.status()).toBe(200);
    const filteredCsv = await filtered.text();
    // preamble + header only — no data row matches the impossible filter
    for (const line of filteredCsv.trim().split("\n")) {
      expect(line).not.toContain("__no_such_code__");
    }
  });

  test("organization: read-only list — user_count via GROUP BY aggregate (E.3a)", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;

    // READ-ONLY by design: org writes sync Casdoor (external IdP), so the
    // lifecycle test intentionally does NOT create/update/delete orgs.
    // What we verify over the wire is the grouped aggregate query: the list
    // must answer 200 with a numeric user_count per row — a broken GROUP BY
    // (e.g. unprojected join column) would 500 here.
    const res = await api.get(`${BASE}/organization/list?page=1&page_size=25`);
    expect(res.status()).toBe(200);
    const body = await res.text().then((t) => extJsonParse<{ rows: Array<Record<string, unknown>>; page?: unknown; total?: unknown }>(t));
    expect(Array.isArray(body.rows)).toBe(true);
    expect(typeof body.page).toBe("bigint"); // ext-json: every int revives as bigint
    expect(typeof body.total === "bigint" || typeof body.total === "string").toBe(true);
    for (const row of body.rows) {
      expect(row).toHaveProperty("uuid");
      expect(row).toHaveProperty("idp_code");
      expect(typeof row.user_count).toBe("bigint"); // int column → bigint on the wire
      expect(row.user_count).toBeGreaterThanOrEqual(0);
    }
  });

  test("ai_model + ai_cerebellum: lifecycle on ad-hoc rows (E.10)", async ({ page }) => {
    await loginAsTestAdmin(page);
    const api = page.request;
    const pool = getPool();

    // ── hygiene: drop leftovers from crashed runs (unique E2E prefixes) ──
    await pool.query(`DELETE FROM ai.ai_cerebellum WHERE assistant_key = $1`, [E2E_ASSISTANT_KEY]);
    await pool.query(`DELETE FROM ai.ai_models WHERE model_id = $1`, [E2E_MODEL_ID]);

    // ── ai_model create → 201 + entity (power_level derived from
    // working_set_mb by beforeCreate hook) ────────────────────────────────
    const modelRes = await api.post(`${AI_BASE}/ai_model`, {
      data: {
        entity: {
          model_id: E2E_MODEL_ID,
          name: `E2E Model ${TS}`,
          engine_type: "onnx",
          dtype: "q4f16",
          working_set_mb: 2500,
        },
      },
    });
    const modelCreateBody = await modelRes.text();
    expect(modelRes.status(), modelCreateBody).toBe(201);
    const model = extJsonParse<{ uuid?: string; model_id?: string; power_level?: number; version?: number | bigint }>(modelCreateBody);
    expect(model.uuid).toBeTruthy();
    expect(model.model_id).toBe(E2E_MODEL_ID);
    expect(model.power_level).toBeGreaterThanOrEqual(1);
    let modelVersion = model.version;

    // ── ai_model update → version bump ──────────────────────────────────
    const modelPut = await api.put(`${AI_BASE}/ai_model/${model.uuid}`, {
      data: { entity: { name: `E2E Model ${TS} v2`, version: Number(modelVersion) } },
    });
    expect(modelPut.status()).toBe(200);
    modelVersion = (await modelPut.text().then((t) => extJsonParse<{ version?: number | bigint }>(t))).version;

    // ── ai_cerebellum create → bound to the model just created ──────────
    const cereRes = await api.post(`${AI_BASE}/ai_cerebellum`, {
      data: {
        entity: {
          assistant_key: E2E_ASSISTANT_KEY,
          model_id: E2E_MODEL_ID,
          name: "default",
          temperature: 0.5,
        },
      },
    });
    expect(cereRes.status()).toBe(201);
    const cere = await cereRes.text().then((t) => extJsonParse<{ uuid?: string }>(t));
    expect(cere.uuid).toBeTruthy();

    // ── cerebellum name-uniqueness guard: same name for same pair → 4xx ─
    const dupName = await api.post(`${AI_BASE}/ai_cerebellum`, {
      data: {
        entity: {
          assistant_key: E2E_ASSISTANT_KEY,
          model_id: E2E_MODEL_ID,
          name: "default",
        },
      },
    });
    expect([400, 409, 422]).toContain(dupName.status());

    // ── audit endpoint works on the delegated generic service ───────────
    // (writeAudit is fire-and-forget — poll briefly until the row lands)
    let auditActions: string[] = [];
    for (let i = 0; i < 10; i++) {
      const auditRes = await api.get(`${AI_BASE}/ai_model/${model.uuid}/audit?page=1&limit=10`);
      expect(auditRes.status()).toBe(200);
      const body = await auditRes.text().then((t) => extJsonParse<{ data?: unknown; rows?: unknown }>(t));
      auditActions = ((body.data ?? body.rows ?? []) as Array<{ action: string }>).map(
        (r) => r.action,
      );
      if (auditActions.length > 0) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(auditActions).toContain("INSERT");

    // ── duplicate is OFF for both entities (E.8 opt-out) → not callable ──
    // US rpc-router is resource-oriented: "duplicate" path-matches :uuid,
    // so an unregistered POST yields 405 (RFC 9110), not Express-style 404.
    const dupModel = await api.post(`${AI_BASE}/ai_model/duplicate`, { data: { uuids: [model.uuid] } });
    expect([404, 405]).toContain(dupModel.status());
    const dupCere = await api.post(`${AI_BASE}/ai_cerebellum/duplicate`, { data: { uuids: [cere.uuid] } });
    expect([404, 405]).toContain(dupCere.status());

    // ── delete: admin-gated, soft-delete via API ─────────────────────────
    // NOTE: MFA step-up on delete was wired on the former BE route but is
    // intentionally NOT yet wired on the US entities route (plan item B9 —
    // needs the governed auth.mfa.consume correlation). Current contract:
    // AUTHENTICATED_ADMIN may delete without TOTP.
    const delRes = await api.delete(`${AI_BASE}/ai_model/${model.uuid}?version=${modelVersion}`);
    expect(delRes.status()).toBe(200);

    // ── cleanup: hard-delete the ad-hoc rows + their audit residue ──────
    // (API delete needs a TOTP step-up token the ephemeral actor lacks;
    //  direct SQL mirrors what the dal purge path would do.)
    await pool.query(`DELETE FROM ai.ai_cerebellum_audit WHERE entity_uuid = $1`, [cere.uuid]);
    await pool.query(`DELETE FROM ai.ai_cerebellum WHERE uuid = $1`, [cere.uuid]);
    await pool.query(`DELETE FROM ai.ai_models_audit WHERE entity_uuid = $1`, [model.uuid]);
    await pool.query(`DELETE FROM ai.ai_models WHERE uuid = $1`, [model.uuid]);
  });
});
