import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { extJsonParse } from "@primebrick/core";

/**
 * audit-actors census — the WIRE contract end-user proof on the real stack
 * (combo-api-pagination-plan.md, tasks 1+2). The dal-level spec proves the
 * SQL semantics; this spec proves the envelope reaches the consumer through
 * the gateway: pagination shape, ordering groups, server-side search.
 */

const JOB = "/svc/chancellor/api/v1/entities/job_trigger/audit-actors";

interface CensusEnvelope {
  items: { value: string; label: string; group: number }[];
  page: number;
  page_size: number;
  total: number | string | bigint;
}

test.describe("audit-actors census — wire contract", () => {
  test("the endpoint answers the paged envelope: items + page + page_size + total", async ({ page }) => {
    await loginAsTestAdmin(page);
    const res = await page.request.get(`${JOB}?page=1&page_size=5`);
    expect(res.status()).toBe(200);
    const body = extJsonParse<CensusEnvelope>(await res.text());
    expect(Array.isArray(body.items)).toBe(true);
    expect(Number(body.page)).toBe(1);
    expect(Number(body.page_size)).toBe(5);
    expect(body.items.length).toBeLessThanOrEqual(5);
    expect(Number(body.total)).toBeGreaterThan(0);
  });

  test("ordering groups: every resolved-name actor precedes every unresolved uuid", async ({ page }) => {
    await loginAsTestAdmin(page);
    const res = await page.request.get(`${JOB}?page=1&page_size=100`);
    const body = extJsonParse<CensusEnvelope>(await res.text());
    const uuidRe = /^[0-9a-f-]{36}$/i;
    const isResolved = (i: { value: string; label: string }) => i.label !== i.value;
    const firstUnresolvedUuid = body.items.findIndex((i) => !isResolved(i) && uuidRe.test(i.value));
    const lastResolved = body.items.map((i, ix) => (isResolved(i) ? ix : -1)).filter((ix) => ix >= 0).pop() ?? -1;
    if (firstUnresolvedUuid >= 0 && lastResolved >= 0) {
      expect(lastResolved, "no resolved actor after an unresolved uuid").toBeLessThan(firstUnresolvedUuid);
    }
  });

  test("search filters server-side: total shrinks and items match", async ({ page }) => {
    await loginAsTestAdmin(page);
    const all = extJsonParse<CensusEnvelope>(await (await page.request.get(`${JOB}?page=1&page_size=100`)).text());
    const probe = all.items.find((i) => i.label.length >= 3);
    expect(probe, "at least one census actor exists").toBeTruthy();
    const term = probe!.label.slice(0, 4);
    const res = await page.request.get(`${JOB}?page=1&page_size=100&search=${encodeURIComponent(term)}`);
    const filtered = extJsonParse<CensusEnvelope>(await res.text());
    expect(filtered.items.length).toBeGreaterThan(0);
    expect(Number(filtered.total)).toBeLessThanOrEqual(Number(all.total));
    for (const item of filtered.items) {
      const hay = `${item.label} ${item.value}`.toLowerCase();
      expect(hay).toContain(term.toLowerCase());
    }
  });

  test("page_size above the 250 wire ceiling → 422 ERR13, fail-closed never clamped", async ({ page }) => {
    await loginAsTestAdmin(page);
    const rejected = await page.request.get(`${JOB}?page=1&page_size=251`);
    expect(rejected.status()).toBe(422);
    const err = extJsonParse<{ internal_code?: string }>(await rejected.text());
    expect(err.internal_code).toBe("ERR13");
    // the ceiling itself is legitimate — 250 must pass
    const accepted = await page.request.get(`${JOB}?page=1&page_size=250`);
    expect(accepted.status()).toBe(200);
  });

  test("every item carries its ordering group (1=person, 2=fictitious writer, 3=orphan uuid)", async ({ page }) => {
    await loginAsTestAdmin(page);
    const res = await page.request.get(`${JOB}?page=1&page_size=100`);
    const body = extJsonParse<CensusEnvelope>(await res.text());
    expect(body.items.length).toBeGreaterThan(0);
    for (const item of body.items) {
      expect([1, 2, 3], `${item.value} carries a valid group`).toContain(Number(item.group));
    }
    // group coherence: resolved-name rows are group 1; bare uuids with
    // label===value are group 3; fictitious writers in between are group 2.
    const uuidRe = /^[0-9a-f-]{36}$/i;
    for (const item of body.items) {
      if (uuidRe.test(item.value) && item.label === item.value) {
        expect(Number(item.group), `orphan ${item.value} is group 3`).toBe(3);
      }
    }
    // non-decreasing order — the wire ordering contract rides the group
    const groups = body.items.map((i) => Number(i.group));
    const sorted = [...groups].sort((a, b) => a - b);
    expect(groups).toEqual(sorted);
  });

});
