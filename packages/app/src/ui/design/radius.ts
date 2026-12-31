// Corner radii: the only file in packages/app/src that holds a radius number (scripts/radius.test.mjs checks it).
//
// Every radius is a theme token, `radius-<name>` (`buildThemeTokens` writes them, theme.json is generated from them), and a
// class names it: `rounded-(--radius-control)`, `rounded-t-(--radius-container)`, `md:rounded-(--radius-small)`.
// NSH follows a changed token while the app runs (`setTheme`), so one number here moves every use; the classes are
// literal strings, so `nsh build` still checks their names. Inline styles read `token("radius-control")`.
// Change a number here, then `bun src/ui/appearance/generate-theme-json.ts` (the check test fails until you do).
//
// The rule (the owner, 2026-12-16): no full-round class; round controls and pills 8; containers 12; nothing above 12.
// Pure: no imports, so theme.ts (and bun, which writes theme.json) can load it.

/** No radius above this: anything bigger is 12. */
export const RADIUS_MAX = 12;

export const RADIUS = {
  // The roles: where the rule applies.
  /** Buttons, inputs, pills, chips, hover rows, toggles and the composer box. */
  control: 8,
  /** Cards, dialogs, sheets (their top corners), toasts, tooltips, callouts and the settings group box. */
  container: 12,
  /** The window's panes (app/layout/panes.ts): the sidebar, the main column, the side panel. */
  pane: 10,
  /** Menu rows, tabs, attachment pills, tool tiles and small buttons and chips. */
  small: 6,
  /** The desktop Stop button: a 30 pt square a little rounder than a control. Fold it into `control` to drop the 2 pt. */
  stop: 10,
  /** Ends that must stay fully round: dots, rings, bars, thumbs and badges up to 16 pt. Keep it at half the biggest of them. */
  round: 8,

  // Legacy: radii the rule would change, kept as they were so that nothing moves. Each is one lever: change its number
  // (or point its sites at a role) when the owner decides. The count of their uses may only go down (radius.test.mjs).
  /** Marks 2 pt wide: bars, skeleton blocks, the TLS box and the tab's close slot. Fold to `small`. */
  "legacy-2": 2,
  /** Bars (the sheet handle, the usage meter) and the task checkbox. Fold to `round`. */
  "legacy-3": 3,
  /** The checkbox, keyboard badge and skeleton blocks. Fold to `small`. */
  "legacy-4": 4,
  /** Inline code chips and the message bubble's tail corner. Fold to `small`. */
  "legacy-5": 5,
  /** The work rows and the timeline's hover pills. Fold to `control`. */
  "legacy-7": 7,
  /** Popovers, menus, panels, cards and boxes drawn at 8. Fold to `container`. */
  "legacy-8": 8,
  /** Pointer buttons and the sidebar's session rows and usage pin. Fold to `control`. */
  "legacy-9": 9,
  /** Attachment frames, notifications, the work card and the error box. Fold to `container`. */
  "legacy-10": 10,
  /** The boxed sections: code block, tool details, the answered question. Fold to `container`. */
  "legacy-11": 11,
  /** The dropdown triggers (button-shaped, drawn at 12). Fold to `control`. */
  "legacy-12": 12,
} as const satisfies Record<string, number>;

export type RadiusName = keyof typeof RADIUS;

/** The names of the legacy radii. */
export const LEGACY_RADIUS_NAMES = (Object.keys(RADIUS) as RadiusName[]).filter((name) => name.startsWith("legacy-"));

/** A circle's radius: half its size. Geometry of a dot drawn at a computed size, not a design radius. */
export function circleRadius(size: number): number {
  return size / 2;
}

/** A radius's class for a corner (`side`: `t`, `r`, `b`, `l`, `tl`, `tr`, `br`, `bl`) or the whole box: `rounded-(--radius-control)`. */
export function radiusClass(name: RadiusName, side = ""): string {
  return `rounded${side ? `-${side}` : ""}-(--radius-${name})`;
}

/** The theme's radius tokens, `radius-<name>` in points. */
export function radiusTokens(): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const [name, value] of Object.entries(RADIUS)) tokens[`radius-${name}`] = `${value}px`;
  return tokens;
}
