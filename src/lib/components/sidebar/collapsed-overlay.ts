/**
 * Collapsed-sidebar overlay geometry — single source of truth for nav/org/app
 * overlays that must read as the expanded sidebar rendered over the icon rail.
 *
 * Derivation (all values measured against the sidebar primitives):
 * - rail width is 3rem = 48px (`SIDEBAR_WIDTH_ICON` in ui/sidebar/constants);
 *   group padding `p-2` places the collapsed 32px menu button at rail x 8..40.
 * - `side="right"` anchors the popover border-box left edge at the trigger
 *   right edge (rail x=40). SIDE_OFFSET −41 puts the border-box at x=−1, so the
 *   popover *content* box — after the shared panel's own 1px border — starts
 *   exactly at rail x=0, the same x the expanded sidebar content column has.
 * - Inside, the container mirrors the expanded anatomy (`p-2` + menu-button
 *   `px-2`): the repeated icon center lands at rail x=24, identical to the
 *   collapsed rail icon center (8 + 8 + 8). No visual horizontal drift by
 *   construction, not by measurement tweaking.
 * - ALIGN_OFFSET −9 compensates the panel border-top (1px) + container
 *   padding-top (8px): with `align="start"` the repeated row top lands exactly
 *   on the trigger row top. Zero vertical drift, border included.
 */
export const COLLAPSED_OVERLAY_SIDE_OFFSET = -41;
export const COLLAPSED_OVERLAY_ALIGN_OFFSET = -9;
export const COLLAPSED_OVERLAY_WIDTH_CLASS = 'w-64';

/**
 * Zero-drift is an end-user contract: the overlay replaces the rail content
 * visually, so the shared surface enter-animation (fade/zoom/slide) would move
 * the repeated icon while opening — that movement IS the drift the user
 * forbids. Suppression is therefore a governed UX decision centralized here,
 * not a per-instance hack. If the shared surface ever grows a governed
 * non-animated variant upstream (@primebrick/ui), this constant goes away.
 */
export const COLLAPSED_OVERLAY_STYLE = 'animation: none';

/**
 * The overlay replicates the expanded sidebar column, which is itself flush
 * with (and clipped by) the viewport edge. floating-ui's shift middleware
 * would otherwise clamp the panel inside the viewport whenever perfect
 * tile-over-tile alignment requires a negative top position (first rail
 * rows). Allowing top clipping reproduces exactly what the expanded sidebar
 * looks like; bottom collision protection stays intact.
 */
/**
 * Org-selector-specific horizontal compensation. The rail trigger tile sits
 * 8.8px from the rail edge (group p-2 = 8px plus the MenuButton internal
 * subpixel inset), while the replicated overlay anatomy places the tile 8px
 * from the panel edge. The panel border is clipped offscreen anyway, so the
 * extra -1px keeps tile-over-tile continuity exact without affecting any
 * visible panel chrome.
 */
/**
 * Org-selector vertical alignment. The org trigger is the first rail row, so
 * a panel-top-above-anchor alignment would require a negative panel position
 * and floating-ui clamps it at the viewport edge. The first overlay item is
 * therefore flush-anatomy at the panel top (py-0 row) — exactly how the
 * row sits in the rail column — while the panel keeps the STANDARD uniform
 * padding (arch law: no special padding, compensation lives here):
 * inset above the tile = border 1px + panel padding 4px + row padding 6px ⇒ compensation -11 (same derivation as the profile overlay — the uniform-rhythm rows converge to one anatomy).
 */
export const COLLAPSED_ORG_ALIGN_OFFSET = -11;

export const COLLAPSED_ORG_SIDE_OFFSET = COLLAPSED_OVERLAY_SIDE_OFFSET;

/**
 * Profile-overlay vertical compensation for bottom alignment. The identity
 * row uses the same py-1.5 rhythm as every other row (symmetric padding) with
 * self-end), so the only inset below the hexagon is the panel border.
 * Measured direction: for align=end a negative alignOffset moves the panel
 * DOWN toward exact hexagon-bottom alignment — empirically verified against
 * the rail hexagon center drift in nav-sidebar-collapsed-overlay.spec.ts.
 */
export const COLLAPSED_PROFILE_ALIGN_OFFSET = -11;

export const COLLAPSED_OVERLAY_COLLISION_PADDING = { top: -8 } as const;
