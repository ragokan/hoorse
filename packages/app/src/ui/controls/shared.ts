// Class fragments shared by the controls.

/** The global keyboard ring (`*:focus-visible { outline: 2px solid #2a9768; outline-offset: 2px }`). */
export const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2";

/** Joins class fragments, skipping empty ones. */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * The heights every button, field and segmented control is built from (`CONTROL_HEIGHTS`): `tight` is the mockup's
 * 30 pt `.btn` (a header's 28 pt icon buttons are `IconButton`'s own, `ICON_BUTTON_SIZING`).
 */
export const CONTROL_HEIGHTS = { tight: 30, compact: 32, field: 44 } as const;

/** Rows (`styles/density.ts`): see `density` in ../mobile/sizing.ts, which sizes them for touch and pointer. */