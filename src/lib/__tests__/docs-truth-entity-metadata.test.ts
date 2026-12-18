/**
 * Doc-truth spec — `docs/dev-guide/entity-metadata.mdx` must document
 * the depends_on.filter_field contract as it is SHIPPED, not as it was
 * before the entity-backed vocabulary species existed.
 *
 * End-user truth (the reader is a dev authoring a meta): the platform
 * carries TWO cascade species under the same declaration —
 *   - `type:"ref"` columns: server-filtered `/list` refetch on pivot change
 *   - entity-backed `options_source` columns: client-side derivation over
 *     the cached vocabulary, zero refetch (useVocabField, lane 8 —
 *     first consumer `ai_cerebellum.dtype` scoped by `model_id`)
 * with ONE governed semantics arch-wide: disabled-until-pivot,
 * reset-on-pivot-change, auto-select-single. The doc said filter_field
 * was "type:\"ref\" only" — verbatim false today: a dev would either
 * reject a legitimate dtype-style declaration or reimplement bespoke
 * what the architecture already owns.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const doc = readFileSync(join(__dirname, "..", "..", "..", "docs", "dev-guide", "entity-metadata.mdx"), "utf-8");

/** Bounded windows so assertions target the right passages. */
function passage(anchor: string, span = 1200): string {
	const idx = doc.indexOf(anchor);
	if (idx < 0) return "";
	return doc.slice(idx, idx + span);
}

describe("entity-metadata.mdx — options_source truthfulness", () => {
	it("documents the entity-backed client-dictionary object shape", () => {
		const p = passage("| `options_source` |");
		expect(p).toContain("{entity");
		expect(p).toContain("value_field");
	});
});

describe("entity-metadata.mdx — depends_on.filter_field two-species truthfulness", () => {
	it("no longer declares filter_field ref-only (the verbatim falsehood)", () => {
		const p = passage("| `filter_field` |");
		expect(p).not.toContain('`type:"ref"` only');
	});

	it("documents the shape-determined mechanism — server-filtered ref species AND client-derived vocabulary species", () => {
		const p = passage("| `filter_field` |").toLowerCase();
		expect(p).toContain("server-filtered");
		expect(p).toContain("client-derived");
	});

	it("names the first consumer as the canonical example", () => {
		const p = passage("| `filter_field` |");
		expect(p).toContain("ai_cerebellum");
	});
});
