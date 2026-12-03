/**
 * E2E — login page module-graph budget (dev unbundled serving).
 *
 * The login page is the front door of every e2e spec and every user session.
 * In dev, vite serves modules unbundled: importing the `@primebrick/ui` barrel
 * instantiates the whole library (~266 ui source modules) even when the chain
 * only needs a handful of components. Under parallel e2e load the vite pipeline
 * saturates and the username input mounts past the 5s budget — measured root
 * cause of the deterministic parallel-batch login timeouts.
 *
 * This spec counts the ui-library source modules the browser requests while
 * loading /login in a fresh context. The count is deterministic — it does not
 * depend on machine timing — so the budget is enforceable:
 *   - before the narrow-import migration: ~266 ui src modules
 *   - after: only the component subtrees actually used (badge, button, forms…)
 *
 * If anyone reintroduces a barrel import into the login chain, this spec
 * turns red — enforcement by construction, not discipline.
 *
 * Budget rationale: the measured narrow-subtree floor is 83 modules (forms 13, dialog 11, otp 7, badge/button/tooltip/label/input small subtrees). 90 is deliberately tight (floor 83 + 7 slack): any barrel regression jumps the count back to ~259, and even partial barrel-creep of a single heavy component subtree trips it. If legitimate chain growth hits this budget, the right move is slimming the chain further — not raising the cap.
 */
import { test, expect } from "@playwright/test";
import { WAIT_BUDGET_MS } from "./helpers/wait-budget";

const UI_MODULE_BUDGET = 90;

test("login page loads a bounded ui module graph", async ({ page }) => {
	const uiModuleUrls = new Set<string>();
	page.on("request", (req) => {
		const url = req.url();
		if (url.includes("@fs") && url.includes("primebrick-v3-ui")) {
			// strip query strings (vite timestamps, import flags) — count modules, not requests
			uiModuleUrls.add(url.split("?")[0]);
		}
	});

	await page.goto("/login");
	await page.waitForSelector('[data-testid="login-username-input"]', {
		state: "visible",
		timeout: WAIT_BUDGET_MS,
	});
	// let trailing module requests settle — the count must be complete, not racy
	await page.waitForLoadState("networkidle");

	expect(
		uiModuleUrls.size,
		`login pulled ${uiModuleUrls.size} ui-library src modules (budget ${UI_MODULE_BUDGET}) — ` +
			`a barrel import crept back into the login chain`,
	).toBeLessThanOrEqual(UI_MODULE_BUDGET);
});
