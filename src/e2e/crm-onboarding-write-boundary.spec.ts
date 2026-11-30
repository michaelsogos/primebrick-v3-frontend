import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { extJsonParse } from "@primebrick/core";

/**
 * `@IanaOf`/`@WriteOnce` — the WRITE BOUNDARY contract
 * (arch-ianaof-write-once-datetime-widget plan, task 9):
 *
 * The pair is ONE logical field enforced at the write boundary — the UI is
 * only the first net; direct API writes must be impossible to malform:
 *
 *   1. ATOMICITY (from `@IanaOf`): any write — create or update — carrying
 *      only ONE column of the pair is REJECTED as a malformed write of one
 *      logical field (4xx). Both columns or neither, always.
 *   2. FREEZE (from `@WriteOnce`): once the pair is set, ANY write touching
 *      an already-set frozen column is rejected — absolute, per the
 *      no-correction-path ratified contract: same-value rewrite included,
 *      clearing included.
 *   3. Positive controls: a both-columns create succeeds, a pairless create
 *      succeeds, an update leaving the pair untouched succeeds.
 *
 * RED today: the write boundary does not know the pair — every malformed or
 * frozen write lands silently. The UI freeze is cosmetic until this closes.
 */

const TS = Date.now();
const MARK = `E2E WriteBoundary ${TS}`;
const CRM = "/svc/crm/api/v1/entities/customer";

interface Row {
  uuid: string;
  version: number | bigint;
}

test.describe("crm onboarding pair — write boundary enforcement", () => {
  test.afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM crm.customers WHERE display_name LIKE $1", [`${MARK}%`]);
  });

  test("one-column writes are malformed, frozen writes are rejected, honest writes pass", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await loginAsTestAdmin(page);
    // The session cookie rides page.request — login state is established by
    // the helper navigating; anchor on any page so the context is live.
    await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });

    const create = (entity: Record<string, unknown>) =>
      page.request.post(CRM, { data: { entity } });
    const update = (row: Row, entity: Record<string, unknown>) =>
      page.request.put(`${CRM}/${row.uuid}`, {
        data: { entity: { ...entity, version: Number(row.version) } },
      });

    // ── Positive control 1: pairless create — null/null is the EXPECTED
    //    pre-onboarding state; nothing about the pair is mandatory. ──
    const pairless = await create({ status: "ACTIVE", display_name: `${MARK} pairless` });
    expect(
      pairless.status(),
      "a create carrying NEITHER pair column is a legitimate write — the pair is optional",
    ).toBeLessThan(400);

    // ── Positive control 2: both-columns create — the atomic first write. ──
    const instant = "2026-03-15T09:30:00.000Z";
    const zone = "Europe/Rome";
    const both = await create({
      status: "ACTIVE",
      display_name: `${MARK} both`,
      onboarding_at: instant,
      onboarding_time_zone: zone,
    });
    expect(
      both.status(),
      "a create carrying BOTH pair columns atomically is the legitimate first write",
    ).toBeLessThan(400);
    const bothRow = extJsonParse<Row & { row?: Row; entity?: Row }>(await both.text());
    const row: Row = {
      uuid: (bothRow.uuid ?? bothRow.row?.uuid ?? bothRow.entity?.uuid) as string,
      version: (bothRow.version ?? bothRow.row?.version ?? bothRow.entity?.version) as number,
    };
    expect(row.uuid, "the create returns the row identity").toBeTruthy();

    // ── ATOMICITY, create: one column without its partner is malformed. ──
    const instantOnly = await create({
      status: "ACTIVE",
      display_name: `${MARK} instant-only`,
      onboarding_at: instant,
    });
    expect(
      instantOnly.status(),
      "create carrying ONLY the instant — malformed write of ONE logical field",
    ).toBeGreaterThanOrEqual(400);

    const zoneOnly = await create({
      status: "ACTIVE",
      display_name: `${MARK} zone-only`,
      onboarding_time_zone: zone,
    });
    expect(
      zoneOnly.status(),
      "create carrying ONLY the zone — malformed write of ONE logical field",
    ).toBeGreaterThanOrEqual(400);

    // ── FREEZE: the pair is set on `row` — any write touching it dies. ──
    // Same-value rewrite — the strictest case: even a byte-identical pair
    // is a write on frozen columns (no correction path, absolute freeze).
    const rewrite = await update(row, { onboarding_at: instant, onboarding_time_zone: zone });
    expect(
      rewrite.status(),
      "update re-writing the pair — even same-value — is a write on frozen columns",
    ).toBeGreaterThanOrEqual(400);

    // ── ATOMICITY, update: one pair column alone is malformed even before
    //    the freeze question — the pair never travels separately. ──
    const partial = await update(row, { onboarding_at: "2026-03-15T10:30:00.000Z" });
    expect(
      partial.status(),
      "update carrying ONLY the instant — malformed write of ONE logical field",
    ).toBeGreaterThanOrEqual(400);

    // ── Positive control 3: the freeze is per-pair, never per-form — an
    //    update leaving the pair untouched writes every other field. ──
    const untouched = await update(row, { display_name: `${MARK} both renamed` });
    expect(
      untouched.status(),
      "update leaving the pair untouched succeeds — the freeze never locks the row",
    ).toBeLessThan(400);

    // ── DB truth: the pair on disk is STILL the first write — nothing of
    //    the rejected attempts leaked through. ──
    const pool = getPool();
    const db = await pool.query(
      "SELECT onboarding_at, onboarding_time_zone FROM crm.customers WHERE uuid = $1",
      [row.uuid],
    );
    expect(db.rows[0]?.onboarding_time_zone, "the frozen zone never moved").toBe(zone);
    expect(
      db.rows[0]?.onboarding_at?.toISOString?.() ?? db.rows[0]?.onboarding_at,
      "the frozen instant never moved",
    ).toBe(instant);
  });
});
