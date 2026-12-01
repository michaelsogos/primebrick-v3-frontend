import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";

/**
 * Translation curation — seeded editorial values are curated data, and a
 * correction must survive a fresh bootstrap (patch-provenance) AND reach
 * the running system (cache invalidation). First entry: the user curated
 * job.entities.job_schedule.plural it-IT → "Pianificazioni" — the formal
 * entity plural deliberately matches the nav chrome for this entity.
 */

test.describe("translations curation — job_schedule plural it-IT", () => {
  test('module dict serves "Pianificazioni" (not "Pianificazioni Job")', async ({ page }) => {
    await loginAsTestAdmin(page);
    const res = await page.request.get(`/api/v1/system/translations/job/it-IT`);
    expect(res.status()).toBe(200);
    const dict = (await res.json()) as Record<string, string>;
    expect(dict["job.entities.job_schedule.plural"], "plural must be the curated value").toBe(
      "Pianificazioni",
    );
  });
});
