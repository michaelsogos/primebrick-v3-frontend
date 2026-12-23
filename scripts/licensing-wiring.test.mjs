import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(repoRoot, "static", "licensing");
const artifact = "fe-browser";
const expectedGenerateScript =
  "bun ../primebrick-v3-sdk/tools/licensing/cli.ts --lockfile ../primebrick-workspace/pnpm-lock.yaml --importer ../primebrick-fe-v3 --artifact fe-browser --browser true --node-modules ../primebrick-workspace/node_modules --out static/licensing";

test("build wiring generates licensing artifacts into the served static/licensing dir", () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.scripts["generate:licenses"], expectedGenerateScript);
  assert.match(pkg.scripts.prebuild, /(?:^|&&\s*)pnpm generate:licenses(?:\s*&&|$)/);
});

test("committed end-user licensing artifacts are complete and coherent for the browser artifact", () => {
  const notices = join(outDir, "THIRD-PARTY-NOTICES.md");
  const manifestPath = join(outDir, "licensing-manifest.json");
  const sbomPath = join(outDir, "licensing-sbom.spdx.json");
  const licensesDir = join(outDir, "licenses");
  for (const file of [notices, manifestPath, sbomPath]) {
    assert.equal(existsSync(file), true, `${file} must exist — run pnpm generate:licenses`);
  }
  assert.equal(existsSync(licensesDir), true, `${licensesDir} must exist`);

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.artifact, artifact);
  assert.ok(Array.isArray(manifest.packages) && manifest.packages.length > 0);
  assert.equal(manifest.counts.total, manifest.packages.length);

  const sbom = JSON.parse(readFileSync(sbomPath, "utf8"));
  assert.equal(sbom.spdxVersion, "SPDX-2.3");
  assert.equal(sbom.packages.length, manifest.packages.length);

  const text = readFileSync(notices, "utf8");
  assert.match(text, new RegExp(`^# THIRD-PARTY NOTICES — ${artifact}$`, "m"));

  // end-user coherence: every license text file referenced in notices must exist
  const referenced = new Set([...text.matchAll(/licenses\/([^\s)]+\.txt)/g)].map((m) => m[1]));
  assert.ok(referenced.size > 0, "notices must reference license text files");
  const emitted = new Set(readdirSync(licensesDir));
  for (const ref of referenced) {
    assert.ok(emitted.has(ref), `notices reference licenses/${ref} but it is not emitted`);
  }

  // browser-critical compliance families proven in WS-A Turn 3 recon
  assert.match(text, /elkjs[\s\S]{0,200}EPL-2\.0/, "elkjs EPL-2.0 entry must be present");
  assert.match(text, /OFL-1\.1/, "Inter OFL-1.1 entry must be present");

  // browser closure must not carry node-native binaries
  assert.ok(!manifest.packages.some((p) => p.name === "sharp"), "sharp must not appear in browser closure");
  assert.ok(!manifest.packages.some((p) => p.name?.startsWith("@img/")), "@img native binaries must not appear in browser closure");
});
