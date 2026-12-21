import { test, expect } from "@playwright/test";
import { loginAsTestAdmin } from "./helpers/admin-login";
import { execFileSync } from "node:child_process";
import { extJsonParse } from "@primebrick/core/ext-json";
import net from "node:net";

/**
 * fabric-instance-pin PROXY spec (lane arch-dynamic-port-fabric, R.11 decomposition).
 *
 * END-USER RESULT UNDER TEST: the pin is USER traffic by construction — the
 * BE proxy /svc/* is the public ingress, so the proof must walk the real
 * user path: a minted test actor logs in (shared worker session, rate-limit
 * doctrine) and calls `/svc/herald/health` on the FE origin — browser →
 * vite proxy → BE proxy → instance — carrying the `x-pb-instance-pin`
 * header. The fabric spec (mother, GREEN 10/10) already proved NATS pinning
 * and direct ip:port reach; this slice is the missing third plane.
 *
 * Scenario: a second herald boots beside the platform one — the SAME shape
 * (fabric doctrine: lane replica = platform replica + published port +
 * orchestrator-injected advertise URL). Then, through the proxy:
 *   1. unpinned → 200 from some online instance (herd semantics)
 *   2. pinned to the lane instance → 200 with EXACTLY that instance_id
 *   3. pinned to the platform instance → 200 with EXACTLY that instance_id
 *   4. pinned to a nonexistent instance → 502 PIN_INSTANCE_UNAVAILABLE —
 *      explicit error, NEVER silent fallback (proxy-service.ts:249-268)
 */

const NET = "primebrick-infra-net";
const PLATFORM = "primebrick-herald-dev";
const LANE = `herald-pin-proxy-lane-${Date.now().toString(36)}`;
const BOGUS_PIN = "000000000000";

const shq = (bin: string, args: string[]) =>
  execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function psql(sql: string): string {
  return shq("docker", ["exec", "primebrick-postgres-18", "psql", "-U", "primebrick", "-d", "primebrick", "-tA", "-c", sql]);
}
function shortId(container: string): string {
  return shq("docker", ["inspect", container, "--format", "{{.Id}}"]).slice(0, 12);
}
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = (srv.address() as net.AddressInfo);
      srv.close(() => resolve(port));
    });
  });
}

let laneIid = "";
let platformIid = "";
let laneBooted = false;

test.describe("fabric instance-pin via BE proxy — the user-traffic plane", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(300_000); // lane boot is real infra orchestration (dev-watch compile + registration)

  async function bootLaneHerald(): Promise<void> {
    const platformUp = shq("docker", ["ps", "--filter", `name=^${PLATFORM}$`, "--format", "{{.Names}}"]);
    if (platformUp !== PLATFORM) throw new Error(`${PLATFORM} must be running — start the dev stack first`);

    // Replica-of-platform lane boot — identical shape to the fabric mother
    // spec (image/mounts/env/cmd copied from the live platform container).
    const img = shq("docker", ["inspect", PLATFORM, "--format", "{{.Config.Image}}"]);
    const cmd = extJsonParse<string[]>(shq("docker", ["inspect", PLATFORM, "--format", "{{json .Config.Cmd}}"]));
    const workdir = shq("docker", ["inspect", PLATFORM, "--format", "{{.Config.WorkingDir}}"]);
    const lanePort = await freePort();
    const advertise = `http://host.docker.internal:${lanePort}`;
    shq("docker", [
      "run", "-d", "--name", LANE, "--network", NET,
      "-v", "D:/git/primebrick:/mnt/host/d/git/primebrick",
      "-e", "DATABASE_URL=postgres://primebrick:primebrick_dev@primebrick-postgres-18:5432/primebrick",
      "-e", "PRIMEBRICK_MIGRATION_TRUST=dev",
      "-e", "PRIMEBRICK_DEV_CONTAINER=1",
      "-e", `PRIMEBRICK_ADVERTISE_URL=${advertise}`,
      "-p", `${lanePort}:3008`,
      "--workdir", workdir,
      img, ...cmd,
    ]);
    laneBooted = true;
    platformIid = shortId(PLATFORM);
    laneIid = shortId(LANE);

    // Wait for BOTH instances registered online — the proxy only routes to
    // online rows, so a premature pin would 502 for the wrong reason.
    for (let i = 0; i < 90; i++) {
      let out = "";
      try {
        out = psql("select instance_id from public.service_registry where code='herald' and status='online' and deleted_at is null");
      } catch { /* pg hiccup — retry */ }
      const have = new Set(out.split("\n").filter(Boolean));
      if (have.has(platformIid) && have.has(laneIid)) return;
      await sleep(2000);
    }
    throw new Error(`lane instance never registered online — platform=${platformIid} lane=${laneIid}`);
  }

  test.afterAll(async () => {
    if (!laneBooted) return;
    try { execFileSync("docker", ["rm", "-f", LANE], { stdio: "pipe" }); } catch { /* already gone */ }
  });

  test("pinned proxy traffic reaches exactly the pinned instance — and errors honestly otherwise", async ({ page }) => {
    // A second herald boots beside the platform one — same shape, lane
    // deployment truths (fabric doctrine). Boot lives in the test body:
    // playwright hooks cap at 30s regardless of test timeout, and the
    // dev-watch compile + registration is honest infra time.
    await bootLaneHerald();
    await loginAsTestAdmin(page);

    // 1. unpinned — herd semantics: some online instance answers, 200.
    const unpinned = await page.request.get("/svc/herald/health");
    expect(unpinned.status(), "unpinned proxy call must succeed").toBe(200);
    const unpinnedBody = extJsonParse<{ instance_id: string }>(await unpinned.text());
    expect([platformIid, laneIid]).toContain(unpinnedBody.instance_id);

    // 2. pinned to the LANE instance — deliverability forced to the replica.
    const laneRes = await page.request.get("/svc/herald/health", {
      headers: { "x-pb-instance-pin": laneIid },
    });
    expect(laneRes.status(), "pin to lane must succeed").toBe(200);
    const laneBody = extJsonParse<{ instance_id: string }>(await laneRes.text());
    expect(laneBody.instance_id, "the answer must come from EXACTLY the pinned lane instance").toBe(laneIid);

    // 3. pinned to the PLATFORM instance — symmetric proof the pin selects.
    const platRes = await page.request.get("/svc/herald/health", {
      headers: { "x-pb-instance-pin": platformIid },
    });
    expect(platRes.status(), "pin to platform must succeed").toBe(200);
    const platBody = extJsonParse<{ instance_id: string }>(await platRes.text());
    expect(platBody.instance_id, "the answer must come from EXACTLY the pinned platform instance").toBe(platformIid);

    // 4. pin to a nonexistent instance — explicit 502, never silent fallback.
    const bogusRes = await page.request.get("/svc/herald/health", {
      headers: { "x-pb-instance-pin": BOGUS_PIN },
    });
    expect(bogusRes.status(), "bogus pin must error explicitly").toBe(502);
    const bogusBody = extJsonParse<{ internal_code: string }>(await bogusRes.text());
    expect(bogusBody.internal_code).toBe("PIN_INSTANCE_UNAVAILABLE");
  });
});
