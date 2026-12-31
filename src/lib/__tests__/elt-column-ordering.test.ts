/**
 * SPEC — E2 column ordering contract (drivex lane, slice 1).
 *
 * End-user truth encoded (docs/ai/entity-meta-schema.md:41-46):
 * "`order` is explicit per column — array position MUST NOT matter."
 * The canonical table renders sticky → normal → audited groups, each
 * sorted by the meta-declared `order` — regardless of the array order
 * the producer feeds in.
 *
 * Production defect encoded: fixed columns showed Nome before UUID
 * because the intake was a raw pass-through and intra-group order
 * followed the producer's array, not the meta `order`.
 *
 * Harness shape: the component tree under test is 100% real (header row,
 * body, cell renderers). The mocks below cut SERVICE boundaries that are
 * irrelevant to column ordering and are server-backed in the browser:
 * sheet/dialog manager, shell module census, docs context, module
 * translation loading, and the streamdown markdown renderer pulled in
 * transitively by the @primebrick/ui barrel (never instantiated here —
 * it drags katex css into node's raw loader otherwise).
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
		open: false,
		panelId: null,
		props: null,
		secondary: null,
		side: "right",
		contentClass: "p-0",
		keepMountedState: false,
		modal: true,
		expanded: false,
		mountNonce: 0,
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

vi.mock("$lib/i18n/use-module-translations.svelte", () => ({
	loadModuleTranslations: () => Promise.resolve(),
	loadPublicTranslations: () => Promise.resolve(),
	loadTranslationsByKeys: () => Promise.resolve(),
	useModuleTranslations: () => ({ stop: () => {} }),
}));

import { render } from "@testing-library/svelte";
import EltTestHarness from "./elt-test-harness.svelte";


type Col = {
	key: string;
	label_key: string;
	type: string;
	order?: number;
	sticky?: boolean;
	audited?: boolean;
};

const col = (
	key: string,
	order: number,
	flags: { sticky?: boolean; audited?: boolean } = {},
): Col => ({
	key,
	label_key: `app.test.fields.${key}`,
	type: "text",
	order,
	...flags,
});

// The meta-declared truth: uuid first sticky (-1), name second sticky (0),
// normals by order, audited tail by order.
const META_ORDER = {
	uuid: col("uuid", -1, { sticky: true }),
	name: col("name", 0, { sticky: true }),
	email: col("email", 1),
	status: col("status", 2),
	created_at: col("created_at", 90, { audited: true }),
	updated_at: col("updated_at", 91, { audited: true }),
};

const EXPECTED = ["uuid", "name", "email", "status", "created_at", "updated_at"];

function headerOrder(container: HTMLElement): string[] {
	const heads = Array.from(container.querySelectorAll("th"));
	const order: string[] = [];
	for (const th of heads) {
		for (const key of Object.keys(META_ORDER)) {
			if (th.textContent?.includes(`app.test.fields.${key}`)) {
				order.push(key);
				break;
			}
		}
	}
	return order;
}

function mountWith(columns: Col[]) {
	const allKeys = columns.map((c) => c.key);
	return render(EltTestHarness, {
		props: {
			tableProps: {
			uid: "uuid",
			entity: "test_entity",
			translationKey: "test",
			columns: columns as never,
			rows: [
				{
					uuid: "row-1",
					name: "alpha",
					email: "a@b.c",
					status: "ok",
					created_at: null,
					updated_at: null,
				},
			] as never,
			total: 1,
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

describe("EntityListTable — column ordering contract", () => {
	it("renders headers in meta order even when the array arrives scrambled", () => {
		// Producer feeds scrambled array order — sticky inverted, normals
		// inverted, audited inverted. Array position MUST NOT matter.
		const scrambled = [
			META_ORDER.status,
			META_ORDER.updated_at,
			META_ORDER.name,
			META_ORDER.created_at,
			META_ORDER.email,
			META_ORDER.uuid,
		];
		const { container } = mountWith(scrambled);
		expect(headerOrder(container)).toEqual(EXPECTED);
	});

	it("is idempotent for producers already feeding meta order", () => {
		const ordered = [
			META_ORDER.uuid,
			META_ORDER.name,
			META_ORDER.email,
			META_ORDER.status,
			META_ORDER.created_at,
			META_ORDER.updated_at,
		];
		const { container } = mountWith(ordered);
		expect(headerOrder(container)).toEqual(EXPECTED);
	});
});
