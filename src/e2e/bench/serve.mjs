/* eslint-disable @typescript-eslint/ban-ts-comment -- browser/Node bench glue is dynamic measurement instrumentation; the persistent Playwright battery is the behavioral enforcement. */
// @ts-nocheck -- bench measurement glue is dynamically typed browser/Node instrumentation; behavior is enforced by the persistent ai-bench Playwright specs.
/**
 * Bench measurement instrument server — serves the bench page/worker and
 * nothing else. The measurement browser is the product under test; this
 * server is only the delivery mechanism for the instrument files.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const MIME = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

export const BENCH_SERVER_PORT = 49334;

export async function startBenchServer() {
  const server = createServer(async (req, res) => {
    try {
      const path = (req.url ?? "/").split("?")[0];
      const file = join(DIR, path === "/" ? "bench-page.html" : path.slice(1));
      if (!file.startsWith(DIR)) { res.writeHead(403); return res.end(); }
      const body = await readFile(file);
      res.writeHead(200, { "content-type": MIME[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404); res.end("not found");
    }
  });
  await new Promise((resolve) => server.listen(BENCH_SERVER_PORT, "127.0.0.1", resolve));
  const port = server.address().port;
  return { port, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
