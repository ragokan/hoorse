// Font stacks and their resolution to one installed family.
//
// The desktop convention is to draw the first family of a CSS stack that is installed; NSH's theme takes one family
// (`font-sans`, `font-mono`), so the stack is resolved here the same way. NSH does not match
// PostScript names, so `SFMono-SemiBold` / `SFMono-Regular` become the family
// `SF Mono` (the first with the SemiBold weight, the default stack's is the regular one). Which families are installed is measured by `FontProbe`
// (a hidden canvas the AppearanceProvider mounts): a family that is not installed falls back to the
// system font, so its glyph widths equal those of a family that cannot exist.

import { isAndroid, isIOS, isMobilePlatform } from "../../app/platform/form-factor";
import { BUNDLED_FONT_FAMILIES } from "./bundled-fonts";
import { DEFAULT_FONT_ID, type FontChoice } from "./settings";

/**
* Each platform's default stacks: one bundle picks at run time here.
 */
export const DEFAULT_FONT_STACKS = {
  /** The Mac. */
  desktop: {
    ui: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro', system-ui, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    mono: "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  },
  /** The iPad and iPhone (San Francisco and SF Mono, at their regular weight). */
  ios: { ui: "system-ui", mono: "ui-monospace" },
  /** Android (`normal` is React Native's name for the system face, Roboto). */
  android: { ui: "normal", mono: "monospace" },
  /** A browser in the phone or tablet idiom: the system faces by their generic names. */
  mobile: { ui: "system-ui", mono: "ui-monospace" },
} as const;

export type FontStackPlatform = keyof typeof DEFAULT_FONT_STACKS;

/** The platform whose stacks this device takes (the shell's contract, src/app/platform/form-factor.ts). */
export const FONT_STACK_PLATFORM: FontStackPlatform = isIOS ? "ios" : isAndroid ? "android" : isMobilePlatform ? "mobile" : "desktop";

/** The UI stack on this platform (`DEFAULT_UI_FONT_STACK`): what the Default Interface font draws. */
export const DEFAULT_UI_FONT_STACK: string = DEFAULT_FONT_STACKS[FONT_STACK_PLATFORM].ui;

/** The code stack on this platform (`DEFAULT_MONO_FONT_STACK`): what the Default Code font draws. */
export const DEFAULT_MONO_FONT_STACK: string = DEFAULT_FONT_STACKS[FONT_STACK_PLATFORM].mono;

/** The Default entry of the Interface font menu: the platform's system face, named on the desktop and "System" on phones and tablets. */
export const DEFAULT_UI_FONT_LABEL = isMobilePlatform ? "System" : "Default (SF Pro)";

/** The Default entry of the Code font menu: the platform's system monospace, named on the desktop and "System" on phones and tablets. */
export const DEFAULT_CODE_FONT_LABEL = isMobilePlatform ? "System" : "Default (SF Mono)";

/** A resolved face: one family NSH can name, and the weight the stack asked for (PostScript faces). */
export interface ResolvedFont {
  family: string;
  /** 600 for a stack that names `SFMono-SemiBold` (not the default's); `undefined` keeps the text's own weight, 400 unless a role asks for bold. */
  weight?: number;
}

// `normal` is Android's default stack (React Native's name for the system face): the system font here too.
const SYSTEM_GENERICS = new Set(["-apple-system", "blinkmacsystemfont", "system-ui", "sans-serif", "ui-sans-serif", "normal"]);
const MONO_GENERICS = new Set(["monospace", "ui-monospace"]);
const SERIF_GENERICS = new Set(["serif", "ui-serif"]);

/** PostScript face names the stacks use, as a family and a weight. */
const POSTSCRIPT_FACES: Record<string, ResolvedFont> = {
  "sfmono-semibold": { family: "SF Mono", weight: 600 },
  "sfmono-regular": { family: "SF Mono" },
  "sfmono-medium": { family: "SF Mono", weight: 500 },
  "sfmono-bold": { family: "SF Mono", weight: 600 }, // no code draws over 600 (`MAX_CODE_WEIGHT`), so Bold is SemiBold
};

/** Splits a CSS family list, unquoting names (`"A, 'B C', d"` → `["A", "B C", "d"]`). */
export function parseFontStack(stack: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of stack) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === ",") {
      if (current.trim()) out.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** A stack's entry as NSH names it: a generic family, a PostScript face's family, or itself. */
export function candidateFor(name: string): ResolvedFont & { generic: boolean } {
  const lower = name.toLowerCase();
  if (SYSTEM_GENERICS.has(lower)) return { family: "system-ui", generic: true };
  if (MONO_GENERICS.has(lower)) return { family: "monospace", generic: true };
  if (SERIF_GENERICS.has(lower)) return { family: "serif", generic: true };
  const face = POSTSCRIPT_FACES[lower];
  if (face) return { ...face, generic: false };
  return { family: name, generic: false };
}

/** The families of `stack` that need a probe (non-generic, in order). */
export function familiesToProbe(stack: string): string[] {
  return parseFontStack(stack)
    .map(candidateFor)
    .filter((c) => !c.generic)
    .map((c) => c.family);
}

/** The system monospace family: on macOS, SF Mono at every weight. */
export const SYSTEM_MONO_FAMILY = "ui-monospace";

/** The names SF Mono's family goes by (`SFMono-*` faces resolve to `SF Mono` first). */
const SF_MONO_NAMES = new Set(["sf mono", "sfmono"]);

/**
 * A resolved face as NSH can draw it. NSH finds an installed `SF Mono` at its regular weight only (asked
* for 600 or bold it draws the proportional system font), while `ui-monospace` is the system's own SF Mono
 * at every weight. So on macOS an SF Mono face (`SFMono-SemiBold`, `SFMono-Regular`, `SF Mono`) becomes
 * `ui-monospace` with its weight. The family is resolved first, so a Mac without SF Mono installed still
 * falls to Menlo, following the desktop convention.
 */
export function drawableFace(font: ResolvedFont, os: string): ResolvedFont {
  if (os === "macos" && SF_MONO_NAMES.has(font.family.toLowerCase())) {
    return font.weight === undefined ? { family: SYSTEM_MONO_FAMILY } : { family: SYSTEM_MONO_FAMILY, weight: font.weight };
  }
  return font;
}

/**
 * The first entry of `stack` that is installed; a generic entry always is.
 * `installed` answers for non-generic families. Falls back to `fallback` when nothing matches.
 */
export function resolveFontStack(
  stack: string,
  installed: (family: string) => boolean,
  fallback: ResolvedFont = { family: "system-ui" },
): ResolvedFont {
  return findFontStack(stack, installed) ?? fallback;
}

/** The first entry of `stack` that is installed (a generic entry always is), or `undefined` when none is. */
function findFontStack(stack: string, installed: (family: string) => boolean): ResolvedFont | undefined {
  for (const name of parseFontStack(stack)) {
    const c = candidateFor(name);
    if (c.generic || installed(c.family)) {
      return c.weight === undefined ? { family: c.family } : { family: c.family, weight: c.weight };
    }
  }
  return undefined;
}

/**
 * OpenType features that keep every glyph plain: no standard or contextual ligatures (`liga`, `clig`),
 * contextual alternates (`calt`) or discretionary ligatures (`dlig`). The one static setting is inherited
 * from the appearance provider's root and carried by the shared text and code styles.
 */
export const NO_LIGATURES = '"liga" 0, "clig" 0, "calt" 0, "dlig" 0';
/** NSH's `fontFeatureSettings` style (inherited through the tree; one static object, no per-row work). */
export const NO_LIGATURES_STYLE = { fontFeatureSettings: NO_LIGATURES };
/** The same setting as a Tailwind class, for a view's root whose text inherits it. */
export const NO_LIGATURES_CLASS = "font-features-['liga'_0,'clig'_0,'calt'_0,'dlig'_0]";

/** A listed bundled font's face: its family is registered before the first frame or on demand, with no installed-font check. */
export function bundledFace(choice: FontChoice): ResolvedFont {
  return { family: BUNDLED_FONT_FAMILIES[choice.id] ?? parseFontStack(choice.stack)[0] };
}

/** A Settings font menu: Default (labelled), then every listed bundled font, in list order. */
export function fontMenuOptions(choices: readonly FontChoice[], defaultLabel: string): { id: string; label: string }[] {
  return [{ id: DEFAULT_FONT_ID, label: defaultLabel }, ...choices.map((c) => ({ id: c.id, label: c.label }))];
}