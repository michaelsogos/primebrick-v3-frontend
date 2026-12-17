import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { installVirtualAuthenticator } from "./helpers/webauthn";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

/**
 * Agentic assistant — the WIRE end-user contract (Part AE L1.b).
 *
 * L1.a proved the chrome exists. This spec codifies what the chrome must DO:
 * the composer is connected to the real wire — messages travel to the server,
 * the conversation persists and continues, and the failure of the model
 * runtime surfaces honestly instead of vanishing into silence.
 *
 * Environment truth: the dev stack has NO inference runtime running. The spec
 * therefore controls the brain state itself through a config fixture (the
 * fake-brevo precedent): `llm_base_url` in ai.config_entries is snapshotted,
 * repointed, and restored — with fixture-identity guards. Two brain states:
 *   - DEAD brain (guaranteed-closed port): the honest-error contract;
 *   - STUB brain (this spec's own OpenAI-compatible SSE server): the full
 *     streaming path proved end-to-end without the real runtime.
 *
 * End-user contract:
 *   G1 — submit appends the user's bubble immediately;
 *   G2 — brain down: an honest error surface appears in the transcript with
 *        a retry affordance — never silence, never an infinite spinner;
 *   G3 — the user's message is persisted server-side (durability does not
 *        depend on the brain answering);
 *   G4 — two messages in one page session continue ONE conversation — the
 *        X-Conversation-UUID plumbing works end-to-end (previously broken
 *        by the proxy header allowlist — the wire defect this slice repairs);
 *   G5 — stub brain: the assistant bubble streams the canned answer and the
 *        assistant row is persisted server-side.
 */

const ASSISTANT_URL = "/system/ai/assistant";
const COMPOSER = '[data-testid="agentic-chat-composer"]';
const MESSAGE = '[data-testid="agentic-chat-message"]';
const ERROR_SURFACE = '[data-testid="agentic-chat-error"]';
const RETRY = '[data-testid="agentic-chat-retry"]';

const CONFIG_LIST = "/svc/ai/api/v1/entities/config_entry/list";
const DEAD_URL = "http://127.0.0.1:9/v1"; // port 9 (discard) — guaranteed closed in dev
const STUB_ANSWER = "Risposta dello stub cerebellum e2e";

interface ConfigRow {
  uuid: string;
  key: string;
  value: string | null;
  version: number;
}

type Page = import("@playwright/test").Page;

/** Snapshot + repoint `llm_base_url` through the real governed write path. */
async function repointBrain(page: Page, target: string) {
  const listRes = await page.request.get(CONFIG_LIST);
  expect(listRes.ok(), "config_entry list must be readable").toBeTruthy();
  const data = await listRes.text().then((t) => extJsonParse<{ config_entries: ConfigRow[] }>(t));
  const row = data.config_entries.find((r) => r.key === "llm_base_url");
  expect(row, "llm_base_url config row must exist").toBeTruthy();
  const snapshot = { uuid: row!.uuid, value: row!.value };
  const put = await page.request.put(
    `/svc/ai/api/v1/entities/config_entry/${encodeURIComponent(row!.uuid)}`,
    {
      data: extJsonStringify({ entity: { value: target, version: row!.version } }),
      headers: { "Content-Type": "application/json" },
    },
  );
  expect(put.ok(), "config repoint must succeed through the governed write path").toBeTruthy();
  return snapshot;
}

/** Restore the snapshotted value — only if the row still carries the fixture value. */
async function restoreBrain(
  page: Page,
  snapshot: { uuid: string; value: string | null },
  fixtureValue: string,
) {
  const listRes = await page.request.get(CONFIG_LIST);
  const data = await listRes.text().then((t) => extJsonParse<{ config_entries: ConfigRow[] }>(t));
  const row = data.config_entries.find((r) => r.uuid === snapshot.uuid);
  if (!row || row.value !== fixtureValue) {
    throw new Error("llm_base_url changed by another actor mid-run — refusing to overwrite it");
  }
  await page.request.put(
    `/svc/ai/api/v1/entities/config_entry/${encodeURIComponent(snapshot.uuid)}`,
    {
      data: extJsonStringify({ entity: { value: snapshot.value, version: row.version } }),
      headers: { "Content-Type": "application/json" },
    },
  );
}

async function listConversations(page: Page) {
  const res = await page.request.get("/api/v1/ai/conversations");
  expect(res.ok()).toBeTruthy();
  const data = await res.text().then((t) => extJsonParse<{ conversations: { uuid: string; title: string }[] }>(t));
  return data.conversations;
}

async function getConversationMessages(page: Page, uuid: string) {
  const res = await page.request.get(`/api/v1/ai/conversations/${uuid}`);
  expect(res.ok()).toBeTruthy();
  const data = await res.text().then((t) =>
    extJsonParse<{ messages: { role: string; content: { text?: string } }[] }>(t),
  );
  return data.messages;
}

async function sendMessage(page: Page, text: string) {
  const textarea = page.locator(`${COMPOSER} textarea`);
  const submit = page.locator(`${COMPOSER} button[type="submit"], ${COMPOSER} form button`).last();
  await textarea.fill(text);
  // Hydration gate: the submit-enabled transition is driven by the composer's
  // own reactive binding — it is the proof the remote chunk's JS is live.
  // Pressing Enter before it races hydration and the keystroke is lost.
  await expect(submit, "composer must hydrate before the user gesture").toBeEnabled({ timeout: WAIT_BUDGET_MS });
  await textarea.press("Enter");
}

/** Minimal OpenAI-compatible SSE stub — the canned brain for the streaming proof. */
async function startStubBrain(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url?.endsWith("/chat/completions")) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const words = STUB_ANSWER.split(" ");
      let i = 0;
      const push = () => {
        if (i < words.length) {
          const delta: Record<string, unknown> = { content: (i === 0 ? "" : " ") + words[i] };
          if (i === 0) delta.role = "assistant";
          const chunk = {
            id: "chatcmpl-stub",
            object: "chat.completion.chunk",
            created: 1,
            model: "stub",
            choices: [{ index: 0, delta, finish_reason: null }],
          };
          res.write(`data: ${extJsonStringify(chunk)}\n\n`);
          i++;
          setTimeout(push, 5);
        } else {
          const end = {
            id: "chatcmpl-stub",
            object: "chat.completion.chunk",
            created: 1,
            model: "stub",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 3, completion_tokens: words.length, total_tokens: 3 + words.length },
          };
          res.write(`data: ${extJsonStringify(end)}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        }
      };
      push();
      return;
    }
    // Model listing and anything else the SDK may probe — empty but valid.
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(extJsonStringify({ object: "list", data: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { server, port };
}

test.describe("agentic assistant — wire contract (L1.b)", () => {
  test.describe.configure({ mode: "serial" });

  // Dev posture truth (2026-12-17): passkey_required=true — the auth-method
  // enforcer is mandatory (no dismiss) and covers every page until a passkey
  // exists. The virtual authenticator makes the enrollment ceremony real in
  // the test environment: the dialog completes it and closes itself, exactly
  // as for a user with a hardware key. Never bypassed — completed.
  test.beforeEach(async ({ context }) => {
    await installVirtualAuthenticator(context);
  });

  /** After login the enforcer may be mid-ceremony — wait for it to close. */
  async function settleEnforcer(page: Page) {
    const dialog = page.getByRole("dialog");
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.waitFor({ state: "hidden", timeout: WAIT_BUDGET_MS * 3 }).catch(() => {});
    }
  }

  test("G1-G4 — brain down: honest error, persistence, conversation continuity", async ({ page }) => {
    await loginAsTestAdmin(page);
    await settleEnforcer(page);
    const snapshot = await repointBrain(page, DEAD_URL);
    try {
      await page.goto(ASSISTANT_URL);
      await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS });

      // Unique-per-run text: repeated runs accumulate same-titled rows for
      // the shared actor — the assertions filter on THIS run's marker.
      const marker = `run${Date.now()}`;
      const first = `primo messaggio wire e2e ${marker}`;

      // Count of conversations carrying THIS run's marker — must be exactly
      // one after both sends (G4 continuity).
      const countMine = async () => {
        const convs = await listConversations(page);
        return convs.filter((c) => c.title.includes(marker)).length;
      };
      await sendMessage(page, first);
      await expect(page.locator(MESSAGE).first(), "the user bubble must render immediately").toBeVisible({
        timeout: WAIT_BUDGET_MS,
      });
      await expect(page.locator(MESSAGE).first()).toContainText(first);

      // G2 — brain down: an honest error surface appears with a retry
      // affordance. Never silence, never an infinite spinner.
      await expect(
        page.locator(ERROR_SURFACE),
        "brain down must surface an honest error in the transcript — never silence",
      ).toBeVisible({ timeout: WAIT_BUDGET_MS });
      await expect(page.locator(RETRY), "the error surface must carry a retry affordance").toBeVisible();

      // G3 — the user's message is persisted server-side even though the
      // brain never answered.
      await expect
        .poll(
          async () => {
            const convs = await listConversations(page);
            for (const c of convs) {
              const msgs = await getConversationMessages(page, c.uuid);
              if (msgs.some((m) => m.role === "user" && m.content?.text === first)) return true;
            }
            return false;
          },
          { timeout: WAIT_BUDGET_MS, message: "the user message must be persisted server-side" },
        )
        .toBe(true);

      // G4 — a second message in the same page session continues the SAME
      // conversation (X-Conversation-UUID end-to-end): exactly ONE
      // conversation carries this run's marker after both sends.
      // The marker rides BOTH messages: without continuity the second send
      // orphans into a new conversation titled after it — countMine = 2.
      const second = `secondo messaggio ${marker}`;
      await sendMessage(page, second);
      await expect(page.locator(ERROR_SURFACE).first()).toBeVisible({ timeout: WAIT_BUDGET_MS });
      await expect
        .poll(countMine, {
          timeout: WAIT_BUDGET_MS,
          message: "two sends in one session must continue ONE conversation — never orphan one per message",
        })
        .toBe(1);
    } finally {
      await restoreBrain(page, snapshot, DEAD_URL);
    }
  });

  test("G5 — stub brain: the assistant answer streams into the transcript and persists", async ({ page }) => {
    await loginAsTestAdmin(page);
    await settleEnforcer(page);
    const { server, port } = await startStubBrain();
    const stubUrl = `http://127.0.0.1:${port}/v1`;
    const snapshot = await repointBrain(page, stubUrl);
    try {
      await page.goto(ASSISTANT_URL);
      await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS });

      const userText = "domanda per lo stub brain";
      await sendMessage(page, userText);

      // The assistant bubble streams the canned answer into the transcript —
      // the full wire path (SSE consume → normalization → chrome) proved
      // end-to-end without the real inference runtime.
      const bubbles = page.locator(MESSAGE);
      await expect(
        bubbles.nth(1),
        "the assistant answer must stream into the transcript as a second bubble",
      ).toContainText(STUB_ANSWER, { timeout: WAIT_BUDGET_MS });

      // And the assistant row is persisted server-side — reload-proof truth.
      await expect
        .poll(
          async () => {
            const convs = await listConversations(page);
            for (const c of convs) {
              const msgs = await getConversationMessages(page, c.uuid);
              if (msgs.some((m) => m.role === "assistant" && (m.content?.text ?? "").includes("stub cerebellum"))) {
                return true;
              }
            }
            return false;
          },
          { timeout: WAIT_BUDGET_MS, message: "the assistant answer must be persisted server-side" },
        )
        .toBe(true);
    } finally {
      await restoreBrain(page, snapshot, stubUrl);
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
