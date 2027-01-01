// Lane-scoped vitest setup (drivex) — extends the canonical vitest-setup.ts
// with the sveltekit client-runtime shim the jsdom realm needs: in dev/test
// `$env/dynamic/public` compiles to `globalThis.__sveltekit_dev.env` reads
// (kit exports/vite/index.js:612-636). The kit runtime populates that global
// in real browsers; in the jsdom test realm nothing does, so every module
// touching $env crashes at evaluation. Initializing it empty is truthful —
// PUBLIC_* vars are optional runtime config by contract.
import "./vitest-setup";

const g = globalThis as Record<string, unknown>;
if (!g.__sveltekit_dev) {
	g.__sveltekit_dev = { env: {}, base: "", assets: "" };
} else {
	(g.__sveltekit_dev as Record<string, unknown>).env ??= {};
}
