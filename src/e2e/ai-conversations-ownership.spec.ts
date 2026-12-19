/**
 * ai-conversations-ownership — the end-user contract of Batch D1
 * (ai-module-vertical-stream.md): conversations and messages become canonical
 * entity surfaces, and row-level ownership is enforced by the PLATFORM —
 * declaratively, never by hand-written service code.
 *
 * The contract under test, as the end user lives it:
 *
 *   ISOLATION — a plain authenticated user only ever sees THEIR OWN
 *     conversations: never in the list, never by direct uuid, never by
 *     crafted filters, never the messages of another user's conversation —
 *     even when the attacker knows the victim's uuid. Foreign rows answer
 *     404 (never 403: the existence of someone else's conversation is not
 *     the platform's to leak).
 *
 *   ESCALATION — a support actor holding `ai.ai_conversation.read.all` +
 *     `.read.single` sees every conversation, without any admin flag. The
 *     grant is the ONLY difference: same user, same session, new truth.
 *     Revoked, isolation snaps back.
 *
 *   CANONICAL SHAPE — the composite read is two standard calls (industry
 *     consensus: collections live behind their own URL, never embedded):
 *       GET /entities/ai_conversation/:uuid
 *       GET /entities/ai_message/list?filters[0][field]=conversation_uuid...
 *
 *   LEGACY DEATH — the hand-written `/api/v1/ai/conversations*` RPC family
 *     is gone: 404 through the BE.
 *
 *   BROWSER PROOF — the assistant panel the user actually opens shows
 *     exactly their own conversations and opens one with its messages:
 *     the FE migration rides the canonical surface invisibly.
 *
 * Actors: two ephemeral plain users (A/B) minted in beforeAll with EMPTY
 * role permissions on purpose — protection must come from ownership alone,
 * never from grants. Data is seeded straight into the partitioned tables
 * (fixture setup, never the contract under test); the READ surface is the
 * subject.
 */
import { test, expect } from "@playwright/test";
import {
  createE2eOwnershipActorA,
  createE2eOwnershipActorB,
  destroyE2eOwnershipActorA,
  destroyE2eOwnershipActorB,
  updateE2eRolePermissions,
  loginE2eActorCookie,
  OWNERSHIP_A_ROLE_NAME,
} from "./helpers/test-users";
import { getPool } from "./helpers/db";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";

const BE_BASE = process.env.PLAYWRIGHT_BE_URL ?? "http://localhost:3001";
const ENTITIES = `${BE_BASE}/svc/nimue/api/v1/entities`;

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let cookieA = "";
let cookieB = "";
let uuidA = "";
let uuidB = "";
/** Seeded fixture identity — deterministic titles, random uuids. */
const seed = {
  convA1: crypto.randomUUID(),
  convA2: crypto.randomUUID(),
  convB1: crypto.randomUUID(),
  msgA1a: crypto.randomUUID(),
  msgA1b: crypto.randomUUID(),
  msgA2a: crypto.randomUUID(),
  msgB1a: crypto.randomUUID(),
};

function headers(cookie: string): Record<string, string> {
  return { "content-type": "application/json", cookie };
}

async function apiGet(cookie: string, path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${ENTITIES}${path}`, { headers: headers(cookie) });
  const text = await res.text();
  let body: unknown = null;
  try { body = extJsonParse(text); } catch { body = text; }
  return { status: res.status, body };
}

test.describe("ai conversations ownership — canonical entity surface (Batch D1)", () => {
  test.beforeAll(async () => {
    await createE2eOwnershipActorA();
    await createE2eOwnershipActorB();
    cookieA = await loginE2eActorCookie(process.env.E2E_OWN_A_USERNAME ?? "", process.env.E2E_OWN_A_PASSWORD ?? "");
    cookieB = await loginE2eActorCookie(process.env.E2E_OWN_B_USERNAME ?? "", process.env.E2E_OWN_B_PASSWORD ?? "");

    const pool = getPool();
    const actors = await pool.query(
      `SELECT idp_username, uuid::text AS uuid FROM public.user_profiles WHERE idp_username = ANY($1)`,
      [[process.env.E2E_OWN_A_USERNAME ?? "e2e_own_user_a", process.env.E2E_OWN_B_USERNAME ?? "e2e_own_user_b"]],
    );
    uuidA = actors.rows.find((r) => r.idp_username.includes("_a"))?.uuid ?? "";
    uuidB = actors.rows.find((r) => r.idp_username.includes("_b"))?.uuid ?? "";
    expect(uuidA, "actor A user_profiles uuid resolves").toBeTruthy();
    expect(uuidB, "actor B user_profiles uuid resolves").toBeTruthy();
    expect(uuidA).not.toBe(uuidB);

    // Fixture seeding — direct inserts into the partitioned tables. The seed
    // is the precondition, never the subject: created_by IS the ownership
    // column and is stamped explicitly per actor.
    const convRows = [
      { uuid: seed.convA1, owner: uuidA, title: "A — prima conversazione" },
      { uuid: seed.convA2, owner: uuidA, title: "A — seconda conversazione" },
      { uuid: seed.convB1, owner: uuidB, title: "B — conversazione privata" },
    ];
    for (const c of convRows) {
      await pool.query(
        `INSERT INTO ai.ai_conversations (uuid, title, created_by, updated_by, created_at, updated_at, last_seen_at, version)
         VALUES ($1, $2, $3, $3, now(), now(), now(), 1)`,
        [c.uuid, c.title, c.owner],
      );
    }
    const msgRows = [
      { uuid: seed.msgA1a, conv: seed.convA1, owner: uuidA, role: "user", text: "domanda di A" },
      { uuid: seed.msgA1b, conv: seed.convA1, owner: uuidA, role: "assistant", text: "risposta per A" },
      { uuid: seed.msgA2a, conv: seed.convA2, owner: uuidA, role: "user", text: "altra domanda di A" },
      { uuid: seed.msgB1a, conv: seed.convB1, owner: uuidB, role: "user", text: "segreto di B" },
    ];
    for (const m of msgRows) {
      await pool.query(
        `INSERT INTO ai.ai_messages (uuid, conversation_uuid, role, content, created_by, updated_by, created_at, updated_at, version)
         VALUES ($1, $2, $3, $4::jsonb, $5, $5, now(), now(), 1)`,
        [m.uuid, m.conv, m.role, extJsonStringify({ text: m.text }), m.owner],
      );
    }
  });

  test.afterAll(async () => {
    const pool = getPool();
    await pool.query(`DELETE FROM ai.ai_messages WHERE conversation_uuid = ANY($1)`, [[seed.convA1, seed.convA2, seed.convB1]]);
    await pool.query(`DELETE FROM ai.ai_conversations WHERE uuid = ANY($1)`, [[seed.convA1, seed.convA2, seed.convB1]]);
    await destroyE2eOwnershipActorA();
    await destroyE2eOwnershipActorB();
  });

  test("canonical list: actor A sees exactly own conversations — never B's", async () => {
    const res = await apiGet(cookieA, "/ai_conversation/list?page_size=100");
    expect(res.status, `canonical entity surface exists (got ${res.status}): ${extJsonStringify(res.body)?.slice(0, 200) ?? ""}`).toBe(200);
    const rows = (res.body as { rows?: Array<{ uuid: string; title: string }> }).rows ?? [];
    const uuids = rows.map((r) => r.uuid);
    expect(uuids, "both of A's seeded conversations are listed").toEqual(expect.arrayContaining([seed.convA1, seed.convA2]));
    expect(uuids, "B's conversation NEVER appears in A's list").not.toContain(seed.convB1);
  });

  test("actor B sees exactly own conversations — mirror isolation", async () => {
    const res = await apiGet(cookieB, "/ai_conversation/list?page_size=100");
    expect(res.status).toBe(200);
    const uuids = ((res.body as { rows?: Array<{ uuid: string }> }).rows ?? []).map((r) => r.uuid);
    expect(uuids).toContain(seed.convB1);
    expect(uuids).not.toContain(seed.convA1);
    expect(uuids).not.toContain(seed.convA2);
  });

  test("foreign get by uuid answers 404 — existence is never leaked", async () => {
    const res = await apiGet(cookieA, `/ai_conversation/${seed.convB1}`);
    expect(res.status, `foreign uuid must be invisible (got ${res.status})`).toBe(404);
  });

  test("own get by uuid answers 200 with the row", async () => {
    const res = await apiGet(cookieA, `/ai_conversation/${seed.convA1}`);
    expect(res.status, `own conversation is readable through the canonical get (got ${res.status})`).toBe(200);
  });

  test("foreign delete is refused AND the victim row survives", async () => {
    const res = await fetch(`${ENTITIES}/ai_conversation/${seed.convB1}?version=1`, {
      method: "DELETE",
      headers: headers(cookieA),
    });
    expect([403, 404], `foreign delete refused honestly (got ${res.status})`).toContain(res.status);
    const pool = getPool();
    const alive = await pool.query(`SELECT count(*)::int AS n FROM ai.ai_conversations WHERE uuid = $1`, [seed.convB1]);
    expect(alive.rows[0].n, "B's conversation survives A's delete attempt untouched").toBe(1);
  });

  test("malicious filter cannot widen scope: created_by=<victim> yields zero rows", async () => {
    const crafted = `/ai_conversation/list?page_size=100&filters[0][field]=created_by&filters[0][op]=%3D&filters[0][value]=${uuidB}`;
    const res = await apiGet(cookieA, crafted);
    expect(res.status).toBe(200);
    const rows = (res.body as { rows?: unknown[] }).rows ?? [];
    expect(rows.length, "the forced ownership filter ANDs with the client filter — crafting can never widen").toBe(0);
  });

  test("messages: own conversation messages readable through canonical list", async () => {
    const path = `/ai_message/list?page_size=100&filters[0][field]=conversation_uuid&filters[0][op]=%3D&filters[0][value]=${seed.convA1}`;
    const res = await apiGet(cookieA, path);
    expect(res.status, `ai_message canonical surface exists (got ${res.status})`).toBe(200);
    const rows = (res.body as { rows?: Array<{ uuid: string }> }).rows ?? [];
    const uuids = rows.map((r) => r.uuid);
    expect(uuids).toEqual(expect.arrayContaining([seed.msgA1a, seed.msgA1b]));
  });

  test("messages: foreign conversation messages are invisible even with the uuid known", async () => {
    const path = `/ai_message/list?page_size=100&filters[0][field]=conversation_uuid&filters[0][op]=%3D&filters[0][value]=${seed.convB1}`;
    const res = await apiGet(cookieA, path);
    expect(res.status).toBe(200);
    const rows = (res.body as { rows?: unknown[] }).rows ?? [];
    expect(rows.length, "B's messages never leak through a crafted but legitimate-looking filter").toBe(0);
  });

  test("escalation: .all grant opens cross-user visibility, revocation closes it", async () => {
    await updateE2eRolePermissions(OWNERSHIP_A_ROLE_NAME, [
      "ai.ai_conversation.read.all",
      "ai.ai_conversation.read.single",
    ]);
    try {
      const res = await apiGet(cookieA, "/ai_conversation/list?page_size=100");
      expect(res.status).toBe(200);
      const uuids = ((res.body as { rows?: Array<{ uuid: string }> }).rows ?? []).map((r) => r.uuid);
      expect(uuids, "the .all grant — and nothing else — opens visibility on B's conversation").toContain(seed.convB1);

      const foreignGet = await apiGet(cookieA, `/ai_conversation/${seed.convB1}`);
      expect(foreignGet.status, "with .read.single the support actor opens any conversation").toBe(200);
    } finally {
      await updateE2eRolePermissions(OWNERSHIP_A_ROLE_NAME, []);
    }
    const after = await apiGet(cookieA, "/ai_conversation/list?page_size=100");
    const afterUuids = ((after.body as { rows?: Array<{ uuid: string }> }).rows ?? []).map((r) => r.uuid);
    expect(afterUuids, "revoked, isolation snaps back — no residue of the escalation window").not.toContain(seed.convB1);
  });

  test("composite read equivalence: two standard calls reconstruct conversation + messages", async () => {
    const conv = await apiGet(cookieA, `/ai_conversation/${seed.convA1}`);
    expect(conv.status).toBe(200);
    const msgs = await apiGet(
      cookieA,
      `/ai_message/list?page_size=100&filters[0][field]=conversation_uuid&filters[0][op]=%3D&filters[0][value]=${seed.convA1}`,
    );
    expect(msgs.status).toBe(200);
    const convRow = conv.body as { uuid?: string; title?: string };
    expect(convRow.uuid, "the conversation half of the composite").toBe(seed.convA1);
    const msgRows = (msgs.body as { rows?: unknown[] }).rows ?? [];
    expect(msgRows.length, "the messages half of the composite — the two-call shape carries everything the legacy composite did").toBe(2);
  });

  test("legacy RPC family is dead: /api/v1/ai/conversations answers 404 through the BE", async () => {
    const res = await fetch(`${BE_BASE}/api/v1/ai/conversations`, { headers: headers(cookieA) });
    expect(res.status, `legacy route removed (got ${res.status})`).toBe(404);
  });

  test("browser end-user: the assistant panel shows exactly own conversations and opens one", async ({ page }) => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });
    await page.getByTestId("login-username-input").fill(process.env.E2E_OWN_A_USERNAME ?? "");
    await page.getByTestId("login-password-input").fill(process.env.E2E_OWN_A_PASSWORD ?? "");
    await page.getByTestId("login-submit-button").click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: WAIT_BUDGET_MS * 4 });

    // Open the assistant sheet from the topbar — the user's real gesture.
    await page.getByTestId("ai-chat-toggle").click();
    const entries = page.getByTestId("ai-chat-conversation");
    await entries.first().waitFor({ state: "visible", timeout: WAIT_BUDGET_MS });

    const titles = await entries.allTextContents();
    const joined = titles.join(" | ");
    expect(joined, "A's own conversations render in the panel").toContain("A — prima conversazione");
    expect(joined, "B's private conversation NEVER renders for A — the browser truth of isolation").not.toContain("B — conversazione privata");

    // Open the conversation — the two-call composite read in action. The
    // click is title-scoped: the list order is the activity watermark, and
    // both seeded conversations share the seeding instant.
    await entries.filter({ hasText: "A — prima conversazione" }).first().click();
    await expect(page.getByText("domanda di A")).toBeVisible({ timeout: WAIT_BUDGET_MS });
    await expect(page.getByText("risposta per A")).toBeVisible({ timeout: WAIT_BUDGET_MS });
  });
});
