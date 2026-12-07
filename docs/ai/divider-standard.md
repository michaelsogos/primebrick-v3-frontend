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
- `muted` is reserved for menu-internal separators (grey gradient preserving
  the legacy flat-grey visual weight).
- Full anatomy/props/architecture: `primebrick-v3-ui/docs/dev-guide/divider.mdx`.

## Enforcement
- `raw-divider` standards rule (check-standards.ts) bans `<hr>` and
  divider-shaped flat elements — migration debt lives in the repo baseline,
  shrinking only.
- E2E visual contract: `src/e2e/divider-standard.spec.ts` — chrome dividers
  render a `linear-gradient` computed background, never a flat color.
