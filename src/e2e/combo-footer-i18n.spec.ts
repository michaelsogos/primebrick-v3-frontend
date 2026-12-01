import { test, expect } from "@playwright/test";
import { extJsonParse } from "@primebrick/core";
import { loginAsTestAdmin } from "./helpers/admin-login";

/**
 * Combo footer i18n — the end-user contract (combo-api-pagination-plan.md,
 * Part E). The footer keys must be seeded in public.translations for ALL
 * SEVEN supported languages at birth — "never a phase 2". Today they live
 * only in the FE en-GB fallback: this spec is RED until the BE patch lands.
 */

const LANGS = ["de-DE", "en-GB", "en-US", "es-ES", "fr-FR", "it-IT", "pt-PT"] as const;
const KEYS = ["app.common.showing_x_of_y", "app.common.actors"] as const;

test.describe("combo footer i18n — seeded in all 7 languages", () => {
  for (const lang of LANGS) {
    test(`${lang}: both footer keys resolve in the public dict`, async ({ page }) => {
      await loginAsTestAdmin(page);
      const res = await page.request.get(`/api/v1/system/translations/public/${lang}`);
      expect(res.status()).toBe(200);
      const dict = extJsonParse<Record<string, string>>(await res.text());
      for (const key of KEYS) {
        expect(dict[key], `${key} missing in ${lang}`).toBeTruthy();
      }
      if (lang !== "en-GB" && lang !== "en-US") {
        expect(
          dict["app.common.actors"],
          `${lang} actors must not be the English fallback`,
        ).not.toBe("actors");
      }
    });
  }
});
