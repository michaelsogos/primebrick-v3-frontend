import { test, expect } from "@playwright/test";
import { loginAsTestAdmin, E2E_ADMIN_USERNAME } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { extJsonParse } from "@primebrick/core";

/**
 * AUDIT ATTRIBUTION SNAPSHOT — the end-to-end freeze contract
 * (combo-api-pagination plan, task 9 completion — read path consumption):
 *
 * The audit wire must serve the actor's name FROZEN AT WRITE TIME. This spec
 * proves the full chain on the real stack — gateway proxy, service, dal,
 * postgres — with the sharpest possible experiment:
 *
 *   1. create a customer as the ephemeral admin → audit row freezes the name
 *   2. RENAME the admin's profile display_name in the DB (the person rebrands)
 *   3. the audit wire must still serve the ORIGINAL name — history never moves
 *
 * RED without the read-path coalesce: the live join would serve the NEW name,
 * rewriting history. Lifecycle owned inline: the original name is restored in
 * a finally — the ephemeral actor is deleted at teardown regardless.
 */

const TS = Date.now();
const MARK = `E2E AuditSnapshot ${TS}`;
const CRM = "/svc/crm/api/v1/entities/customer";

interface AuditWireRow {
  action: string;
  changed_by: string;
  changed_by_name: string | null;
}

test("audit wire serves the write-time frozen name even after the profile is renamed", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await loginAsTestAdmin(page);
  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

  const pool = getPool();

  // 1 — the write through the real gateway.
  const created = await page.request.post(CRM, {
    data: { entity: { status: "ACTIVE", display_name: MARK } },
  });
  expect(created.status(), "the create lands").toBeLessThan(400);
  const body = extJsonParse<{ uuid?: string; row?: { uuid?: string }; entity?: { uuid?: string } }>(
    await created.text(),
  );
  const uuid = (body.uuid ?? body.row?.uuid ?? body.entity?.uuid) as string;
  expect(uuid, "the create returns the row identity").toBeTruthy();

  // The actor identity comes from the audit row itself — zero assumptions
  // about idp mappings. The write is fire-and-forget: poll within budget.
  let profileUuid = "";
  let originalName = "";
  await expect
    .poll(async () => {
      const r = await pool.query(
        `SELECT a.changed_by, p.display_name FROM crm.customers_audit a
         LEFT JOIN public.user_profiles p ON p.uuid::text = a.changed_by
         WHERE a.entity_uuid = $1 ORDER BY a.changed_at DESC LIMIT 1`,
        [uuid],
      );
      if (r.rows.length && r.rows[0].display_name) {
        profileUuid = r.rows[0].changed_by as string;
        originalName = r.rows[0].display_name as string;
        return true;
      }
      return false;
    })
    .toBe(true);
  expect(originalName, "the write-time actor carries a display name").toBeTruthy();

  // 2 — the person rebrands: rename the profile AFTER the write.
  await pool.query(`UPDATE public.user_profiles SET display_name = $1 WHERE uuid = $2`, [
    `${originalName} RENAMED`,
    profileUuid,
  ]);
  try {
    // 3 — the audit wire through the gateway must serve the ORIGINAL frozen name.
    const auditRes = await page.request.get(`${CRM}/${uuid}/audit?page=1&limit=5`);
    expect(auditRes.status(), "the audit endpoint answers").toBe(200);
    const wire = extJsonParse<{ data: AuditWireRow[] }>(await auditRes.text());
    const insertRow = wire.data.find((r) => r.action === "INSERT");
    expect(insertRow, "the INSERT audit row is on the wire").toBeTruthy();
    expect(
      insertRow!.changed_by_name,
      "history never moves: the wire must serve the write-time frozen name, not the live join",
    ).toBe(originalName);
    expect(
      insertRow!.changed_by_name,
      "the frozen name is never the raw uuid — attribution must stay human-readable",
    ).not.toBe(insertRow!.changed_by);
  } finally {
    await pool.query(`UPDATE public.user_profiles SET display_name = $1 WHERE uuid = $2`, [
      originalName,
      profileUuid,
    ]);
  }
});
