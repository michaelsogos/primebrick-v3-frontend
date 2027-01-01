import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { connect as tcpConnect } from "node:net";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { installVirtualAuthenticator } from "./helpers/webauthn";
import { extJsonParse, extJsonStringify } from "@primebrick/core/ext-json";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";
import { simulateMachineWithoutWebGPU } from "./helpers/webgpu-absent";

/**
 * Agentic assistant — the WIRE end-user contract (Part AE L1.b).
 *
 * L1.a proved the chrome exists. This spec codifies what the chrome must DO:
 * the composer is connected to the real wire — messages travel to the server,
 * the conversation persists and continues, and the failure of the model
 * runtime surfaces honestly instead of vanishing into silence.
 *
 * Environment truth and fixture design: the dev stack has NO inference
 * runtime running — the ai service points at `llm_base_url` (default
 * http://localhost:8080/v1) where nothing listens. The service reads its
 * config once at boot, so repointing is not a viable fixture — instead the
 * spec rides the natural state:
 *   - brain-down tests run against the real absent brain (a guard probes
 *     the port first — if a developer machine DOES run a runtime there, the
 *     premise is honestly false and the test skips, never lies);
 *   - the streaming test binds its own OpenAI-compatible stub brain onto
 *     the very host:port the service already targets — zero config mutation,
 *     zero service restart, zero cross-lane interference.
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

const ASSISTANT_URL = "/system/nimue/assistant";
const COMPOSER = '[data-testid="agentic-chat-composer"]';
const MESSAGE = '[data-testid="agentic-chat-message"]';
const ERROR_SURFACE = '[data-testid="agentic-chat-error"]';
const RETRY = '[data-testid="agentic-chat-retry"]';
const STUB_ANSWER = "Risposta dello stub cerebellum e2e";

/**
 * A wire round trip is not a perception-budget interaction: when the brain
 * is unreachable the provider SDK pays its own connect-timeout + retry
 * backoff before the error event can exist (measured ~6s end-to-end). The
 * honest timeout for wire-dependent assertions accounts for it — anything
 * shorter would test the clock, not the contract.
 */
const WIRE_BUDGET_MS = WAIT_BUDGET_MS * 5;

const CONFIG_LIST = "/svc/nimue/api/v1/entities/config_entry/list";

type Page = import("@playwright/test").Page;

/** The brain endpoint the live service actually targets — read, never assumed. */
async function getBrainUrl(page: Page): Promise<URL> {
  const res = await page.request.get(CONFIG_LIST);
  expect(res.ok(), "config_entry list must be readable").toBeTruthy();
  const data = await res.text().then((t) => extJsonParse<{ config_entries: { key: string; value: string | null }[] }>(t));
  const row = data.config_entries.find((r) => r.key === "llm_base_url");
  return new URL(row?.value ?? "http://localhost:8080/v1");
}

/** TCP-level truth: is anything accepting connections at the brain endpoint? */
function probeTcp(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcpConnect({ host, port, timeout: 1500 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/** Server-side truth probes ride the canonical ownership-scoped entity
 * surface — batch D1 retired the bespoke /api/v1/ai/conversations routes. */
async function listConversations(page: Page) {
  const res = await page.request.get("/svc/nimue/api/v1/entities/ai_conversation/list?page_size=100&page=1");
  expect(res.ok()).toBeTruthy();
  const data = await res.text().then((t) => extJsonParse<{ rows: { uuid: string; title: string }[] }>(t));
  return data.rows;
}

async function getConversationMessages(page: Page, uuid: string) {
  const res = await page.request.get(
    `/svc/nimue/api/v1/entities/ai_message/list?page_size=200&page=1&filters[0][field]=conversation_uuid&filters[0][op]=%3D&filters[0][value]=${uuid}`,
  );
  expect(res.ok()).toBeTruthy();
  const data = await res.text().then((t) =>
    extJsonParse<{ rows: { role: string; content: { text?: string } }[] }>(t),
  );
  return data.rows;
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

/**
 * Minimal OpenAI-compatible SSE stub bound onto the brain endpoint itself —
 * the service finds a brain where none was before, with zero config mutation.
 * Binds dual-stack (no explicit host): `localhost` in the service config may
 * resolve to ::1 or 127.0.0.1 depending on the machine.
 */
async function startStubBrain(port: number): Promise<Server> {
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
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });
  return server;
}

test.describe("agentic assistant — wire contract (L1.b)", () => {
  test.describe.configure({ mode: "serial" });

  // Dev posture truth (2026-12-17): passkey_policy=required — the auth-method
  // enforcer is mandatory (no dismiss) and covers every page until a passkey
  // exists. The virtual authenticator makes the enrollment ceremony real in
  // the test environment: the dialog completes it and closes itself, exactly
  // as for a user with a hardware key. Never bypassed — completed.
  test.beforeEach(async ({ context }) => {
    await simulateMachineWithoutWebGPU(context);
    await installVirtualAuthenticator(context);
    // The default 30s test budget cannot contain this journey: passkey
    // enrollment ceremony + remote-chunk mount under dev transform load +
    // a wire round trip whose error path alone is ~6s (provider retry
    // backoff). Measured, not guessed — the probe of the real page surfaces
    // the brain-down error at t+6s after the gesture.
    test.setTimeout(150_000);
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
    const brain = await getBrainUrl(page);
    const brainPresent = await probeTcp(brain.hostname, Number(brain.port || 80));
    test.skip(
      brainPresent,
      `a real inference runtime answers at ${brain.host} — the brain-down premise is honestly false on this machine`,
    );

    await page.goto(ASSISTANT_URL);
    await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS * 4 });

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
    ).toBeVisible({ timeout: WIRE_BUDGET_MS });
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
    await expect(page.locator(ERROR_SURFACE).first()).toBeVisible({ timeout: WIRE_BUDGET_MS });
    await expect
      .poll(countMine, {
        timeout: WAIT_BUDGET_MS,
        message: "two sends in one session must continue ONE conversation — never orphan one per message",
      })
      .toBe(1);
  });

  test("G5 — stub brain: the assistant answer streams into the transcript and persists", async ({ page }) => {
    await loginAsTestAdmin(page);
    await settleEnforcer(page);
    const brain = await getBrainUrl(page);
    const brainPort = Number(brain.port || 80);
    const brainPresent = await probeTcp(brain.hostname, brainPort);
    test.skip(
      brainPresent,
      `a real inference runtime answers at ${brain.host} — the stub cannot displace it, the premise is honestly false`,
    );

    const server = await startStubBrain(brainPort);
    try {
      await page.goto(ASSISTANT_URL);
      await expect(page.locator(COMPOSER)).toBeVisible({ timeout: WAIT_BUDGET_MS * 4 });

      const userText = `domanda per lo stub brain run${Date.now()}`;
      await sendMessage(page, userText);

      // The assistant bubble streams the canned answer into the transcript —
      // the full wire path (SSE consume → normalization → chrome) proved
      // end-to-end without the real inference runtime.
      const bubbles = page.locator(MESSAGE);
      await expect(
        bubbles.nth(1),
        "the assistant answer must stream into the transcript as a second bubble",
      ).toContainText(STUB_ANSWER, { timeout: WIRE_BUDGET_MS });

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
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
