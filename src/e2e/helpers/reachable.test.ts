/**
 * assertReachable retry-budget contract — the END-USER result:
 *
 *   `pnpm test:e2e` FIRST run after a cold vite restart passes unassisted.
 *   Before the budget, the probe fired exactly once: vite still binding its
 *   listener (connection refused) or answering inside the cold-transform
 *   window meant the whole run aborted and the developer had to retry
 *   manually — three occurrences in a single session (2026-12-05).
 *
 *   The genuinely-down stack must still fail with the SAME documented
 *   dev-server error — the budget delays the failure, it never hides it.
 */
import { describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { assertReachable } from "./reachable";

function portOf(server: Server): number {
  return (server.address() as AddressInfo).port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe("assertReachable retry budget", () => {
  it("resolves when the server starts listening INSIDE the budget — the cold-restart window", async () => {
    // the vite-just-spawned case: TCP not yet bound, every fetch refused —
    // the listener appears ~1.2s later, inside the probe budget
    const server = createServer((_req, res) => {
      res.writeHead(200).end("ok");
    });
    const port = await new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, "127.0.0.1", () => {
        const p = portOf(probe);
        probe.close(() => resolve(p));
      });
    });
    setTimeout(() => server.listen(port, "127.0.0.1"), 1200);
    try {
      await assertReachable(`http://127.0.0.1:${port}`, "late-binding server", { budgetMs: 6000, intervalMs: 200 });
    } finally {
      await close(server);
    }
  }, 10000);

  it("resolves when the server answers 5xx during the window then heals", async () => {
    // the bound-but-cold case: vite accepts connections while the transform
    // pipeline is still warming — 500s first, healthy inside the budget
    let requests = 0;
    const server = createServer((_req, res) => {
      requests += 1;
      if (requests < 4) res.writeHead(500).end("cold");
      else res.writeHead(200).end("warm");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await assertReachable(`http://127.0.0.1:${portOf(server)}`, "healing server", { budgetMs: 6000, intervalMs: 200 });
      expect(requests).toBeGreaterThanOrEqual(4);
    } finally {
      await close(server);
    }
  }, 10000);

  it("still throws the documented dev-server error when the budget expires — failure delayed, never hidden", async () => {
    // genuinely down: nothing listens — after the budget the SAME documented
    // error message the single-attempt probe produced
    const probe = createServer();
    const port = await new Promise<number>((resolve) => {
      probe.listen(0, "127.0.0.1", () => {
        const p = portOf(probe);
        probe.close(() => resolve(p));
      });
    });
    await expect(
      assertReachable(`http://127.0.0.1:${port}`, "dead server", { budgetMs: 700, intervalMs: 200 }),
    ).rejects.toThrow(/not reachable at .*dev-server\.md/);
  }, 10000);
});
