/**
 * E2E — login chain barrel-import ban (static enforcement, no browser).
 *
 * History: in dev the `@primebrick/ui` barrel instantiated the whole library
 * (~266 ui source modules) for a handful of real components; the narrow-import
 * migration slimmed the login chain to its measured floor. Since the prebundle
 * slice, ui/core ship to the browser as .vite/deps chunks — counting browser
 * module requests can NO LONGER distinguish barrel from narrow imports, so the
 * original browser-side count went vacuous.
 *
 * Enforcement therefore moved to static analysis, which is strictly stronger:
 * it does not measure a symptom, it bans the cause. This spec resolves the
 * login boot-chain import graph starting from the route entries and fails if
 * ANY chain file carries a VALUE import from the exact barrel '@primebrick/ui'
 * (subpaths like '@primebrick/ui/components/badge' are the sanctioned pattern;
 * type-only imports erase at compile time and are allowed).
 *
 * No browser, no timing, no flake: the graph is deterministic. Runs standalone
 * with `npx playwright test login-module-budget`.
 */
import { test, expect } from "@playwright/test";
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRIES = [
	join(SRC, "routes", "login", "+page.svelte"),
	join(SRC, "routes", "+layout.svelte"),
	join(SRC, "routes", "+layout.ts"),
];

function resolveImport(spec: string, fromFile: string): string | null {
	let base: string | null = null;
	if (spec.startsWith(".")) base = resolve(dirname(fromFile), spec);
	else if (spec.startsWith("$lib")) base = join(SRC, "lib", spec.slice(4));
	if (!base) return null;
	for (const cand of [base, base + ".ts", base + ".svelte", base + ".js", join(base, "index.ts"), join(base, "index.svelte")]) {
		if (existsSync(cand) && statSync(cand).isFile()) return cand;
	}
	return null;
}

/** Extract static import statements: [specifier, isTypeOnly]. Multiline-safe. */
function importsOf(content: string): Array<{ spec: string; typeOnly: boolean }> {
	const out: Array<{ spec: string; typeOnly: boolean }> = [];
	// statement-anchored at line start, never spans across a semicolon — handles multiline braces
	const re = /^[ \t]*(?:import|export)\s+(type\s+)?[^;]*?\sfrom\s+['"]([^'"]+)['"]/gm;
	for (const m of content.matchAll(re)) out.push({ spec: m[2], typeOnly: Boolean(m[1]) });
	// bare side-effect imports carry runtime cost too — include them in the graph walk
	const bare = /^[ \t]*import\s+['"]([^'"]+)['"]/gm;
	for (const m of content.matchAll(bare)) out.push({ spec: m[1], typeOnly: false });
	return out;
}

test("login boot chain never value-imports the @primebrick/ui barrel", () => {
	const visited = new Set<string>();
	const offenders: string[] = [];
	const queue = ENTRIES.filter((f) => existsSync(f));
	while (queue.length) {
		const file = queue.pop()!;
		if (visited.has(file)) continue;
		visited.add(file);
		const content = readFileSync(file, "utf8");
		for (const imp of importsOf(content)) {
			if (imp.spec === "@primebrick/ui" && !imp.typeOnly) {
				offenders.push(file.replace(SRC, "src"));
			}
			if (!imp.typeOnly) {
				const resolved = resolveImport(imp.spec, file);
				if (resolved && !visited.has(resolved)) queue.push(resolved);
			}
		}
	}
	expect(
		offenders,
		`login chain files value-importing the barrel (use narrow subpaths, e.g. '@primebrick/ui/components/badge'):\n${offenders.join("\n")}`,
	).toEqual([]);
	// sanity: the walker must actually cover the chain — an empty graph means the walker broke, not that the chain is clean
	expect(visited.size, "chain walker coverage").toBeGreaterThan(15);
});
