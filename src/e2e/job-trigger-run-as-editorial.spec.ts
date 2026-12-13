/**
 * job_trigger run_as editorial prevention — the upstream half of lane
 * coherence: impossible run_as options must be NON-SELECTABLE in the
 * create form, editorially, before the user can compose them — the
 * server-side 400 is the second net, never the UX.
 *
 * End-user contracts (campaign freeze, row FORM):
 *   IC-1 — when the selected target callable carries non-empty
 *     `permissions` in the census (user-required lane — `emailsender.send`
 *     is the canonical live vehicle), the `system` option is disabled
 *     AND cannot be selected; if `system` was already chosen and the
 *     target then becomes user-required, the form coercively flips
 *     run_as away untainted (symmetric of the shipped originator→author
 *     effect).
 *   IC-2 (regression pin — already shipped) — with no `event_subject`
 *     the `originator` option is disabled/non-selectable.
 *   Reason surfacing — a disabled option carries an explanation the
 *     user can reach (title/aria), never a silent grey.
 *
 * Harness: the create CTA opens the archetype in a NEW TAB (popup
 * contract, job-trigger-form-lifecycle.spec.ts). Conventions:
 * e2e-browser-session.md — no waitForTimeout.
 */
import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.use({ actionTimeout: 5000 });
test.describe.configure({ mode: "serial" });

/** Open the job_trigger create archetype in its popup tab. */
async function openCreateForm(page: Page, context: BrowserContext): Promise<Page> {
  await page.goto("/system/job/job_triggers", { waitUntil: "domcontentloaded" });
  await expect(page.locator("table")).toBeVisible();
  const [popup] = await Promise.all([
    context.waitForEvent("page", { timeout: WAIT_BUDGET_MS }),
    page.getByTestId("entity-create-cta").click(),
  ]);
  await popup.waitForLoadState("domcontentloaded");
  await expect(popup.getByTestId("entity-form-surface")).toBeVisible();
  return popup;
}

/** Open a combo inside its field shell; options render at popup level. */
async function clickComboOption(popup: Page, fieldKey: string, text: RegExp | string) {
  await popup.getByTestId(`entity-form-field-${fieldKey}`).locator('[role="combobox"]').click();
  await popup.locator('[role="option"]:visible').filter({ hasText: text }).first().click();
  await popup.keyboard.press("Escape");
}

/** Open the run_as dropdown and return its option rows (popover stays open). */
async function openRunAsOptions(popup: Page) {
  await popup.getByTestId("entity-form-field-run_as").locator('[role="combobox"]').click();
  const options = popup.locator('[role="option"]:visible');
  await expect(options.first()).toBeVisible();
  return options;
}

/** Reveal the disabled partition via the eye-CTA inside the open dropdown. */
async function revealDisabledOptions(popup: Page) {
  const eye = popup.locator("[data-testid$=\"-toggle-disabled\"]").first();
  await eye.click();
}

test.describe("job_trigger run_as editorial prevention", () => {
  test("IC-1 — user-required target disables `system` (attribute + behavior + reason)", async ({ page, context }) => {
    await loginAsTestAdmin(page);
    const popup = await openCreateForm(page, context);
    try {
      await clickComboOption(popup, "target_subject", /emailsender\.send/i);

      const runAsOptions = await openRunAsOptions(popup);
      await revealDisabledOptions(popup);
      const systemOpt = runAsOptions.filter({ hasText: /system/i }).first();
      await expect(systemOpt).toBeVisible();
      // Editorial contract: the option renders disabled (bits-ui data-disabled)
      // AND carries a reachable explanation — never a silent grey.
      await expect(systemOpt).toHaveAttribute("data-disabled", /.*/);
      await expect(systemOpt).toHaveAttribute("aria-disabled", "true");

      // Behavior teeth — activating the disabled option must NOT bind it.
      await systemOpt.click({ force: true });
      await popup.keyboard.press("Escape");
      const shell = popup.getByTestId("entity-form-field-run_as");
      await expect(shell.locator('[role="combobox"]')).not.toContainText(/system/i);
    } finally {
      await popup.close();
    }
  });

  test("IC-1 — coercive flip: `system` selected, target becomes user-required → run_as leaves system", async ({ page, context }) => {
    await loginAsTestAdmin(page);
    const popup = await openCreateForm(page, context);
    try {
      // No target yet — `system` is selectable (no callable constraint).
      await clickComboOption(popup, "run_as", /system/i);
      const shell = popup.getByTestId("entity-form-field-run_as");
      await expect(shell.locator('[role="combobox"]')).toContainText(/system/i);

      // Picking the user-required callable must flip the selection away.
      await clickComboOption(popup, "target_subject", /emailsender\.send/i);
      await expect(shell.locator('[role="combobox"]')).not.toContainText(/system/i);
    } finally {
      await popup.close();
    }
  });

  test("reason hint — user-required target: the disabled `system` option carries the explanation as a visible line, no hover", async ({ page, context }) => {
    await loginAsTestAdmin(page);
    const popup = await openCreateForm(page, context);
    try {
      await clickComboOption(popup, "target_subject", /emailsender.send/i);
      const runAsOptions = await openRunAsOptions(popup);
      await revealDisabledOptions(popup);
      const systemOpt = runAsOptions.filter({ hasText: /system/i }).first();
      await expect(systemOpt).toBeVisible();
      await expect(systemOpt).toHaveAttribute("aria-disabled", "true");
      // End-user contract (ratified 2026-12-10): the WHY is a static hint line
      // rendered under the option label — visible without any hover or tooltip
      // interaction, in plain human language, never wire jargon.
      await expect(systemOpt).toContainText(/requires a user.?s permissions/i);
    } finally {
      await popup.close();
    }
  });

  test("reason hint — no event_subject: the disabled `originator` option explains it needs an event", async ({ page, context }) => {
    await loginAsTestAdmin(page);
    const popup = await openCreateForm(page, context);
    try {
      const runAsOptions = await openRunAsOptions(popup);
      await revealDisabledOptions(popup);
      // The user-facing label is "User Event" (run_as_labels_clarity patch) —
      // never the wire name "originator".
      const originatorOpt = runAsOptions.filter({ hasText: /user event/i }).first();
      await expect(originatorOpt).toBeVisible();
      await expect(originatorOpt).toHaveAttribute("aria-disabled", "true");
      await expect(originatorOpt).toContainText(/only when the trigger is activated by an event/i);
    } finally {
      await popup.close();
    }
  });

  test("IC-2 pin — no event_subject: `originator` is disabled (shipped behavior, regression guard)", async ({ page, context }) => {
    await loginAsTestAdmin(page);
    const popup = await openCreateForm(page, context);
    try {
      const runAsOptions = await openRunAsOptions(popup);
      await revealDisabledOptions(popup);
      const originatorOpt = runAsOptions.filter({ hasText: /user event/i }).first();
      await expect(originatorOpt).toBeVisible();
      await expect(originatorOpt).toHaveAttribute("aria-disabled", "true");
      // Behavior teeth — activating the disabled option must NOT bind it.
      await originatorOpt.click({ force: true });
      await popup.keyboard.press("Escape");
      const shell = popup.getByTestId("entity-form-field-run_as");
      await expect(shell.locator("[role=\"combobox\"]")).not.toContainText(/user event/i);
    } finally {
      await popup.close();
    }
  });
});
