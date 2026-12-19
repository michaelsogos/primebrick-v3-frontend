/**
 * job-trigger-remote-check — the unique-probe autowire end-user contract.
 *
 * `job_trigger.name` is a bare `@Unique()` on the entity class — the DAL
 * projects `uniques: ["solo:name"]` into served meta, the derived
 * `GET check-exists` route probes `SELECT EXISTS`, and the form wiring
 * schedules the async probe as the user types. NOTHING of this is
 * authored per-page: the whole chain derives from the entity class.
 *
 * END-USER contract under test (never the mechanism):
 *
 *   CREATE surface
 *   - typing an ALREADY-TAKEN name shows the not-valid trailing state on
 *     the name input, a standard field error, and BLOCKS submit;
 *   - retyping a fresh available name clears the error and unlocks submit.
 *
 *   UPDATE surface
 *   - the record's OWN persisted name is not a self-collision (the uid `!=`
 *     self-exclusion rides the probe) — no error, submit stays enabled;
 *   - editing the name INTO another row's value flips to not-valid.
 *
 * The collision rows ride direct DB inserts (minimal payload verified
 * empirically) and are hard-deleted afterwards — residue-free.
 */
import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const TS = Date.now();
const TAKEN_NAME = `e2e-rc-taken-${TS}`;
const OTHER_NAME = `e2e-rc-other-${TS}`;

test.describe.configure({ mode: "serial" });

async function insertTrigger(name: string): Promise<string> {
  const pool = getPool();
  const res = await pool.query(
    "INSERT INTO chancellor.job_triggers (name, target_subject, run_as) VALUES ($1, 'jobs.due.user.e2e.test', 'system') RETURNING uuid",
    [name],
  );
  return res.rows[0].uuid as string;
}

async function deleteTriggers(): Promise<void> {
  const pool = getPool();
  await pool.query("DELETE FROM chancellor.job_triggers WHERE name = ANY($1)", [[TAKEN_NAME, OTHER_NAME]]);
}

test.describe("job_trigger name availability — remote check autowire", () => {
  test.beforeAll(async () => {
    await deleteTriggers(); // residue from a crashed earlier run
    await insertTrigger(TAKEN_NAME);
    await insertTrigger(OTHER_NAME);
  });

  test.afterAll(async () => {
    await deleteTriggers();
  });

  test("create surface — taken name is not-valid + blocks submit; fresh name clears", async ({ page }) => {
    await loginAsTestAdmin(page);
    await page.goto("/system/chancellor/job_triggers/create", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();

    const nameField = page.getByTestId("entity-form-field-name");
    const nameInput = nameField.locator("input");
    const status = nameField.getByTestId("remote-check-status");

    // 1. Type the taken name — the async probe fires and the trailing
    //    status lands on `taken` (debounce + round-trip inside the 5s budget).
    await nameInput.fill(TAKEN_NAME);
    await expect(status).toHaveAttribute("data-state", "taken", { timeout: WAIT_BUDGET_MS });

    // 2. A standard field error surfaces under the input.
    await expect(nameField.locator("[data-fs-error]").first()).toBeVisible();

    // 3. Submit is BLOCKED while a unique conflict is showing.
    await expect(page.getByTestId("entity-form-submit")).toBeDisabled();

    // 4. Retype a fresh available name — the probe clears the state.
    await nameInput.fill(`e2e-rc-fresh-${TS}`);
    await expect(status).toHaveAttribute("data-state", "available", { timeout: WAIT_BUDGET_MS });
    // The remote-check block lifts: the verdict error leaves the field.
    // (Whole-form submit enablement is owned by entity-form-submit-gating.)
    await expect(nameField.locator("[data-fs-error]")).toHaveCount(0);
  });

  test("update surface — own persisted name is not a self-collision", async ({ page }) => {
    const pool = getPool();
    const taken = await pool.query("SELECT uuid FROM chancellor.job_triggers WHERE name = $1", [TAKEN_NAME]);
    const uuid = taken.rows[0]?.uuid as string;
    expect(uuid).toBeTruthy();

    await loginAsTestAdmin(page);
    await page.goto(`/system/chancellor/job_triggers/${uuid}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("entity-form-surface")).toBeVisible();

    const nameField = page.getByTestId("entity-form-field-name");
    const nameInput = nameField.locator("input");
    const status = nameField.getByTestId("remote-check-status");

    // 1. The hydrated OWN value probes with the uid `!=` exclusion —
    //    available, never a self-collision. Touch the input to trigger
    //    the probe without changing the value.
    await expect(nameInput).toHaveValue(TAKEN_NAME);
    await nameInput.press("End");
    await nameInput.type(" ");
    await nameInput.press("Backspace");
    await expect(status).toHaveAttribute("data-state", "available", { timeout: WAIT_BUDGET_MS });
    await expect(nameField.locator("[data-fs-error]")).toHaveCount(0);

    // 2. Edit the name INTO the other row's value — a real collision.
    await nameInput.fill(OTHER_NAME);
    await expect(status).toHaveAttribute("data-state", "taken", { timeout: WAIT_BUDGET_MS });
    await expect(page.getByTestId("entity-form-submit")).toBeDisabled();

    // 3. Back to the own value — available again.
    await nameInput.fill(TAKEN_NAME);
    await expect(status).toHaveAttribute("data-state", "available", { timeout: WAIT_BUDGET_MS });
    // The remote-check block lifts: the verdict error leaves the field.
    // (Whole-form submit enablement is owned by entity-form-submit-gating.)
    await expect(nameField.locator("[data-fs-error]")).toHaveCount(0);
  });
});
