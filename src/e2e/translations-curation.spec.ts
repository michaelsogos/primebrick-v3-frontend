import { test, expect } from "@playwright/test";
import { extJsonParse } from "@primebrick/core";
import { loginAsTestAdmin } from "./helpers/admin-login";

/**
 * Translation curation — seeded editorial values are curated data, and a
 * correction must survive a fresh bootstrap (patch-provenance) AND reach
 * the running system (cache invalidation).
 *
 * First entry: chancellor.entities.job_schedule.plural curated to the bare noun
 * in every language — the "Job" disambiguator is noise for the entity
 * that IS the scheduling construct (user-curated editorial principle,
 * applied per language with linguistic judgment, never mechanically).
 * Nav keys are chrome and MAY diverge by design — they are not touched.
 */

const PLURAL_CURATED: Record<string, string> = {
  "de-DE": "Zeitpläne",
  "en-GB": "Schedules",
  "en-US": "Schedules",
  "es-ES": "Programaciones",
  "fr-FR": "Planifications",
  "it-IT": "Pianificazioni",
  "pt-PT": "Agendamentos",
};

test.describe("translations curation — job_schedule plural bare noun", () => {
  for (const [lang, expected] of Object.entries(PLURAL_CURATED)) {
    test(`${lang}: module dict serves "${expected}"`, async ({ page }) => {
      await loginAsTestAdmin(page);
      const res = await page.request.get(`/api/v1/system/translations/job/${lang}`);
      expect(res.status()).toBe(200);
      const dict = extJsonParse<Record<string, string>>(await res.text());
      expect(dict["chancellor.entities.job_schedule.plural"], `plural drifted in ${lang}`).toBe(expected);
    });
  }
});
