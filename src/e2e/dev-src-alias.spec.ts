/**
 * dev-src-alias — static enforcement of the src-alias dev architecture.
 *
 * Contract (plan: ai-plans/feature-dev-src-hmr-revert.md): in dev the workspace
 * libs @primebrick/ui and @primebrick/core are consumed through vite SRC aliases
 * with native HMR. The dist watch-chain (primebrickLibWatch, spawned
 * svelte-package/tsc watchers, optimizer restarts) was reverted: it carried an
 * intrinsic write-race that broke the first SSR request after every boot.
 *
 * No browser: the config is deterministic. Runs standalone with
 * `npx playwright test dev-src-alias`.
 */
import { test, expect } from "@playwright/test";
import { extJsonParse } from "@primebrick/core/ext-json";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WS = join(FE, "..");
const viteConfig = readFileSync(join(FE, "vite.config.ts"), "utf8");
const uiPkg = extJsonParse<Record<string, { watch?: string }>>(readFileSync(join(WS, "primebrick-v3-ui", "package.json"), "utf8"));
const corePkg = extJsonParse<Record<string, { watch?: string }>>(readFileSync(join(WS, "primebrick-v3-core", "package.json"), "utf8"));

test("vite dev resolves workspace libs through src aliases, never the dist watch-chain", () => {
	// src aliases present — the vite config source carries them as regex literals
	// like /^@primebrick/ui$/ pointing at ../primebrick-v3-ui/src/lib paths.

// src aliases present — assert the semantic targets: ui/core resolve to
	// real src files through the uiSrc/coreSrc helpers, never dist.
	expect(viteConfig, "ui root alias must resolve to src index").toContain("uiSrc('/index.ts')");
	expect(viteConfig, "ui subpath aliases must exist").toContain("uiSrc('/components/tooltip/index.ts')");
	expect(viteConfig, "ui vendor subpath alias must exist").toContain('/vendor/$1.ts');
	expect(viteConfig, "core root alias must resolve to src index").toContain("coreSrc('/index.ts')");
	expect(viteConfig, "core subpath alias must exist").toContain('/$1.ts');
	expect(viteConfig, "uiSrc must point at ui src/lib").toContain('primebrick-v3-ui/src/lib');
	expect(viteConfig, "coreSrc must point at core src").toContain('primebrick-v3-core/src');

		// libs excluded from prebundling — they are app code in dev

	// the watch-chain is gone
	expect(viteConfig, "primebrickLibWatch must not exist").not.toContain("primebrickLibWatch");
	expect(viteConfig, "no lib watchers spawned").not.toContain("pnpm run watch");

	// lib watch scripts deleted — dist is produced only by full builds
	expect(existsSync(join(WS, "primebrick-v3-ui", "scripts", "watch.mjs")), "ui scripts/watch.mjs must be deleted").toBe(false);
	expect(uiPkg.scripts?.watch, "ui package.json watch script must be gone").toBeUndefined();
	expect(corePkg.scripts?.watch, "core package.json watch script must be gone").toBeUndefined();
});
