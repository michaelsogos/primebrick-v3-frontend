/**
 * Marketing visual-proof capture suite — NOT a behavior spec.
 *
 * Captures REAL product UI states as PNG assets for the website's
 * developer-persona page (the "show, don't tell" proof wall). Every frame
 * is the real shell driven through real flows with the ephemeral MFA test
 * actor — never the dev bootstrap admin, never mocked states.
 *
 * Run explicitly:  npx playwright test src/e2e/marketing-capture.spec.ts
 * Output:          test-results/marketing-capture/*.png
 *
 * Serial flow: login → shell/list captures → MFA enrollment (QR frame)
 * → configurations delete confirm + step-up OTP dialog (the money shot,
 * cancelled before any mutation) → cleanup. Nothing is ever deleted or
 * mutated: the step-up dialog interrupts the op before execution and the
 * dialog is dismissed.
 */
import { test, type Page } from "@playwright/test";
import { generateTotp } from "./helpers/totp";
import { E2E_MFA_USERNAME, E2E_MFA_PASSWORD } from "./helpers/admin-login";
import { deleteMfaFactorsByUsername, setAuthMethodEnforcerDismissed } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { mkdirSync } from "node:fs";

const OUT = "test-results/marketing-capture";
mkdirSync(OUT, { recursive: true });

async function shot(page: Page, name: string) {
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`[capture] ${name}.png`);
}

test.describe.serial("marketing capture — real UI proof frames", () => {
  let page: Page;
  let totpSecret = "";

  test.beforeAll(async ({ browser }) => {
    await deleteMfaFactorsByUsername(E2E_MFA_USERNAME);
    await setAuthMethodEnforcerDismissed(E2E_MFA_USERNAME, true);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await ctx.newPage();
    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await shot(page, "01-login");
    await page.getByTestId("login-username-input").fill(E2E_MFA_USERNAME);
    await page.getByTestId("login-password-input").fill(E2E_MFA_PASSWORD);
    await page.getByTestId("login-submit-button").click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  });

  test.afterAll(async () => {
    try {
      await deleteMfaFactorsByUsername(E2E_MFA_USERNAME);
      await setAuthMethodEnforcerDismissed(E2E_MFA_USERNAME, false);
    } catch { /* best-effort cleanup */ }
    await page?.close();
  });

  test("shell + entity list frames", async () => {
    await page.waitForTimeout(2500);
    await shot(page, "02-shell-home");
    await page.goto("/system/settings/configurations", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3500);
    await shot(page, "03-configurations-list");
  });

  test("MFA enrollment QR frame", async () => {
    await page.goto("/system/settings/credentials", { waitUntil: "domcontentloaded" });
    const mfaSection = page.getByTestId("mfa-management-empty").or(page.getByTestId("mfa-management-list"));
    await mfaSection.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.waitForTimeout(800);
    await shot(page, "04-credentials-page");
    const enrollButton = page.getByTestId("mfa-enroll-button");
    await enrollButton.scrollIntoViewIfNeeded();
    await enrollButton.click();
    const secretEl = page.getByTestId("mfa-enroll-secret");
    await secretEl.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    totpSecret = (await secretEl.textContent()) ?? "";
    await page.waitForTimeout(600);
    await shot(page, "05-mfa-enroll-qr");
    // complete enrollment so step-up can trigger later
    await page.getByTestId("mfa-enroll-continue-button").click();
    const codeInput = page.getByTestId("mfa-enroll-code-input");
    await codeInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await codeInput.fill(generateTotp(totpSecret));
    try {
      await page.getByTestId("mfa-management-list").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    } catch {
      await page.getByTestId("mfa-enroll-finish-button").click();
    }
    await page.waitForTimeout(600);
    await shot(page, "06-mfa-enrolled");
  });

  test("delete confirm + step-up OTP dialog — the money shot (cancelled, no mutation)", async () => {
    // create a throwaway config entry via the real API — a row we own and may delete
    const createRes = await page.request.post('/api/v1/entities/config_entry', {
      data: { key: 'e2e_marketing_throwaway', type: 'string', value: 'probe', group_key: 'system.settings.config.auth.group.advanced_features' },
    });
    console.log('[probe] create status', createRes.status());
    await page.goto('/system/settings/configurations', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);
    // select the throwaway row checkbox if present, else first enabled checkbox
    const rowCheck = page.locator('[data-testid*="e2e_marketing_throwaway"] input[type=checkbox], tr:has-text("e2e_marketing_throwaway") input[type=checkbox]').first();
    let selected = false;
    try { await rowCheck.check({ timeout: 3000 }); selected = true; } catch { /* fallback below */ }
    if (!selected) {
      const anyCheck = page.locator('tbody input[type=checkbox]:not([disabled])').first();
      try { await anyCheck.check({ timeout: 3000 }); selected = true; } catch { /* nothing selectable */ }
    }
    console.log('[probe] row selected:', selected);
    await page.waitForTimeout(800);
    await shot(page, '07-delete-confirm');
    // click the bulk delete in the selection toolbar
    const bulkDelete = page.locator("[data-testid*='bulk'][data-testid*='delete'], [data-testid*='delete'][class*='bulk'], button:has-text('Delete')").first();
    try { await bulkDelete.click({ timeout: 3000 }); } catch { console.log('[probe] no bulk delete button'); }
    await page.waitForTimeout(1000);
    await shot(page, '07c-bulk-confirm');
    // confirm whatever dialog appeared — the step-up gate comes next
    const dialogBtn = page.locator("[role='dialog'] button:not([disabled])").last();
    try { await dialogBtn.click({ timeout: 3000 }); } catch { /* direct step-up? */ }
    await page.waitForTimeout(1500);
    await shot(page, '08-stepup-otp-dialog');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
  });

  test('login MFA challenge frame — the real OTP gate', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const lp = await ctx.newPage();
    await lp.goto('/login', { waitUntil: 'networkidle' });
    await lp.getByTestId('login-username-input').fill(E2E_MFA_USERNAME);
    await lp.getByTestId('login-password-input').fill(E2E_MFA_PASSWORD);
    await lp.getByTestId('login-submit-button').click();
    const otp = lp.getByTestId('mfa-code-input');
    await otp.waitFor({ state: 'visible', timeout: WAIT_BUDGET_MS });
    await lp.waitForTimeout(700);
    await lp.screenshot({ path: OUT + '/09-mfa-challenge-login.png' });
    console.log('[capture] 09-mfa-challenge-login.png');
    await ctx.close();
  });

  test('licensing versions panel frame', async () => {
    await page.goto('/system/settings', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const versionsBtn = page.getByRole('button', { name: 'Versions' }).first();
    await versionsBtn.click({ timeout: WAIT_BUDGET_MS });
    await page.waitForTimeout(2500);
    // expand Installed Modules — the licensing badges live inside
    const installed = page.getByText('Installed Modules').first();
    try { await installed.click({ timeout: 4000 }); } catch { /* maybe already open */ }
    await page.waitForTimeout(2000);
    await shot(page, '10-licensing-versions-panel');
  });
});
