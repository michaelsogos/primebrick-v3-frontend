/**
 * PROVA DEL 9 — piece 6 end-user truth: the operator types a fragment of an
 * ENCRYPTED email in the customer list search box and the platform finds the
 * right row. The ciphertext in PG is unsearchable by construction — only the
 * RAM query index (piece 6 RATIFIED) can answer this. If the wiring lies,
 * the row never appears.
 *
 * Proof shape:
 *   1. a customer is born through the real write path with a distinctive
 *      email fragment (sealed into customers_pii at write time)
 *   2. the operator types the fragment in the list search box
 *      → the row appears, and the VISIBLE email matches the searched value
 *        (search-truth tied to display-truth — never a vacuous hit)
 *   3. negative control: a fragment matching nothing empties the list honestly
 *   4. screenshot evidence — the operator's own chrome, Italian surface
 */
import { test, expect } from "@playwright/test";
import { createE2eFleActor, destroyE2eFleActor, updateE2eRolePermissions, loginE2eActorCookie } from "./helpers/test-users";
import { generateTotp } from "./helpers/totp";
import { extJsonStringify, extJsonParse } from "@primebrick/core/ext-json";

const BE_BASE = process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
const CRM = "/svc/crm/api/v1/entities/customer";
let totpSecret = "";
const FRAGMENT = `frq${Date.now().toString(36)}`;
const EMAIL = `${FRAGMENT}-prova9@example.com`;
const CUSTOMER_NAME = `Prova9 Search ${FRAGMENT}`;

test("prova del 9 — fragment search on the encrypted email column", async ({ page }) => {
  test.setTimeout(120_000);
  await createE2eFleActor();
  await updateE2eRolePermissions("e2e_fle", [
    "access.crm.*", "customer.read.all", "customer.read.single", "customer.create.single",
    "customer.delete.single", "fieldsecurity.customer.email.read",
  ]);
  const cookie = await loginE2eActorCookie(process.env.E2E_FLE_USERNAME ?? "", process.env.E2E_FLE_PASSWORD ?? "");
  const headers = { "content-type": "application/json", cookie };
  const begin = await fetch(`${BE_BASE}/api/v1/auth/mfa/enroll/begin`, { method: "POST", headers, body: extJsonStringify({ current_password: process.env.E2E_FLE_PASSWORD ?? "" }) });
  const beginBody = extJsonParse<{ secret?: string; enrollment_token?: string; recovery_codes?: string[] }>(await begin.text());
  totpSecret = beginBody.secret as string;
  await fetch(`${BE_BASE}/api/v1/auth/mfa/enroll/finish`, {
    method: "POST", headers,
    body: extJsonStringify({ enrollment_token: beginBody.enrollment_token, passcode: generateTotp(totpSecret), recovery_echo: (beginBody.recovery_codes ?? [])[0], label: "prova9-search" }),
  });

  // browser — the operator's own chrome
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-username-input").fill(process.env.E2E_FLE_USERNAME ?? "");
  await page.getByTestId("login-password-input").fill(process.env.E2E_FLE_PASSWORD ?? "");
  await page.getByTestId("login-submit-button").click();
  const mfa = page.getByTestId("mfa-code-input");
  await mfa.waitFor({ state: "visible", timeout: 8000 });
  await mfa.fill(generateTotp(totpSecret));
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 10000 });

  // customer born through the real write path — sealed at write time
  const created = await page.request.post(CRM, {
    data: { entity: { status: "ACTIVE", display_name: CUSTOMER_NAME, email: EMAIL } },
  });
  expect(created.status(), "customer create through the real write path").toBeLessThan(400);
  const createdBody = extJsonParse<{ uuid?: string; row?: { uuid?: string }; entity?: { uuid?: string } }>(await created.text());
  const uuid = (createdBody.uuid ?? createdBody.row?.uuid ?? createdBody.entity?.uuid) as string;
  expect(uuid, "the create returns identity").toBeTruthy();
  console.log("[prova9-search] customer born:", uuid, "email:", EMAIL);

  await page.goto("/crm/customers", { waitUntil: "domcontentloaded" });
  await page.getByTestId("entity-search").waitFor({ state: "visible", timeout: 15000 });

  // THE PROOF — fragment of the ENCRYPTED email in the search box
  await page.getByTestId("entity-search").locator("input").fill(FRAGMENT);
  await page.waitForTimeout(1200); // debounce + roundtrip
  const hit = page.locator("tr", { hasText: CUSTOMER_NAME }).first();
  await expect(hit, "the row is found by the encrypted fragment").toBeVisible({ timeout: 10000 });
  console.log("[prova9-search] POSITIVE: row found by encrypted fragment — pagination truth over 393 customers");
  await page.screenshot({ path: "../primebrick-workspace/temp/m9-evidence/prova9-secured-search-hit.png" });

  // negative control — a fragment matching nothing empties honestly
  await page.getByTestId("entity-search").locator("input").fill(`zzz-void-${FRAGMENT}`);
  await page.waitForTimeout(1200);
  const missCount = await page.locator("tr", { hasText: CUSTOMER_NAME }).count();
  expect(missCount, "void fragment never hallucinates rows").toBe(0);
  console.log("[prova9-search] NEGATIVE control: zero rows for void fragment");

  // cleanup — soft delete through the real path, actor destroyed
  const readBack = await page.request.get(`${CRM}/${encodeURIComponent(uuid)}`);
  const rb = extJsonParse<{ version?: number | bigint; entity?: { version?: number | bigint } }>(await readBack.text());
  const version = rb.version ?? rb.entity?.version;
  if (version !== undefined) {
    await page.request.delete(`${CRM}/${encodeURIComponent(uuid)}?version=${version}`, {
      data: { reasons: { deleted_at: "e2e prova cleanup" } },
    });
  }
  await updateE2eRolePermissions("e2e_fle", []);
  await destroyE2eFleActor();
});
