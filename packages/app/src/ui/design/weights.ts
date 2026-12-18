// The one place text weights live: the weight tokens, the user's "Font weight" step, and what they resolve to.
// Every text weight in the app (UI, chat, Markdown, code, Editor, DiffView) comes from here; `scripts/weights.test.mjs`
// fails on a raw weight class or a numeric `fontWeight` anywhere else.
//
// NSH's `font-<name>` classes are build-time constants (nsh.json `tailwind.fontWeight`, `utilities.rs`), and
// `font-(number:--w)` / `font-[var(--w)]` do not resolve a weight, so a weight that follows a setting has to be a number
// resolved in JS: `font-[400]` in a class (`weightClass`) or `fontWeight: "400"` in a style (`weightValue`). Both read the
// offset signal, so they update the expressions that read them and nothing else. Read them in JSX or a closure.
// Text draws 50 lighter than the former design, never under 200 (`MIN_TEXT_WEIGHT`: normal at −100) and tops out at 650
// (`MAX_TEXT_WEIGHT`: bold at +100), so every token stays distinct at every step; code keeps its former numbers
// (`CODE_WEIGHT_BASE`, top 600, `MAX_CODE_WEIGHT`) and never takes the text offset. Pure (no nsh import),
// so `bun` (theme.json generation) and tests can use the constants.

/** The text weight tokens (what `nsh.json` `tailwind.fontWeight` holds, kept equal by `weights.test.ts`). */
export const WEIGHT_BASE = {
  regular: 350,
  normal: 300,
  book: 400,
  medium: 450,
  semibold: 500,
  bold: 550,
} as const;
export type WeightName = keyof typeof WEIGHT_BASE;

/**
 * The code face's numbers for the weight tokens. Code does not take the lighter text weights: the code face is a static
 * family (on the build Mac the code stack drew Menlo, where 350 and 450 snap to a neighbouring face), so its weights keep
 * the former numbers. Covers code blocks, diffs, command output and the file Editor; never offset by Font weight.
 */
export const CODE_WEIGHT_BASE = { normal: 400, book: 500, medium: 550, semibold: 600, bold: 600 } as const;
export type CodeWeightName = keyof typeof CODE_WEIGHT_BASE;

/** The settings' steps: the user's offset is one of these. */
export const WEIGHT_OFFSETS = [-100, -50, 0, 50, 100] as const;
export const MIN_FONT_WEIGHT_OFFSET = WEIGHT_OFFSETS[0];
export const MAX_FONT_WEIGHT_OFFSET = WEIGHT_OFFSETS[WEIGHT_OFFSETS.length - 1];
export const FONT_WEIGHT_OFFSET_STEP = 50;

/**
 * The text weights' bounds: the lightest token (normal, 300) at the smallest step (−100) and the heaviest (bold, 550) at the
 * largest (+100). A tighter bound would clamp normal onto regular at −100 (250) and bold onto semibold at +100 (600), and
 * each pair would draw the same.
 */
export const MIN_TEXT_WEIGHT = 200;
export const MAX_TEXT_WEIGHT = 650;
/** Code keeps its former ceiling: nothing in the code face draws over 600. */
export const MAX_CODE_WEIGHT = 600;

let readOffset: () => number = () => 0;

/** The appearance store binds the saved `textWeightOffset` here (a read of its settings signal, so readers track it). */
export function bindWeightOffset(read: () => number): void {
  readOffset = read;
}

/** The user's Font weight offset now (tracked once the store is bound; 0 before). */
export function fontWeightOffset(): number {
  return readOffset();
}

/** A text weight token's number, or a base number's, rounded, offset and clamped to `MIN_TEXT_WEIGHT`..`MAX_TEXT_WEIGHT`. */
export function weightValue(base: WeightName | number): number {
  const weight = typeof base === "number" ? base : WEIGHT_BASE[base];
  return Math.min(MAX_TEXT_WEIGHT, Math.max(MIN_TEXT_WEIGHT, Math.round(weight) + fontWeightOffset()));
}

/** The class for a text weight token (or base number) at the user's offset: `font-[400]`. */
export function weightClass(base: WeightName | number): string {
  return `font-[${weightValue(base)}]`;
}

/** A code weight token's number, or a base number's, rounded and clamped to `MAX_CODE_WEIGHT`. */
export function codeWeightValue(base: CodeWeightName | number): number {
  const weight = typeof base === "number" ? base : CODE_WEIGHT_BASE[base];
  return Math.min(MAX_CODE_WEIGHT, Math.round(weight));
}

/** The class for a weight that is already resolved (the code face's `codeFontStyle().fontWeight`): `font-[400]`. Not for tokens: use `weightClass`. */
export function resolvedWeightClass(resolved: string | number): string {
  return `font-[${resolved}]`;
}

/**
 * The mockup's weights as the nearest weight token: 400 and its 450 (a done to-do's verb) are `normal`, which draws 300;
 * 500 (a tool row's verb) and 550 (labels, buttons, pills, the selected row) are `medium`, which draws 450; 600 and 620
 * (the phone's title) are `semibold`, which draws 500; 650 (headings, a primary button) and 700 are `bold`, which draws
 * 550 (the heaviest text weight there is at 0). Markdown strong draws semibold (500).
 */
export const MOCKUP_WEIGHT = { 400: "normal", 450: "normal", 500: "medium", 550: "medium", 600: "semibold", 620: "semibold", 650: "bold" } as const satisfies Record<number, WeightName>;

/** A saved Font weight offset: a finite number or numeric string, rounded to the nearest step of 50 and held to −100…100; null when it is not one. */
export function parseTextWeightOffset(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return null;
  const stepped = Math.round(n / FONT_WEIGHT_OFFSET_STEP) * FONT_WEIGHT_OFFSET_STEP;
  return Math.min(MAX_FONT_WEIGHT_OFFSET, Math.max(MIN_FONT_WEIGHT_OFFSET, stepped));
}
