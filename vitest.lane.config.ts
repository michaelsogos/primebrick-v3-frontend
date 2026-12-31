import { defineConfig, mergeConfig } from "vitest/config";
import { svelteTesting } from "@testing-library/svelte/vite";
import appConfig from "./vite.config";

// Lane-scoped vitest config (drivex — ELT component mounting).
//
// Inherits the app vite config verbatim: icons plugin (~icons/* virtual
// modules), source aliases for @primebrick/ui|core, ssr.noExternal — the
// resolution fidelity the component graph was built against. Adds only the
// test block plus the SSR externalization exceptions the deep ai-chat chain
// needs: streamdown-svelte's Math.svelte imports katex css from inside
// node_modules — externalized, node's raw loader cannot parse css.
const base = typeof appConfig === "function" ? appConfig({ mode: "test", command: "serve" }) : appConfig;

export default defineConfig(
	mergeConfig(base as never, {
		plugins: [svelteTesting()],
		ssr: {
			noExternal: [/streamdown/, /katex/, /rehype/, /remark/, /micromark/, /mdast/, /hast/, /shiki/, /@shikijs/],
		},
		test: {
			environment: "jsdom",
			include: ["src/**/*.test.ts"],
			setupFiles: ["vitest-lane-setup.ts"],
			globals: false,
		},
	})
);
