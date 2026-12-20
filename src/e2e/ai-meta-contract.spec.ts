/**
 * Batch B — ai entities meta contract + nav:false end-user proof.
 *
 * User ratifications 2026-12-17 (binding, plan ai-module-vertical-stream.md):
 *  - nav:false on ai_model — the standard list/create pages die (the
 *    platform's canonical death: unreachable, denial indistinguishable
 *    from nonexistence, redirect to the safe page), the console is the
 *    only management surface; entity API stays fully alive
 *  - harness fields + power_level are immutable ownership — processes write
 *    them, never the user
 *  - numeric columns typed number — right-align/locale/filters contract
 *  - no title_key in CRUD metas — canonical page-title templates cover them
 *
 * The spec encodes the END-USER result: what a browser user sees (dead
 * surface — denied+redirected per access-axis doctrine, no sidebar leaf)
 * and what any meta consumer receives (the served contract).
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { extJsonParse } from "@primebrick/core/ext-json";

interface ServedMetaProbe {
  title_key?: string;
  columns?: Array<{ key: string; type?: string; immutable?: boolean }>;
}
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const AI_ENTITIES = "/svc/nimue/api/v1/entities";

test.describe("ai entities meta contract + nav:false (Batch B)", () => {
  test("ai_model standard pages are dead: unreachable+redirected, no sidebar leaf, API alive", async ({ page }) => {
    await loginAsTestAdmin(page);

    // ── the ratified death, platform-canonical shape: a nav:false entity
    //    contributes no leaf, so the access axis finds no surviving leaf or
    //    route for the path — denial is deliberately indistinguishable from
    //    nonexistence (access-guard doctrine), the user is notified and
    //    redirected to the module's safe page. The standard CRUD surface
    //    never renders. ────────────────────────────────────────────────────
    await page.goto("/system/nimue/ai_models", { waitUntil: "domcontentloaded" });
    await page.waitForURL(
      (url) => !url.pathname.startsWith("/system/nimue/ai_models"),
      { timeout: WAIT_BUDGET_MS },
    );
    await expect(
      page.getByTestId("elt-reload-strip"),
      "the standard entity table must never render for the dead list",
    ).toHaveCount(0);

    // ── same death for the create page ───────────────────────────────────
    await page.goto("/system/nimue/ai_models/create", { waitUntil: "domcontentloaded" });
    await page.waitForURL(
      (url) => !url.pathname.startsWith("/system/nimue/ai_models"),
      { timeout: WAIT_BUDGET_MS },
    );

    // ── the sidebar carries no leaf pointing at the dead surface ─────────
    await page.goto("/system/nimue/console", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(500); // sidebar settle — leaf list is runtime-derived
    await expect(
      page.locator("a[href='/system/nimue/ai_models']"),
      "no sidebar leaf may point at the dead standard list",
    ).toHaveCount(0);

    // ── the entity API is fully alive — the console consumes all of it ────
    const metaRes = await page.request.get(`${AI_ENTITIES}/ai_model/meta`);
    expect(metaRes.status(), "ai_model meta endpoint must stay alive — API is never nav").toBe(200);
    const listRes = await page.request.get(`${AI_ENTITIES}/ai_model/list`);
    expect(listRes.status(), "ai_model list endpoint must stay alive").toBe(200);
  });

  test("ai_model served meta: no title_key, numeric types, harness+power_level immutable", async ({ page }) => {
    await loginAsTestAdmin(page);
    const res = await page.request.get(`${AI_ENTITIES}/ai_model/meta`);
    expect(res.status()).toBe(200);
    const meta = await res.text().then((t) => extJsonParse<ServedMetaProbe>(t));

    // ── canonical page-title templates cover CRUD metas — title_key is a
    //    MUST-NOT and must not cross the wire at all. ─────────────────────
    expect(
      meta.title_key,
      "ai_model meta must not carry title_key — canonical page_title templates own the titles",
    ).toBeUndefined();

    // ── numeric domain columns typed number — the canonical contract
    //    (right-align, locale formatting, numeric filters downstream). ─────
    const numericKeys = [
      "rank", "temperature", "top_p", "max_tokens",
      "repetition_penalty", "sort_order", "download_size_mb", "vram_mb",
    ];
    for (const key of numericKeys) {
      const col = meta.columns?.find((c) => c.key === key);
      if (!col) throw new Error(`column ${key} must exist in served meta`);
      expect(col.type, `column ${key} must be typed number, not text`).toBe("number");
    }

    // ── ownership truth: harness/process-written fields + the derived
    //    power_level are immutable — never user-written, always in payloads.─
    const immutableKeys = [
      "power_level", "rank", "test_scores", "execution_config",
      "working_set_mb", "working_set_source", "working_set_detail",
      "kv_cache_bytes_per_token", "flops_per_token",
    ];
    for (const key of immutableKeys) {
      const col = meta.columns?.find((c) => c.key === key);
      if (!col) throw new Error(`column ${key} must be present in the served contract — payloads feed the console`);
      expect(col.immutable, `column ${key} must be immutable — written by processes, never by users`).toBe(true);
    }
  });

  test("ai_cerebellum served meta: no title_key, numeric tuning types", async ({ page }) => {
    await loginAsTestAdmin(page);
    const res = await page.request.get(`${AI_ENTITIES}/ai_cerebellum/meta`);
    expect(res.status()).toBe(200);
    const meta = await res.text().then((t) => extJsonParse<ServedMetaProbe>(t));

    expect(
      meta.title_key,
      "ai_cerebellum meta must not carry title_key",
    ).toBeUndefined();

    for (const key of ["temperature", "top_p", "max_tokens", "repetition_penalty"]) {
      const col = meta.columns?.find((c) => c.key === key);
      if (!col) throw new Error(`cerebellum column ${key} must exist`);
      expect(col.type, `cerebellum column ${key} must be typed number`).toBe("number");
    }
  });
});
