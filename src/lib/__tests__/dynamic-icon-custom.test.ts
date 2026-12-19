import { describe, it, expect } from "vitest";
import { render, waitFor } from "@testing-library/svelte";
import { DynamicIcon } from "@primebrick/ui";

// CUSTOM_ICONS resolution: authored lucide-vocabulary glyphs (e.g.
// trash-arrow-up) resolve synchronously through DynamicIcon before the
// lucide glob — every restore surface (bulk CTA, row/card actions, state
// renderer, preview panel) renders this ONE glyph instead of the retired
// two-icon Trash+ArrowUpFromLine compound.
const TRASH_RESTORE_PATHS = [
  "M11 12v4h4",
  "M12 20a5 5 0 0 0 9-3 4.5 4.5 0 0 0-4.5-4.5 4.82 4.82 0 0 0-3.41 1.41L11 16",
  "M19 6v3",
  "M3 6h18",
  "M5 6v14a2 2 0 0 0 2 2h1.5",
  "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
];

// table-dictionary — the dict-kind default route icon (DEFAULT_ROUTE_ICONS
// emits it for every dict route without an authored icon; nav leaves
// inherit it). Authored glyph: maintainer studio proposal, integer column
// split at x=9 — decisively separated from plain-table x=12.
const TABLE_DICTIONARY_PATHS = ["M9 3v18", "M3 9h18", "M3 15h18"];

// folder-box — authored bottom-right composite: exact folder-clock interruption
// + scan/file cube donor translated (+5,+4.5). These are the same baked path
// tuples mirrored in the upstream Lucide contribution payload.
const FOLDER_BOX_PATHS = [
  "M7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2",
  "M12.264 13.752 17 16.5l4.737-2.748",
  "M12.995 13.014a2 2 0 0 0-.995 1.73v3.516a2 2 0 0 0 .996 1.73l3 1.74a2 2 0 0 0 2.008 0l3-1.74A2 2 0 0 0 22 18.26v-3.517a2 2 0 0 0-.995-1.73l-3-1.742a2 2 0 0 0-1.892-.064z",
  "M17 16.5V22",
];

describe("DynamicIcon — CUSTOM_ICONS (trash-arrow-up)", () => {
  it("renders the authored glyph with the lucide chrome contract", async () => {
    const { container } = render(DynamicIcon, { props: { name: "trash-arrow-up", size: 14 } });
    await waitFor(() => expect(container.querySelector("svg")).toBeInTheDocument());
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("width", "14");
    expect(svg).toHaveAttribute("stroke", "currentColor");
    expect(svg).toHaveAttribute("stroke-width", "2");
    expect([...svg.querySelectorAll("path")].map((p) => p.getAttribute("d"))).toEqual(TRASH_RESTORE_PATHS);
  });

  it("inherits host color classes (warning restore surfaces)", async () => {
    const { container } = render(DynamicIcon, { props: { name: "trash-arrow-up", class: "size-4 text-warning/70" } });
    await waitFor(() => expect(container.querySelector("svg")).toBeInTheDocument());
    expect(container.querySelector("svg")!.getAttribute("class")).toContain("text-warning/70");
  });
});


describe("DynamicIcon — CUSTOM_ICONS (table-dictionary)", () => {
  it("renders the authored glyph — divider path + rect + two row lines", async () => {
    const { container } = render(DynamicIcon, { props: { name: "table-dictionary", size: 16 } });
    await waitFor(() => expect(container.querySelector("svg")).toBeInTheDocument());
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("width", "16");
    expect(svg).toHaveAttribute("stroke", "currentColor");
    expect([...svg.querySelectorAll("path")].map((p) => p.getAttribute("d"))).toEqual(TABLE_DICTIONARY_PATHS);
    const rect = svg.querySelector("rect")!;
    expect(rect).toHaveAttribute("width", "18");
    expect(rect).toHaveAttribute("x", "3");
    expect(rect).toHaveAttribute("rx", "2");
  });
});

describe("DynamicIcon — CUSTOM_ICONS (folder-box)", () => {
  it("renders the approved BR100S authored glyph with the lucide chrome contract", async () => {
    const { container } = render(DynamicIcon, { props: { name: "folder-box", size: 24 } });
    await waitFor(() => expect(container.querySelector("svg")).toBeInTheDocument());
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("width", "24");
    expect(svg).toHaveAttribute("stroke", "currentColor");
    expect(svg).toHaveAttribute("stroke-width", "2");
    expect(svg).toHaveAttribute("stroke-linecap", "round");
    expect(svg).toHaveAttribute("stroke-linejoin", "round");
    expect([...svg.querySelectorAll("path")].map((p) => p.getAttribute("d"))).toEqual(FOLDER_BOX_PATHS);
  });
});

