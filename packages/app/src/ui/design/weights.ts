// The one place text weights live: the weight tokens, the user's "Font weight" offset, and what the two resolve to.
// Every text weight in the app (UI, chat, Markdown, code, Editor, DiffView) comes from here; `weights.guard.test.ts`
// fails on a raw weight class or a numeric `fontWeight` anywhere else.
//
// NSH's `font-<name>` classes are build-time constants (nsh.json `tailwind.fontWeight`, `utilities.rs`), and
// `font-(number:--w)` / `font-[var(--w)]` do not resolve a weight, so a weight that follows a setting has to be a number
// resolved in JS: `font-[550]` in a class (`weightClass`) or `fontWeight: "550"` in a style (`weightValue`). Both read the
// offset signal, so they update the expressions that read them and nothing else. Read them in JSX or a closure.
// No text draws heavier than 600 (`MAX_TEXT_WEIGHT`): bold is the heaviest token, at every offset and in every font.
// Pure (no nsh import), so `bun` (theme.json generation) and the settings parser can use the constants.

/** The weight tokens (what `nsh.json` `tailwind.fontWeight` holds, kept equal by `weights.test.ts`). */
export const WEIGHT_BASE = {
  regular: 400,
  normal: 350,
  book: 450,
  medium: 500,
  semibold: 550,
  bold: 600,
} as const;
export type WeightName = keyof typeof WEIGHT_BASE;

/**
 * The code face's numbers for the weight tokens. Not `WEIGHT_BASE`'s: the code face is a static family (on the build Mac the
 * code stack drew Menlo, where 350 and 450 snap to a neighbouring face), so its weights keep the former numbers.
 */
export const CODE_WEIGHT_BASE = { normal: 400, book: 500, medium: 550, semibold: 600, bold: 600 } as const;
export type CodeWeightName = keyof typeof CODE_WEIGHT_BASE;

/** The settings' steps: the user's offset is one of these. */
export const WEIGHT_OFFSETS = [-100, -50, 0, 50, 100] as const;
export const MIN_FONT_WEIGHT_OFFSET = WEIGHT_OFFSETS[0];
export const MAX_FONT_WEIGHT_OFFSET = WEIGHT_OFFSETS[WEIGHT_OFFSETS.length - 1];
export const FONT_WEIGHT_OFFSET_STEP = 50;

/**
 * The effective weight's bounds. A token that an offset would take under 300 (normal, 350, at −100) is clamped to 300, the
 * thinnest weight that stays legible at 12–13 pt. Nothing draws over 600: bold (600) stays 600 at every offset, while lighter
 * text still gets heavier up to it. `weights.test.ts` pins both and walks every token, offset and face against the max.
 */
export const MIN_TEXT_WEIGHT = 300;
export const MAX_TEXT_WEIGHT = 600;

let readOffset: () => number = () => 0;

/** The appearance store binds the saved `fontWeightOffset` here (a read of its settings signal, so the readers below track it). */
export function bindWeightOffset(read: () => number): void {
  readOffset = read;
}

/** The user's offset now (tracked once the store is bound; 0 before). */
export function fontWeightOffset(): number {
  return readOffset();
}

/** A base weight at an offset, rounded and clamped to `MIN_TEXT_WEIGHT`..`MAX_TEXT_WEIGHT`. Pure. */
export function applyWeightOffset(base: number, offset: number): number {
  return Math.min(MAX_TEXT_WEIGHT, Math.max(MIN_TEXT_WEIGHT, Math.round(base + offset)));
}

/** A weight token's number at the user's offset (tracked), or a base number's. */
export function weightValue(base: WeightName | number): number {
  return applyWeightOffset(typeof base === "number" ? base : WEIGHT_BASE[base], fontWeightOffset());
}

/** The class for a weight token at the user's offset (tracked): `font-[550]`. */
export function weightClass(base: WeightName | number): string {
  return `font-[${weightValue(base)}]`;
}

/** The class for a weight that is already resolved (the code face's `codeFontStyle().fontWeight` has its offset): `font-[550]`. Not for tokens: use `weightClass`. */
export function resolvedWeightClass(resolved: string | number): string {
  return `font-[${resolved}]`;
}

/**
 * The mockup's weights as the nearest weight token: 400 and its 450 (a done to-do's verb) are `normal`; 500 (a tool
 * row's verb) and 550 (labels, buttons, pills, the selected row) are `medium`, which draws 500; 600 and 620 (the
 * phone's title) are `semibold`, which draws 550; 650 (strong text, headings, a primary button) and 700 are `bold`, which draws 600 (the heaviest weight there is).
 */
export const MOCKUP_WEIGHT = { 400: "normal", 450: "normal", 500: "medium", 550: "medium", 600: "semibold", 620: "semibold", 650: "bold" } as const satisfies Record<number, WeightName>;

/** A saved weight offset: a finite number or numeric string, rounded to the nearest step of 50 and held to −100…100; null when it is not one. */
export function parseFontWeightOffset(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return null;
  const stepped = Math.round(n / FONT_WEIGHT_OFFSET_STEP) * FONT_WEIGHT_OFFSET_STEP;
  return Math.min(MAX_FONT_WEIGHT_OFFSET, Math.max(MIN_FONT_WEIGHT_OFFSET, stepped));
}
