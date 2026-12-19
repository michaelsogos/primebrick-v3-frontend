# Devin Rule: Divider Standard

> Canonical body of `.devin/rules/divider-standard.md` — the rule file is a pointer to this page.

## Trigger
- Applies whenever an AI agent renders any visual separator between UI
  elements: toolbar clusters, top bar zones, sidebar sections, panel rows,
  menu sections.

## Golden Rule
**The ONLY legal divider is the `Divider` component from `@primebrick/ui`.**
Never `<hr>`, never divider-shaped divs (`h-px`/`w-px` with flat `bg-*`),
never `Separator` primitives outside component internals.

## Contract
- Baseline anatomy: 1px gradient line — the ELT toolbar first-row divider.
- `tone` unspecified IS `primary` (sky→indigo, 50%). Tones are a closed set:
  primary/destructive/warning/info/success/muted — same color pairs as the
  border-gradient family shared with buttons and bordered dialogs.
- **Semantic tone law (ratified 2026-12-07)**: `primary` is for structural
  chrome — toolbars, the topbar, and the collapsed rail acting as a vertical
  toolbar. `muted` is for overlay surfaces — menus, dropdowns, panels,
  dialogs. Never choose the tone by surface shape alone: what matters is
  chrome-vs-overlay semantics.
- `muted` anatomy: zinc-300 → zinc-600 at 50% — the greyscale of the primary
  gradient, spread wide enough to read the direction.
- Dropdown-menu inset: menu separators carry `mx-2` so their edges align
  exactly with the option rows' `px-2` content padding. This inset is the
  dropdown-menu surface anatomy, applied centrally inside the
  `dropdown-menu-separator` primitive — it is NOT the component default.
- Horizontal dividers never carry a width class: a block element fills the
  parent width net of margins by construction. `w-full` + horizontal margins
  does not compose (width:100% ignores the margins and overflows).
- Full anatomy/props/architecture: `primebrick-v3-ui/docs/dev-guide/divider.mdx`.

## Enforcement
- `raw-divider` standards rule (`primebrick-v3-sdk/tools/check-standards.ts`,
  activated in `.devin/check-standards.json`) bans `<hr>` elements and
  divider-shaped flat elements (thin `h-px`/`w-px` with flat `bg-border`-family
  backgrounds). It runs in predev/prebuild — violations fail the build.
  Legitimate non-divider thin lines (structural spines like the timeline,
  interactive handles like the resizable grip) carry an explicit
  `standards-exempt` with reason — in svelte markup use the HTML-comment form
  `<!-- standards-exempt: raw-divider — <reason> -->`.
- E2E visual contract: `src/e2e/divider-standard.spec.ts` — chrome dividers
  render a `linear-gradient` computed background, never a flat color.
