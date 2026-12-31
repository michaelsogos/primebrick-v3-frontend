/**
 * E2E Suite C — MFA enrollment + login MFA challenge + step-up.
 *
 * Flow:
 *   1. Test admin actor logs in (may or may not have MFA — we handle both cases).
 *   2. Actor navigates to credentials page → MFA management section.
 *   3. Actor enrolls a new MFA factor (TOTP) via the UI.
 *      - Extracts the TOTP secret from the enrollment dialog.
 *      - Generates a TOTP code using the helper.
 *      - Completes enrollment.
 *   4. Actor logs out.
 *   5. Actor logs in again → MFA challenge appears.
 *   6. Enter TOTP code → login succeeds.
 *   7. Cleanup: delete the enrolled MFA factor via the UI.
 *
 * Preconditions (enforced by global.setup.ts):
 *   - FE dev server on 5173, BE on 3001, Postgres on 5432.
 *   - Ephemeral E2E test actor (e2e_test_admin — never the dev bootstrap admin).
 *   - MFA enabled in auth config.
 *
 * Locators use data-testid exclusively (brittle-on-purpose convention).
 */
import { test, expect, type Page } from "@playwright/test";
import { generateTotp } from "./helpers/totp";
import { E2E_MFA_USERNAME, E2E_MFA_PASSWORD } from "./helpers/admin-login";
import { deleteMfaFactorsByUsername, setAuthMethodEnforcerDismissed } from "./helpers/db";

import { extJsonParse } from '@primebrick/core/ext-json';
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
// ─── Suite ──────────────────────────────────────────────────────────────────

test.describe.serial("Suite C — MFA enrollment + login MFA challenge", () => {
  let adminPage: Page;
  let totpSecret: string = "";

  test.beforeAll(async ({ browser }) => {
    // Delete any existing MFA factors for the test actor so login doesn't
    // trigger an MFA challenge.
    await deleteMfaFactorsByUsername(E2E_MFA_USERNAME);
    // Dismiss the auth method enforcer dialog via DB so it doesn't block
    // the profile page interaction. The dialog is now DB-persisted, not
    // sessionStorage-based.
    await setAuthMethodEnforcerDismissed(E2E_MFA_USERNAME, true);

    const adminContext = await browser.newContext();
    adminPage = await adminContext.newPage();

    // Login directly (not using loginAsAdmin helper — it uses domcontentloaded
    // which can race with the FE's hydration on IPv6).
    await adminPage.goto("/login", { waitUntil: "networkidle" });
    await adminPage.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await adminPage.getByTestId("login-username-input").fill(E2E_MFA_USERNAME);
    await adminPage.getByTestId("login-password-input").fill(E2E_MFA_PASSWORD);
    await adminPage.getByTestId("login-submit-button").click();
    await adminPage.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  });

  test.afterAll(async () => {
    // Cleanup: delete all MFA factors for the test actor via DB
    try {
      await deleteMfaFactorsByUsername(E2E_MFA_USERNAME);
      // Re-enable the auth method enforcer dialog for other suites
      await setAuthMethodEnforcerDismissed(E2E_MFA_USERNAME, false);
    } catch (e) {
      console.warn("[MFA E2E] Cleanup failed:", e);
    }
    await adminPage?.close();
  });

  test("Step 1: navigate to credentials page and find MFA section", async () => {
    // The auth method enforcer dialog was dismissed via DB in beforeAll.
    // No sessionStorage hack needed — the dialog is DB-persisted now.
    await adminPage.goto("/system/settings/credentials", { waitUntil: "domcontentloaded" });

    // Wait for the MFA management section to appear.
    // It only renders if MFA is enabled in auth config.
    const mfaSection = adminPage.getByTestId("mfa-management-empty").or(
      adminPage.getByTestId("mfa-management-list"),
    );
    await mfaSection.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  });

  test("Step 2: enroll a new MFA factor", async () => {
    // The custody ceremony (W3.5-A): the factor activates ONLY after custody
    // of the recovery codes is proven — the final form collects TWO proofs
    // together: the 6-digit app code and one recovery code retyped.
    //
    // We're in the empty state (factors were deleted in beforeAll).
    // Scroll to the MFA section and click the "enroll" button.
    const enrollButton = adminPage.getByTestId("mfa-enroll-button");
    await enrollButton.scrollIntoViewIfNeeded();
    await enrollButton.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await enrollButton.click();

    // Intro step — the identity re-proof: the password opens the ceremony.
    const passwordInput = adminPage.getByTestId("mfa-enroll-password-input");
    await passwordInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await passwordInput.fill(E2E_MFA_PASSWORD);
    await adminPage.getByTestId("mfa-enroll-begin-button").click();

    // QR step — the scan surface and the recovery codes.
    // The secret is displayed in a <code> element with data-testid="mfa-enroll-secret".
    const secretEl = adminPage.getByTestId("mfa-enroll-secret");
    await secretEl.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    totpSecret = await secretEl.textContent() ?? "";
    expect(totpSecret).toMatch(/^[A-Z2-7]+$/); // base32

    // Extract the first recovery code — the custody echo retypes it verbatim.
    // Each code is its own <code> block — container textContent concatenates
    // all twelve with no separator (measured: server rejects the echo with
    // VALIDATION_ERROR on recovery_echo).
    const firstRecoveryCode = ((await adminPage.getByTestId("mfa-recovery-codes").locator("code").first().textContent()) ?? "").trim();
    expect(firstRecoveryCode.length).toBeGreaterThanOrEqual(6);

    // Click "Continue" to move to the verify step.
    await adminPage.getByTestId("mfa-enroll-continue-button").click();

    // Wait for the code input to appear.
    const codeInput = adminPage.getByTestId("mfa-enroll-code-input");
    await codeInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    // Optionally fill a label.
    const labelInput = adminPage.getByTestId("mfa-enroll-label-input");
    await labelInput.fill("E2E Test Authenticator");

    // The custody echo — retype the first recovery code BEFORE the OTP:
    // bits-ui PinInput processes real keystrokes, not value injection —
    // .fill() never reaches the widget (measured), so the digits go in with
    // pressSequentially, and the auto-submit at the 6th digit needs the echo
    // already present.
    await adminPage.getByTestId("mfa-enroll-echo-input").fill(firstRecoveryCode);
    const code = generateTotp(totpSecret);
    await codeInput.pressSequentially(code);
    // Completion path: either the auto-submit fired at the 6th digit, or the
    // finish button — wait for the dialog to close either way.
    await adminPage.getByTestId("mfa-enroll-finish-button").click({ timeout: WAIT_BUDGET_MS }).catch(() => { /* auto-submit already fired — button gone */ });

    // Wait for the dialog to close and the factor to appear in the list.
    await adminPage.getByTestId("mfa-management-list").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    expect(await adminPage.getByTestId("mfa-management-item").count()).toBeGreaterThanOrEqual(1);
  });

  test("Step 3: verify /api/v1/auth/me reports has_mfa=true", async () => {
    const resp = await adminPage.request.get("/api/v1/auth/me");
    expect(resp.ok()).toBeTruthy();
    const body = await resp.text().then((t) => extJsonParse<Record<string, unknown>>(t));
    expect(body.has_mfa).toBe(true);
  });

  test("Step 4: log out", async () => {
    // Logout via the API
    await adminPage.request.post("/api/v1/auth/logout");
    // Navigate to login page to confirm we're logged out
    await adminPage.goto("/login", { waitUntil: "domcontentloaded" });
    await adminPage.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  });

  test("Step 5: login triggers MFA challenge", async ({ browser }) => {
    // Use a fresh context to ensure no stale session
    const loginContext = await browser.newContext();
    const loginPage = await loginContext.newPage();

    await loginPage.goto("/login", { waitUntil: "networkidle" });
    await loginPage.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    await loginPage.getByTestId("login-username-input").fill(E2E_MFA_USERNAME);
    await loginPage.getByTestId("login-password-input").fill(E2E_MFA_PASSWORD);
    await loginPage.getByTestId("login-submit-button").click();

    // The MFA challenge should appear (instead of redirecting to the app).
    const mfaCodeInput = loginPage.getByTestId("mfa-code-input");
    await mfaCodeInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    // Generate a TOTP code and enter it.
    const code = generateTotp(totpSecret);
    await mfaCodeInput.pressSequentially(code);
    // The OtpInput auto-submits on the 6th digit — the verify click is only a
    // fallback when auto-submit doesn't fire (button stays disabled while the
    // request runs and detaches when the page navigates away).
    try {
      await loginPage.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
    } catch {
      await loginPage.getByTestId("mfa-verify-button").click();
    }

    // Assert: redirect away from /login (success → app home).
    await loginPage.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });

    // Assert: session is established.
    const meResponse = await loginPage.request.get("/api/v1/auth/me");
    expect(meResponse.ok()).toBeTruthy();

    await loginContext.close();
  });

  test("Step 6: login with wrong TOTP code fails", async ({ browser }) => {
    const loginContext = await browser.newContext();
    const loginPage = await loginContext.newPage();

    await loginPage.goto("/login", { waitUntil: "networkidle" });
    await loginPage.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    await loginPage.getByTestId("login-username-input").fill(E2E_MFA_USERNAME);
    await loginPage.getByTestId("login-password-input").fill(E2E_MFA_PASSWORD);
    await loginPage.getByTestId("login-submit-button").click();

    // Wait for MFA challenge.
    const mfaCodeInput = loginPage.getByTestId("mfa-code-input");
    await mfaCodeInput.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    // Enter a wrong code (all zeros — unlikely to match).
    // The OtpInput auto-submits on the 6th digit — no verify click needed.
    await mfaCodeInput.pressSequentially("000000");

    // The login page should NOT redirect — the user stays on /login. A wrong
    // code either surfaces a destructive alert inside the MFA challenge or, if
    // the challenge token was consumed, opens the global session-expired dialog.
    await Promise.race([
      loginPage.locator('[data-slot="alert"][class*="destructive"]').waitFor({ state: "visible", timeout: WAIT_BUDGET_MS }),
      loginPage.getByRole("dialog").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS }),
    ]);
    expect(loginPage.url()).toContain("/login");

    await loginContext.close();
  });
});
