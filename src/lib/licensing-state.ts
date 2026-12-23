import type { LicensingSummary } from '$lib/api-types';

/** Presentation-only mapping for the registry licensing wire state. */
export function licensingStateKey(licensing: LicensingSummary | null | undefined): string | null {
  if (!licensing) return 'app.licensing.state.no_data';
  switch (licensing.state) {
    case 'compliant':
      return 'app.licensing.state.compliant';
    case 'compliant-with-obligations':
      return 'app.licensing.state.compliant_with_obligations';
    case 'violations':
      return 'app.licensing.state.violations';
    case 'undeclared':
      return 'app.licensing.state.undeclared';
    case 'invalid-declaration':
      return 'app.licensing.state.invalid_declaration';
    default:
      return null;
  }
}

/** Human label for the wire state — unknown future states stay raw, never hidden. */
export function licensingStateLabel(
  licensing: LicensingSummary | null | undefined,
  translate: (key: string) => string,
): string {
  const key = licensingStateKey(licensing);
  if (key) return translate(key);
  return licensing?.state ?? '';
}

export function licensingBadgeClass(licensing: LicensingSummary | null | undefined): string {
  if (!licensing) return 'border-border/60 bg-muted/30 text-muted-foreground';
  switch (licensing.state) {
    case 'compliant':
      return 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'compliant-with-obligations':
      return 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'violations':
    case 'invalid-declaration':
      return 'border-red-500/25 bg-red-500/10 text-red-700 dark:text-red-300';
    case 'undeclared':
    default:
      return 'border-border/60 bg-muted/30 text-muted-foreground';
  }
}
