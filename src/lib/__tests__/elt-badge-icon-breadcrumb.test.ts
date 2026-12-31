/**
 * SPEC — E3b/E3c badge-icona canonica + header icon-only + breadcrumb Unix
 * (drivex lane, user verbatim 2026-12-28).
 *
 * End-user truths encoded:
 *
 * BADGE-ICONA (la colonna-icona converge nella macchina, mai dialetto):
 *  1. valore con icona+label → la pill badge contiene l'icona a sinistra
 *     della label (anatomia nats_subject, icona canonica in-pill)
 *  2. valore con icona e NESSUNA label → nessuna pill: l'icona nuda,
 *     colorata col token dichiarato, centrata orizzontalmente nella cella,
 *     size 16 — "l'icona funge da badge fine a se stessa" (verbatim; size 16 re-ratificata 2026-12-28)
 *  3. l'invariante di costruzione vive in withColumnConstraints (spec dal-side)
 *
 * HEADER ICON-ONLY:
 *  4. colonna con header_label_hidden → la caption testuale NON e' visibile
 *     in header, il glyph icona (shield) resta; la label sopravvive sr-only
 *     per l'accessibilita'
 *
 * BREADCRUMB EXPLORER UNIX-STYLE:
 *  5. il primo elemento visibile e' la slash iniziale
 *  6. il segmento radice porta un'icona + la label
 *  7. la trailing slash c'e' SEMPRE (anche alla root, anche in profondita')
 *  8. il colore e' info, non muted
 *
 * Harness: stessa forma di elt-column-ordering.test.ts — albero componenti
 * 100% reale, mock solo alle frontiere di servizio.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("$env/dynamic/public", () => ({ env: {} }));
vi.mock("$env/static/public", () => ({}));
vi.mock("$env/dynamic/private", () => ({ env: {} }));
vi.mock("$env/static/private", () => ({}));
vi.mock("$app/environment", () => ({ browser: false, dev: true, building: false, version: "test" }));
vi.mock("$app/navigation", () => ({
	goto: () => Promise.resolve(),
	invalidate: () => Promise.resolve(),
	invalidateAll: () => Promise.resolve(),
	beforeNavigate: () => {},
	afterNavigate: () => {},
	pushState: () => {},
	replaceState: () => {},
}));
vi.mock("$app/state", () => ({
	page: { url: new URL("http://localhost/"), params: {}, route: { id: null }, data: {}, state: {} },
	navigating: null,
	updated: { current: false },
}));
vi.mock("streamdown-svelte", () => ({
	Streamdown: function Streamdown() {},
}));
vi.mock("$lib/shell/sheets/sheet-manager.svelte", () => ({
	SHEET_PANEL_IDS: [],
	sheetState: {
		open: false, panelId: null, props: null, secondary: null, side: "right",
		contentClass: "p-0", keepMountedState: false, modal: true, expanded: false, mountNonce: 0,
	},
	shouldSuppressSheetDialogClose: () => false,
	isSheetPanelKnown: () => false,
	openSheet: () => {},
	closeSheet: () => {},
	replaceSheet: () => {},
	stackSheet: () => {},
	unstackSheet: () => {},
	toggleSheetExpanded: () => {},
}));
vi.mock("$lib/shell/modules-shell.svelte", () => ({
	shellNav: { modules: [], moduleNav: undefined },
	resolveModuleIdFromPrefixes: () => undefined,
	resolveRemoteSheetDecl: () => null,
	defaultLeafHref: () => "#",
	loadShellNav: () => Promise.resolve(),
}));
vi.mock("$lib/shell/docs/docs-context.svelte", () => ({
	claimDocsContext: () => () => {},
	docsContext: { current: null },
}));
vi.mock("$lib/api", () => ({
	// la quota e' una frontiera di servizio: in lab non risolve mai — la
	// breadcrumb resta montata, zero rejection rumore
	apiFetch: () => new Promise(() => {}),
	laneService: (s: string) => s,
}));

vi.mock("$lib/i18n/use-module-translations.svelte", () => ({
	loadModuleTranslations: () => Promise.resolve(),
	loadPublicTranslations: () => Promise.resolve(),
	loadTranslationsByKeys: () => Promise.resolve(),
	useModuleTranslations: () => ({ stop: () => {} }),
}));

import { render, waitFor } from "@testing-library/svelte";
import EltTestHarness from "./elt-test-harness.svelte";
import ExplorerBreadcrumb from "../components/explorer-page/ExplorerBreadcrumb.svelte";

// ── badge-icona: meta sintetica con le due forme ────────────────────────
const BADGE_COLUMNS = [
	{
		key: "state_full",
		label_key: "app.test.fields.state_full",
		type: "badge",
		order: 1,
		badge: {
			values: {
				active: { label_key: "app.test.values.active", color: "emerald-300", icon: "shield-check" },
				paused: { label_key: "app.test.values.paused", color: "amber-300", icon: "shield-ellipsis" },
			},
		},
	},
	{
		key: "state_icon",
		label_key: "app.test.fields.state_icon",
		type: "badge",
		order: 2,
		icon: "shield",
		header_label_hidden: true,
		badge: {
			values: {
				active: { color: "emerald-500", icon: "shield-check" },
				blocked: { color: "red-500", icon: "shield-x" },
			},
		},
	},
];

function mountTable(columns: unknown[], rows: Record<string, unknown>[]) {
	const allKeys = (columns as { key: string }[]).map((c) => c.key);
	return render(EltTestHarness, {
		props: {
			tableProps: {
				uid: "uuid",
				entity: "test_entity",
				translationKey: "test",
				columns: columns as never,
				rows: rows as never,
				total: rows.length,
				metaLoading: false,
				rowsLoading: false,
				error: null,
				page: 1,
				pageSize: 25,
				search: "",
				searchInKeys: [],
				sortKey: null,
				sortDir: null,
				visibleKeys: allKeys,
				selectedKeys: [],
				onPageChange: () => {},
				onPageSizeChange: () => {},
				onSearchInput: () => {},
				onSearchInKeysChange: () => {},
				onSortChange: () => {},
				onVisibleKeysChange: () => {},
				onResetColumnVisibility: () => {},
				onRefresh: () => {},
			} as never,
		},
	});
}

function cellOf(container: HTMLElement, rowIdx: number, labelKey: string): HTMLElement {
	// l'indice di colonna si risolve dagli header — la checkbox di selezione
	// sposta gli indici dei td, mai assumere posizioni fisse
	const heads = Array.from(container.querySelectorAll("th"));
	const colIdx = heads.findIndex((th) => (th.textContent ?? "").includes(labelKey));
	if (colIdx < 0) throw new Error(`colonna ${labelKey} non trovata negli header`);
	const tr = container.querySelectorAll("tbody tr")[rowIdx];
	return tr.querySelectorAll("td")[colIdx] as HTMLElement;
}

describe("badge-icona canonica — convergenza della colonna-icona nella macchina", () => {
	it("1. icona+label: la pill contiene l'icona a sinistra della label tradotta", async () => {
		const { container } = mountTable(BADGE_COLUMNS, [
			{ uuid: "r1", state_full: "active", state_icon: "active" },
		]);
		const cell = cellOf(container, 0, "app.test.fields.state_full");
		const pill = cell.querySelector("[data-slot='badge'], span.inline-flex.items-center");
		expect(pill, "una pill badge deve esistere nella cella").toBeTruthy();
		// DynamicIcon risolve le icone con import asincrono — la verita'
		// end-user e' post-risoluzione, mai il tick di mount
		await waitFor(() => {
			expect(pill!.querySelector("svg"), "la pill deve contenere l'icona svg").toBeTruthy();
		});
		expect(pill!.textContent ?? "", "la pill deve portare la label").toContain("app.test.values.active");
		// icona a sinistra: l'svg precede il testo nel dom order
		const html = pill!.innerHTML;
		expect(html.indexOf("<svg")).toBeLessThan(html.indexOf("app.test.values.active"));
	});

	it("2. icon-only: nessuna pill, icona nuda colorata centrata size 16", async () => {
		const { container } = mountTable(BADGE_COLUMNS, [
			{ uuid: "r1", state_full: "active", state_icon: "active" },
		]);
		const cell = cellOf(container, 0, "app.test.fields.state_icon");
		const pill = cell.querySelector("[data-slot='badge']");
		expect(pill, "icon-only NON deve renderizzare la pill").toBeNull();
		await waitFor(() => {
			expect(cell.querySelector("svg"), "l'icona nuda deve esserci").toBeTruthy();
		});
		const svg = cell.querySelector("svg")!;
		const width = svg.getAttribute("width") ?? "";
		expect(width, "l'icona icon-only e' size 16 (user re-ratifica 2026-12-28: 24 troppo grossa)").toBe("16");
		// colore dal token: emerald-500 risolve a un colore css concreto
		const colored = cell.querySelector("[style*='color']");
		expect(colored, "il colore del token deve essere applicato inline").toBeTruthy();
		// centratura orizzontale nella cella
		const wrapper = svg!.closest("div,span");
		const cls = wrapper?.getAttribute("class") ?? "";
		expect(cls, "il wrapper centra orizzontalmente").toMatch(/justify-center|text-center|mx-auto/);
	});

	it("2b. icon-only rispetta il colore dichiarato per valore (red-500 per blocked)", async () => {
		const { container } = mountTable(BADGE_COLUMNS, [
			{ uuid: "r1", state_full: "paused", state_icon: "blocked" },
		]);
		const cell = cellOf(container, 0, "app.test.fields.state_icon");
		await waitFor(() => {
			expect(cell.querySelector("[style*='color']"), "il colore del token deve essere applicato inline").toBeTruthy();
		});
		const colored = cell.querySelector("[style*='color']");
		expect(colored).toBeTruthy();
		// la sfumatura dichiarata red-500 — la sonda serializza la stringa del
		// risolutore canonico attraverso il DOM e il confronto avviene sulla
		// forma serializzata identica: mai tautologia, mai hex hardcoded
		const style = colored!.getAttribute("style") ?? "";
		const { colorCssFromToken } = await import("@primebrick/ui");
		const red = colorCssFromToken("red-500");
		const emerald = colorCssFromToken("emerald-500");
		expect(red).toBeTruthy();
		expect(red).not.toBe(emerald);
		const probe = document.createElement("span");
		probe.style.color = String(red);
		const serialized = probe.style.color;
		expect(serialized.length, "la sonda serializza il token").toBeGreaterThan(0);
		expect(style, "il colore applicato e' il token dichiarato red-500").toContain(serialized);
	});
});

describe("header icon-only — la caption non occupa la colonna", () => {
	it("4. header_label_hidden: niente testo visibile, glyph shield presente, label sr-only", () => {
		const { container } = mountTable(BADGE_COLUMNS, [
			{ uuid: "r1", state_full: "active", state_icon: "active" },
		]);
		const heads = Array.from(container.querySelectorAll("th"));
		const securityHead = heads.find((th) => (th.textContent ?? "").includes("app.test.fields.state_icon"));
		expect(securityHead, "la header della colonna deve esistere").toBeTruthy();
		// il glyph icona e' presente
		expect(securityHead!.querySelector("svg"), "il glyph shield resta in header").toBeTruthy();
		// il testo NON e' visibile: gli span il cui testo proprio e' esattamente
		// la label devono essere TUTTI sr-only (il wrapper esterno aggrega il
		// testo dei figli nel textContent — non e' una caption visibile)
		const labelSpans = Array.from(securityHead!.querySelectorAll("span")).filter(
			(s) => (s.textContent ?? "").trim() === "app.test.fields.state_icon" && s.children.length === 0,
		);
		expect(labelSpans.length, "la label sopravvive in esattamente uno span").toBe(1);
		expect(labelSpans[0].className, "quello span e' sr-only").toContain("sr-only");
	});
});

describe("header icon centrata — coerenza con le celle centrate (user 2026-12-28)", () => {
	it("4b. la header della colonna icon-only centra il glyph come le celle", () => {
		const { container } = mountTable(BADGE_COLUMNS, [
			{ uuid: "r1", state_full: "active", state_icon: "active" },
		]);
		const heads = Array.from(container.querySelectorAll("th"));
		const securityHead = heads.find((th) => (th.textContent ?? "").includes("app.test.fields.state_icon"));
		expect(securityHead).toBeTruthy();
		// il contenuto della header deve essere centrato orizzontalmente —
		// celle centrate + header a sinistra "fa abbastanza schifo" (verbatim).
		// il container flex vive sullo span di contenuto (il branch non-sticky
		// non ha div wrapper — mai assumere struttura, cercare la classe)
		const spans = Array.from(securityHead!.querySelectorAll("span"));
		const centered = spans.some((sp) => (sp.getAttribute("class") ?? "").includes("justify-center"));
		expect(centered, "il container header centra il contenuto").toBe(true);
	});
});

describe("badge icon-only filled — stroke bianco, fill nel colore dichiarato (user 2026-12-28)", () => {
	const FILLED_COLUMNS = [
		{
			key: "state_icon",
			label_key: "app.test.fields.state_icon",
			type: "badge",
			order: 2,
			icon: "shield",
			header_label_hidden: true,
			badge: {
				icon_filled: true,
				values: {
					active: { color: "emerald-500", icon: "shield-check" },
				},
			},
		},
	];
	it("9. icon_filled: fill currentColor nel colore del token + stroke bianco", async () => {
		const { container } = mountTable(FILLED_COLUMNS, [
			{ uuid: "r1", state_icon: "active" },
		]);
		const cell = cellOf(container, 0, "app.test.fields.state_icon");
		await waitFor(() => {
			expect(cell.querySelector("svg"), "l'icona filled deve esserci").toBeTruthy();
		});
		const svg = cell.querySelector("svg")!;
		expect(svg.getAttribute("fill"), "il fill e' currentColor (eredita il colore del token)").toBe("currentColor");
		const style = svg.getAttribute("style") ?? "";
		expect(style, "lo stroke e' bianco — il contrario di tutto-colorato").toMatch(/stroke:\s*(white|#fff|#ffffff|rgb\(255,\s*255,\s*255\))/i);
		expect(style, "il colore del token resta il fill").toMatch(/color:/);
	});
});

describe("breadcrumb explorer — path stile Unix, colore info", () => {
	function mountBreadcrumb(prefix: string) {
		return render(ExplorerBreadcrumb, {
			props: {
				service: "avalon",
				nav_mode: "disk",
				current_prefix: prefix,
			},
		});
	}

	it("5+6+7. root: slash iniziale, icona + label, trailing slash sempre", async () => {
		const { container } = mountBreadcrumb("");
		const list = container.querySelector("ol");
		expect(list, "la lista breadcrumb esiste").toBeTruthy();
		const items = Array.from(list!.querySelectorAll("li"));
		const first = items[0];
		expect(first?.textContent?.trim(), "il primo elemento e' la slash iniziale").toBe("/");
		// icona nel segmento radice (DynamicIcon risolve asincrono)
		await waitFor(() => {
			expect(list!.querySelectorAll("svg").length, "l'icona della root e' presente").toBeGreaterThan(0);
		});
		// trailing slash: l'ultimo li e' una slash
		const last = items[items.length - 1];
		expect(last?.textContent?.trim(), "la trailing slash c'e' sempre").toBe("/");
	});

	it("7b. in profondita': segmenti separati da slash e trailing slash finale", () => {
		const { container } = mountBreadcrumb("documenti/lavoro/");
		const list = container.querySelector("ol")!;
		const items = Array.from(list.querySelectorAll("li"));
		const texts = items.map((li) => li.textContent?.trim() ?? "");
		expect(texts[0]).toBe("/");
		expect(texts.some((t) => t === "documenti"), "il segmento documenti c'e'").toBe(true);
		expect(texts.some((t) => t === "lavoro"), "il segmento lavoro c'e'").toBe(true);
		expect(texts[texts.length - 1], "slash finale anche in profondita'").toBe("/");
		// i separatori intermedi sono slash testuali
		const slashCount = texts.filter((t) => t === "/").length;
		expect(slashCount, "leading + separatori + trailing sono tutte slash").toBeGreaterThanOrEqual(4);
	});

	it("8. il colore e' nero pieno foreground — info illeggibile (user re-ratifica 2026-12-28)", () => {
		const { container } = mountBreadcrumb("");
		const list = container.querySelector("ol")!;
		const cls = list.getAttribute("class") ?? "";
		expect(cls, "la lista NON e' muted").not.toMatch(/text-muted-foreground/);
		expect(cls, "la lista NON e' piu' info — il blu non si leggeva").not.toMatch(/text-info/);
		expect(cls, "la lista e' foreground (nero pieno)").toMatch(/text-foreground/);
	});
});
