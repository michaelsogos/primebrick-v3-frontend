import { test, expect } from "@playwright/test";
import { loginAsTestAdmin, loginAsTestUser } from "./helpers/admin-login";
import { extJsonParse } from "@primebrick/core/ext-json";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { simulateMachineWithoutWebGPU } from "./helpers/webgpu-absent";

/**
 * Agentic assistant page — the end-user contract (Part AE L1.SEC).
 *
 * The page at /system/nimue/assistant is a remote module-owned page riding the
 * RemotePageMount machinery. This spec exists because of a real incident:
 * the morning after the chrome landed, the real admin user found every ai
 * page stuck in infinite loading — and NOTHING in the suite would ever have
 * caught it. Manual proof-of-9 with a fresh ephemeral actor does not cover
 * the axes that hurt real users: RBAC grants, denial honesty, regressions
 * on sibling pages in the same chunk.
 *
 * End-user contract codified here:
 *   1. an admin opens the page → the real conversational chrome renders
 *      (composer + empty state), never an infinite spinner;
 *   2. typing enables submit, Enter sends, the user's own message renders
 *      as a right-aligned bubble and the composer clears for the next one;
 *   3. the layout flip survives a full reload (persistence contract);
 *   4. a non-admin WITHOUT the access grant never sees the nav leaf and
 *      never mounts the page — direct navigation ends in an honest denial
 *      (403 error surface), NEVER an infinite spinner;
 *   5. regression: /system/nimue/console — the sibling page in the same chunk
 *      — still mounts for an admin.
 */

const ASSISTANT_URL = "/system/nimue/assistant";
const CONSOLE_URL = "/system/nimue/console";
const PAGE = '[data-testid="agentic-page"]';
const COMPOSER = '[data-testid="agentic-chat-composer"]';
const EMPTY_STATE = '[data-testid="agentic-chat-empty"]';
const MESSAGE = '[data-testid="agentic-chat-message"]';
const FLIP = '[data-testid="agentic-flip"]';
const REMOTE_LOADING = '[data-testid="remote-page-loading"]';
const REMOTE_CONTENT = '[data-testid="remote-page-content"]';

test.describe("agentic assistant — chrome end-user contract", () => {
  test.beforeEach(async ({ page }) => {
    await simulateMachineWithoutWebGPU(page.context());
    await loginAsTestAdmin(page);
  });

  test("admin opens the page — chrome renders, never infinite loading", async ({ page }) => {
    await page.goto(ASSISTANT_URL);
    await expect(page.locator(PAGE)).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.locator(EMPTY_STATE)).toBeVisible({ timeout: WAIT_BUDGET_MS });
    // The forbidden end-state: the loading skeleton must be gone once mounted.
    await expect(page.locator(REMOTE_LOADING)).toHaveCount(0);
  });

  test("typing enables submit — Enter sends — bubble renders and composer clears", async ({ page }) => {
    await page.goto(ASSISTANT_URL);
    await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS });

    const textarea = page.locator(`${COMPOSER} textarea`);
    const submit = page.locator(`${COMPOSER} button[type="submit"], ${COMPOSER} form button`).last();

    await expect(submit).toBeDisabled();
    const text = "messaggio di prova e2e";
    await textarea.fill(text);
    await expect(submit).toBeEnabled();

    await textarea.press("Enter");
    await expect(page.locator(MESSAGE).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.locator(MESSAGE).first()).toContainText(text);
    // The composer clears for the next message (clearOnSubmit contract).
    await expect(textarea).toHaveValue("");
    // Empty input never sends: whitespace-only keeps submit disabled.
    await textarea.fill("   ");
    await expect(submit).toBeDisabled();
  });

  test("flip to lavagna persists across a full reload", async ({ page }) => {
    await page.goto(ASSISTANT_URL);
    await expect(page.locator(PAGE)).toBeVisible({ timeout: WAIT_BUDGET_MS });

    const before = await page.locator(PAGE).getAttribute("data-mode");
    await page.locator(FLIP).click();
    const flipped = await page.locator(PAGE).getAttribute("data-mode");
    expect(flipped, "flip must change the layout mode").not.toBe(before);

    await page.reload();
    await expect(page.locator(PAGE)).toBeVisible({ timeout: WAIT_BUDGET_MS });
    expect(
      await page.locator(PAGE).getAttribute("data-mode"),
      "the flipped mode must survive a full reload (localStorage contract)",
    ).toBe(flipped);
  });

  test("regression — the console sibling page in the same chunk still mounts", async ({ page }) => {
    await page.goto(CONSOLE_URL);
    // Honest end-state: the page content mounts — never the infinite skeleton.
    await expect(page.locator(REMOTE_CONTENT)).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.locator(REMOTE_LOADING)).toHaveCount(0);
  });

  test("ONE name everywhere — nav leaf ≡ page H1 ≡ tab title, and the name is the ratified one", async ({ page }) => {
    // L1.NAMING contract (user decree 2026-12-17): the page title derives
    // from the nav leaf — the canonical PageHeader fallback — never from a
    // second hand-authored key that can drift. The name is "Assistente
    // Agentico" in every surface the user sees — the suite actor runs the
    // en-US locale, so the asserted rendering is the en-US translation.
    const RATIFIED_NAME = "Agentic Assistant";
    await page.goto(ASSISTANT_URL);
    await expect(page.locator(PAGE)).toBeVisible({ timeout: WAIT_BUDGET_MS });

    const navLeaf = page.locator(`a[href="${ASSISTANT_URL}"]`).first();
    await expect(navLeaf).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const navText = (await navLeaf.textContent())?.trim() ?? "";

    const h1 = page.locator('[data-testid="page-header-title"]');
    await expect(h1).toBeVisible({ timeout: WAIT_BUDGET_MS });
    const h1Text = (await h1.textContent())?.trim() ?? "";

    expect(navText, "the nav leaf carries the ratified name").toBe(RATIFIED_NAME);
    expect(h1Text, "the page H1 derives from the nav leaf — ONE name, never drift").toBe(navText);
    await expect(page, "the browser tab carries the same name").toHaveTitle(new RegExp(`^${RATIFIED_NAME} · `));
  });
});

test.describe("agentic assistant — RBAC access axis", () => {
  test("non-admin without the grant: nav leaf absent, direct nav is an honest denial", async ({ page }) => {
    await loginAsTestUser(page);

    await page.goto(ASSISTANT_URL);
    // The non-admin must NEVER see the chrome nor spin forever. The honest
    // end-states: the shell's 403 error surface, or a redirect away from the
    // route. Infinite loading is the incident defect — assert against it.
    await page.waitForTimeout(WAIT_BUDGET_MS);
    const seesPage = await page.locator(PAGE).count();
    const stillLoading = await page.locator(REMOTE_LOADING).count();
    const catchallResolving = await page.locator('[data-testid="catchall-page-resolving"]').count();

    expect(seesPage, "non-admin must never see the assistant page chrome").toBe(0);
    expect(stillLoading + catchallResolving, "non-admin must never face an infinite spinner — denial must be honest and terminal").toBe(0);
  });

  test("non-admin: the ai module nav leaves do not render in discovery", async ({ page }) => {
    await loginAsTestUser(page);
    const res = await page.request.get("/api/v1/modules");
    expect(res.ok()).toBeTruthy();
    const body = await res.text().then((t) => extJsonParse<Record<string, unknown>>(t));
    const modules = (body.modules ?? body) as Array<{ id: string; nav?: Array<{ href?: string }>; accessible?: boolean }>;
    const ai = modules.find((m) => m.id === "ai");
    const leaves = (ai?.nav ?? []).map((l) => l.href ?? "");
    // Without access.system.ai.* the actor reaches zero leaves — the
    // assistant leaf in particular must never be offered.
    expect(leaves, "non-admin must not receive the assistant nav leaf").not.toContain(ASSISTANT_URL);
  });
});
