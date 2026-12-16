import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";

/**
 * Lane A — the entity-backed `options_source` shape in the STANDARD form
 * dispatcher: the end-user contract, component-level (no production
 * consumer exists yet — cerebellum lives in the custom console only, so
 * this spec is the maximal truthful surface: the REAL dispatcher
 * component, real user interactions, real vendored engine cache).
 *
 * The contract — the dev declares, the platform auto-wires:
 *
 *   1. a column authored `options_source:{entity, value_field}` renders a
 *      ComboSelect picker — NEVER a free-text input (today it degrades
 *      silently: the closed-posture dispatcher matches string literals
 *      only, the object shape falls through to 'text');
 *   2. the picker's options are the DISTINCT values of the source
 *      entity's `value_field` column, first-occurrence order;
 *   3. `depends_on.filter_field` cascades apply exactly like every other
 *      dependent field: visible-but-disabled until the pivot carries a
 *      value (discoverability — the user sees the field exists);
 *   4. once the pivot carries a value, the options are EXACTLY the
 *      distinct values scoped to rows matching the pivot;
 *   5. changing the pivot RESETS the dependent's value (a stale
 *      dependent value is a silent integrity leak).
 *
 * The source rows are seeded into the vendored globalThis rows cache —
 * the same cache the engine and the sheet use: no fetch mocking, the
 * test rides the real cache contract.
 */

vi.mock("$lib/i18n", () => ({
  t: { subscribe: (fn: (v: (k: string) => string) => void) => { fn((k: string) => k); return () => {}; } },
  dict: { subscribe: (fn: (v: Record<string, unknown>) => void) => { fn({}); return () => {}; } },
  getDictKeys: () => [],
}));

import FormFieldDispatcher from "$lib/entity-form/FormFieldDispatcher.svelte";

// ── fixtures — the ai_model catalog shape, minimal and honest ──
const CATALOG_ROWS = [
  { model_id: "llama", dtype: "fp16", name: "Llama fp16" },
  { model_id: "llama", dtype: "q4f16", name: "Llama q4f16" },
  { model_id: "qwen", dtype: "q4", name: "Qwen q4" },
  { model_id: "qwen", dtype: "q4f16", name: "Qwen q4f16" },
  { model_id: "granite", dtype: "q4f16", name: "Granite q4f16" },
  // single-variant model — the auto-select-single fixture: exactly one
  // dtype exists for it in the whole catalog.
  { model_id: "gemma", dtype: "int8", name: "Gemma int8" },
];

const ROWS_CACHE_KEY = "__pbVocabRowsCache__";

beforeAll(() => {
  // Seed the vendored cache — `service/entity` key shape, rows slot
  // populated: `fetchVocabRows` resolves from cache and never fetches.
  const g = globalThis as Record<string, unknown>;
  if (!(g[ROWS_CACHE_KEY] instanceof Map)) g[ROWS_CACHE_KEY] = new Map();
  (g[ROWS_CACHE_KEY] as Map<string, unknown>).set("ai/ai_model", { rows: CATALOG_ROWS });
});

const MODEL_COLUMN = {
  key: "model_id",
  type: "text",
  label_key: "app.test.model_id",
  order: 0,
  options_source: { entity: "ai_model", value_field: "model_id" },
} as never;

const DTYPE_COLUMN = {
  key: "dtype",
  type: "text",
  label_key: "app.test.dtype",
  order: 1,
  options_source: { entity: "ai_model", value_field: "dtype" },
  depends_on: { field: "model_id", filter_field: "model_id" },
} as never;

const COLUMNS = new Map<string, never>([
  ["model_id", MODEL_COLUMN],
  ["dtype", DTYPE_COLUMN],
]) as never;

function popoverOptions(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-slot="command-item"]')).map((el) =>
    (el.textContent ?? "").trim(),
  );
}

async function openPickerAndReadOptions(container: HTMLElement): Promise<string[]> {
  const trigger = container.querySelector('[role="combobox"]');
  expect(trigger, "the field must render a combobox trigger — never a free-text input").not.toBeNull();
  await fireEvent.click(trigger!);
  await vi.waitFor(() => {
    expect(document.querySelectorAll('[data-slot="command-item"]').length).toBeGreaterThan(0);
  });
  return popoverOptions();
}

describe("FormFieldDispatcher — entity-backed options_source (lane A contract)", () => {
  it("renders a ComboSelect picker for an entity-backed column — never a free-text input", async () => {
    const { container } = render(FormFieldDispatcher, {
      props: {
        column: MODEL_COLUMN,
        surface: "form",
        value: "",
        record: {},
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    await vi.waitFor(() => {
      expect(container.querySelector('[role="combobox"]')).not.toBeNull();
    });
    // the degrade-clause: a text input in its place is the silent-lie
    // failure this lane exists to kill.
    expect(container.querySelector('input[type="text"]')).toBeNull();
  });

  it("options are the DISTINCT source-column values, first-occurrence order", async () => {
    const { container } = render(FormFieldDispatcher, {
      props: {
        column: MODEL_COLUMN,
        surface: "form",
        value: "",
        record: {},
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    const options = await openPickerAndReadOptions(container);
    expect(options).toEqual(["llama", "qwen", "granite", "gemma"]);
  });

  it("the dependent picker is visible-but-DISABLED while the pivot carries no value", async () => {
    const { container } = render(FormFieldDispatcher, {
      props: {
        column: DTYPE_COLUMN,
        surface: "form",
        value: "",
        record: { model_id: "" },
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    await vi.waitFor(() => {
      expect(container.querySelector('[role="combobox"]')).not.toBeNull();
    });
    const trigger = container.querySelector('[role="combobox"]')!;
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
  });

  it("once the pivot carries a value the dependent enables with EXACTLY the scoped options", async () => {
    const { container } = render(FormFieldDispatcher, {
      props: {
        column: DTYPE_COLUMN,
        surface: "form",
        value: "",
        record: { model_id: "llama" },
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    await vi.waitFor(() => {
      const trigger = container.querySelector('[role="combobox"]');
      expect(trigger).not.toBeNull();
      expect(trigger!.getAttribute("aria-disabled")).not.toBe("true");
    });
    const options = await openPickerAndReadOptions(container);
    expect(options).toEqual(["fp16", "q4f16"]);
  });

  it("a pivot change RESETS the dependent value — stale picks never survive", async () => {
    const rendered = render(FormFieldDispatcher, {
      props: {
        column: DTYPE_COLUMN,
        surface: "form",
        value: "q4f16",
        record: { model_id: "llama" },
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    // sharpness — the picked value must be VISIBLE before the switch,
    // or a never-working reset would pass vacuously.
    await vi.waitFor(() => {
      const trigger = rendered.container.querySelector('[role="combobox"]');
      expect(trigger, "the dependent must render a combobox").not.toBeNull();
      expect((trigger!.textContent ?? "").trim()).toContain("q4f16");
    });
    // pivot switch llama → qwen: q4f16 IS valid for qwen too — the reset
    // is unconditional by contract (the wipe cares about the pivot
    // changing, never about the value staying valid).
    await rendered.rerender({
      column: DTYPE_COLUMN,
      surface: "form",
      value: "q4f16",
      record: { model_id: "qwen" },
      columns: COLUMNS,
      service: "ai",
    });
    await vi.waitFor(() => {
      const trigger = rendered.container.querySelector('[role="combobox"]');
      expect(trigger).not.toBeNull();
      expect((trigger!.textContent ?? "").trim()).not.toContain("q4f16");
    });
  });

  // ── lane C — auto-select-single, the governed arch-wide semantic:
  //    when the pivot scope leaves EXACTLY ONE option, the dependent
  //    value converges to it with zero popover interaction. ──

  it("auto-select-single: a pivot scoping to exactly one dtype converges the value with no popover interaction", async () => {
    const { container } = render(FormFieldDispatcher, {
      props: {
        column: DTYPE_COLUMN,
        surface: "form",
        value: "",
        record: { model_id: "gemma" },
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    await vi.waitFor(() => {
      const trigger = container.querySelector('[role="combobox"]');
      expect(trigger).not.toBeNull();
      expect((trigger!.textContent ?? "").trim()).toContain("int8");
    });
  });

  it("auto-select composes after the reset: switching pivot onto a single-variant model refills the only possible value", async () => {
    const rendered = render(FormFieldDispatcher, {
      props: {
        column: DTYPE_COLUMN,
        surface: "form",
        value: "fp16",
        record: { model_id: "llama" },
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    await rendered.rerender({
      column: DTYPE_COLUMN,
      surface: "form",
      value: "fp16",
      record: { model_id: "gemma" },
      columns: COLUMNS,
      service: "ai",
    });
    await vi.waitFor(() => {
      const trigger = rendered.container.querySelector('[role="combobox"]');
      expect(trigger).not.toBeNull();
      const text = (trigger!.textContent ?? "").trim();
      expect(text).toContain("int8");
      expect(text).not.toContain("fp16");
    });
  });

  it("multi-option scopes never auto-select — the pick stays a deliberate user choice", async () => {
    const { container } = render(FormFieldDispatcher, {
      props: {
        column: DTYPE_COLUMN,
        surface: "form",
        value: "",
        record: { model_id: "llama" },
        columns: COLUMNS,
        service: "ai",
      },
      target: document.body,
    });
    // give the derivation a chance to (wrongly) converge — llama scopes
    // to fp16+q4f16, so the trigger must stay empty forever.
    await new Promise((r) => setTimeout(r, 300));
    const trigger = container.querySelector('[role="combobox"]');
    expect(trigger).not.toBeNull();
    const text = (trigger!.textContent ?? "").trim();
    expect(text.includes("fp16") || text.includes("q4f16")).toBe(false);
  });
});
