// Corner radii: the only file in packages/app/src that holds a radius number (scripts/radius.test.mjs checks it).
//
// Every radius is a theme token, `radius-<name>` (`buildThemeTokens` writes them, theme.json is generated from them), and a
// class names it: `rounded-(--radius-button)`, `rounded-t-(--radius-dialog)`, `md:rounded-(--radius-row-6)`.
// NSH follows a changed token while the app runs (`setTheme`), so Settings › Appearance › Corners moves every use; the classes
// are literal strings, so `nsh build` still checks their names. Inline styles read `token("radius-button")`.
// Change a number here, then `bun src/ui/appearance/generate-theme-json.ts` (the check test fails until you do).
//
// The rule (the owner, 2026-12-16): no full-round class, and nothing above 12 in Default. The other styles the owner chose
// from drawings on 2027-01-01, and they may go above it.
// Pure: no imports, so theme.ts (and bun, which writes theme.json) can load it.

/** No radius of Default is above this. */
export const RADIUS_MAX = 12;

/**
 * Default's radii. A name is the part of the app the corner belongs to, so a corner style can move that part alone. A
 * number after it (`card-8`) is a second size Default gives the same part; every other style draws both alike. New code takes
 * the plain name: the uses of numbered ones may only go down (radius.test.mjs).
 */
export const RADIUS = {
  /** The window's panes (app/layout/panes.ts): the sidebar, the main column, the side panel, Work. */
  pane: 10,
  /** Dialogs, panels over the window and a sheet's top corners. */
  dialog: 12,
  "dialog-8": 8,
  /** Menus, popovers, hover cards, tooltips and toasts. */
  menu: 8,
  "menu-12": 12,
  /** Cards, group boxes, callouts and attachment frames. */
  card: 12,
  "card-10": 10,
  "card-8": 8,
  "card-6": 6,
  /** Code blocks, tool output, tables and images in a chat. */
  well: 11,
  "well-10": 10,
  "well-8": 8,
  "well-6": 6,
  /** The message box. */
  composer: 8,
  /** Your own messages. */
  bubble: 12,
  "bubble-6": 6,
  /** Buttons, fields, dropdown triggers and the pills you press. */
  button: 8,
  "button-12": 12,
  /** The desktop Stop button, a 30 pt square. */
  "button-10": 10,
  "button-9": 9,
  "button-6": 6,
  /** Rows of a list or a menu, tabs, and what shows behind them on hover. */
  row: 8,
  "row-12": 12,
  "row-10": 10,
  "row-9": 9,
  "row-7": 7,
  "row-6": 6,
  /** Badges, status pills, avatars, keycaps and inline code. */
  chip: 8,
  "chip-7": 7,
  "chip-6": 6,
  "chip-5": 5,
  "chip-4": 4,

  // Marks: the same in every style, for their shape says what they are.
  /** Ends that stay fully round: dots, rings, bars, thumbs, switches and badges up to 16 pt. Half the biggest of them. */
  round: 8,
  /** Bars and boxes 2 pt round: skeleton blocks, the TLS box, a tab's close slot. */
  "mark-2": 2,
  /** The sheet handle, the usage meter and the task checkbox. */
  "mark-3": 3,
  /** The checkbox and a skeleton's icon. */
  "mark-4": 4,
  /** The tail corner of your own message. */
  "mark-5": 5,
} as const satisfies Record<string, number>;

export type RadiusName = keyof typeof RADIUS;

/** The parts a corner style gives a radius. */
export const RADIUS_PARTS = ["pane", "dialog", "menu", "card", "well", "composer", "bubble", "button", "row", "chip"] as const satisfies readonly RadiusName[];
export type RadiusPart = (typeof RADIUS_PARTS)[number];

/** Settings › Appearance › Corners, in menu order. Default has no radii of its own: it is `RADIUS`. */
export const CORNER_STYLES = [
  { id: "default", label: "Default", radii: null },
  // Each corner a step smaller than the one around it.
  { id: "nested", label: "Nested", radii: { pane: 16, dialog: 18, menu: 12, card: 14, well: 8, composer: 16, bubble: 14, button: 8, row: 8, chip: 6 } },
  { id: "sharp", label: "Sharp", radii: { pane: 4, dialog: 6, menu: 5, card: 4, well: 3, composer: 6, bubble: 6, button: 4, row: 4, chip: 3 } },
  { id: "round", label: "Round", radii: { pane: 22, dialog: 24, menu: 16, card: 18, well: 14, composer: 22, bubble: 20, button: 12, row: 12, chip: 10 } },
  // Buttons, badges and the message box fully round.
  { id: "pills", label: "Pills", radii: { pane: 12, dialog: 16, menu: 14, card: 14, well: 10, composer: 26, bubble: 20, button: 22, row: 12, chip: 22 } },
] as const satisfies readonly { id: string; label: string; radii: Record<RadiusPart, number> | null }[];

export type CornerStyle = (typeof CORNER_STYLES)[number]["id"];

/** A circle's radius: half its size. Geometry of a dot drawn at a computed size, not a design radius. */
export function circleRadius(size: number): number {
  return size / 2;
}

/** A radius's class for a corner (`side`: `t`, `r`, `b`, `l`, `tl`, `tr`, `br`, `bl`) or the whole box: `rounded-(--radius-button)`. */
export function radiusClass(name: RadiusName, side = ""): string {
  return `rounded${side ? `-${side}` : ""}-(--radius-${name})`;
}

/** The theme's radius tokens in a corner style, `radius-<name>` in points. */
export function radiusTokens(style: CornerStyle): Record<string, string> {
  const radii: Partial<Record<string, number>> = CORNER_STYLES.find((option) => option.id === style)?.radii ?? {};
  const tokens: Record<string, string> = {};
  for (const [name, value] of Object.entries(RADIUS)) tokens[`radius-${name}`] = `${radii[name.replace(/-\d+$/, "")] ?? value}px`;
  return tokens;
}