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
