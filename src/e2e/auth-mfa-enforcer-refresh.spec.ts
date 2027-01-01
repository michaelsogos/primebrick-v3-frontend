/**
 * E2E — MFA enrollment through the auth-method enforcer must invalidate
 * the management surfaces live, and re-enrollment refusal must speak the
 * user's language.
 *
 * End-user scenarios encoded:
 *
 *   1. ENFORCER REFRESH — a user with no factors logs in; the enforcer
 *      dialog appears while the credentials page is already mounted beneath
 *      it (fast navigation beats the async enforcer decision — measured in
 *      the W3.5-A browser proof). The user completes the custody ceremony
 *      inside the enforcer. The factor list beneath MUST reflect the new
 *      factor WITHOUT a manual page reload — enrollment is a state change
 *      and every mounted management surface must learn about it.
 *
 *   2. LOCALIZED REFUSAL — with a factor already enrolled, a second
 *      enrollment attempt is refused by the server (v1: one TOTP factor
 *      per user, mfa.service.ts). The error shown MUST be the localized
 *      copy mapped from the stable internal_code MFA_ALREADY_ENROLLED —
 *      never the raw English server detail leaking into an Italian UI.
 *
 * Preconditions: same as auth-mfa.spec.ts (ephemeral e2e_mfa_user actor,
 * MFA enabled). The actor's factors are deleted in beforeAll and the
 * enforcer dismissal is cleared, so the enforcer is guaranteed eligible.
 *
 * Locators use data-testid exclusively (brittle-on-purpose convention).
 */
import { test, expect, type Page } from "@playwright/test";
import { generateTotp } from "./helpers/totp";
import { E2E_MFA_ENFORCER_USERNAME as E2E_MFA_USERNAME, E2E_MFA_ENFORCER_PASSWORD as E2E_MFA_PASSWORD } from "./helpers/admin-login";
import { deleteMfaFactorsByUsername, setAuthMethodEnforcerDismissed } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

test.describe.serial("MFA enforcer — live invalidation + localized refusal", () => {
  let page: Page;
  let totpSecret = "";

  test.beforeAll(async ({ browser }) => {
    await deleteMfaFactorsByUsername(E2E_MFA_USERNAME);
    await setAuthMethodEnforcerDismissed(E2E_MFA_USERNAME, false);

    const context = await browser.newContext();
    page = await context.newPage();
    // TEMP-DEBUG wire capture — removed before commit
    page.on("response", async (res) => {
      if (res.url().includes("/api/v1/auth/mfa")) {
        let body = "";
        try { body = (await res.text()).slice(0, 250); } catch { /* empty */ }
        console.log(`[WIRE] ${res.status()} ${res.request().method()} ${new URL(res.url()).pathname} :: ${body}`);
      }
    });

    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.getByTestId("login-username-input").fill(E2E_MFA_USERNAME);
    await page.getByTestId("login-password-input").fill(E2E_MFA_PASSWORD);
    await page.getByTestId("login-submit-button").click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS });
  });

  test.afterAll(async () => {
    try {
      await deleteMfaFactorsByUsername(E2E_MFA_USERNAME);
    } catch {
      // cleanup best-effort — a failing cleanup must never mask the suite verdict
    }
    await page?.close();
  });

  test("Step 1: enforcer appears over the already-mounted credentials page", async () => {
    // Navigate fast — the enforcer decision is async (layout onMount →
    // /auth/me), so the management component can mount underneath it.
    await page.goto("/system/settings/credentials", { waitUntil: "domcontentloaded" });

    // Setup precondition, asserted explicitly: the empty-state management
    // section is mounted BEFORE the ceremony completes. If this never
    // appears the scenario itself is broken — a loud failure, never a
    // vacuous pass.
    await page.getByTestId("mfa-management-empty").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    // The enforcer must be up: the actor has neither passkey nor MFA and
    // the dismissal was cleared. The method selector offers the MFA choice —
    // the user picks it, exactly as they would with a finger.
    const mfaChoice = page.getByTestId("auth-method-enforcer-choice-mfa");
    await mfaChoice.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await mfaChoice.click();
    await page.getByTestId("mfa-enroller-password-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
  });

  test("Step 2: complete the custody ceremony inside the enforcer", async () => {
    // Password proof opens the ceremony.
    await page.getByTestId("mfa-enroller-password-input").fill(E2E_MFA_PASSWORD);
    await page.getByTestId("auth-method-enforcer-enroll-mfa-button").click();

    // QR step: manual secret + recovery codes.
    const secretEl = page.getByTestId("mfa-enroller-secret");
    await secretEl.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    totpSecret = (await secretEl.textContent()) ?? "";
    expect(totpSecret).toMatch(/^[A-Z2-7]+$/);

    // Each code is its own <code> block — reading the container's textContent
    // concatenates all twelve with no separator (measured: the echo then fails
    // server-side schema validation with VALIDATION_ERROR on recovery_echo).
    const firstRecoveryCode = ((await page.getByTestId("mfa-recovery-codes").locator("code").first().textContent()) ?? "").trim();
    expect(firstRecoveryCode.length).toBeGreaterThanOrEqual(6);

    await page.getByTestId("mfa-ceremony-continue-button").click();

    // Verify step: unified form — app code + custody echo together.
    await page.getByTestId("mfa-enroller-code-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.getByTestId("mfa-enroller-echo-input").fill(firstRecoveryCode);
    // bits-ui PinInput processes real keystrokes, not value injection —
    // .fill() sets the property without the widget ever seeing the digits
    // (measured in the W3.5-A browser proof: same failure, same cure).
    await page.getByTestId("mfa-enroller-code-input").pressSequentially(generateTotp(totpSecret));

    // Completion path: either auto-submit (6th digit with echo present) or
    // the finish button — wait for the dialog to close either way.
    await page.getByTestId("mfa-enroller-finish-button").click({ timeout: WAIT_BUDGET_MS }).catch(() => {
      // auto-submit already fired — the button is gone, which is fine
    });
    await page.getByTestId("mfa-enroller-code-input").waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS });
  });

  test("Step 3: the management list beneath reflects the factor WITHOUT reload", async () => {
    // THE assertion of this suite: no page.reload(), no navigation — the
    // already-mounted management surface must have learned about the
    // enrollment by itself.
    await page.getByTestId("mfa-management-list").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    expect(await page.getByTestId("mfa-management-item").count()).toBeGreaterThanOrEqual(1);
  });

  test("Step 4: a second enrollment is refused in the user's language", async () => {
    // The management enroll dialog — password proof then begin.
    const enrollButton = page.getByTestId("mfa-enroll-button");
    await enrollButton.scrollIntoViewIfNeeded();
    await enrollButton.click();

    await page.getByTestId("mfa-enroll-password-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.getByTestId("mfa-enroll-password-input").fill(E2E_MFA_PASSWORD);
    await page.getByTestId("mfa-enroll-begin-button").click();

    // The refusal must be the localized copy, never the raw server detail.
    // The copy is seeded in the translations engine for all 7 languages —
    // the assertion pins both the internal_code mapping and the engine truth.
    const errorEl = page.getByTestId("mfa-enroll-error");
    await errorEl.waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    const errorText = (await errorEl.textContent()) ?? "";
    expect(errorText).not.toContain("Delete the existing MFA factor");
    expect(errorText.length).toBeGreaterThan(10);
    // The copy must be the seeded user-language one — the e2e browser
    // context is en-US, so the assertion pins the exact en-US seed. If the
    // raw wire detail leaks through instead, the internal_code mapping is
    // broken (measured green: the mapping renders the seeded copy verbatim).
    expect(errorText).toBe(
      "You already have a verification method set up. To use a different one, remove the current one first.",
    );
  });
});
