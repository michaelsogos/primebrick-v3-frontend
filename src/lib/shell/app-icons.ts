/**
 * Icon identity for the app root level — the single name consumed by every
 * surface that renders an app row (launcher apps column, breadcrumb root
 * segment). DynamicIcon resolves it through the same registry as module
 * (`service_registry.icon`) and nav (`nav[].icon`) icons.
 */
export const APP_ROOT_ICON = 'layers';

/**
 * Fixed trigger icon of the app launcher — the custom folder-box glyph
 * authored in @primebrick/ui CUSTOM_ICONS. End-user contract: the selector
 * icon is stable identity, never derived from the selected L2 nav group.
 */
export const APP_LAUNCHER_TRIGGER_ICON = 'folder-box';
