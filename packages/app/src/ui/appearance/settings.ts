// Appearance settings: the keys Settings › Appearance edits (defaults, bounds, parsing).
// Pure: no nsh imports, so `bun` can run it (theme.json generation) and tests can call it.

import { parseTextWeightOffset } from "../design/weights";
import { DEFAULT_THEME_PREFERENCE, isThemePreference, type ThemePreference } from "../tokens";

/** The storage key of the app settings object. */
export const APP_SETTINGS_KEY = "@hoorse:app-settings";

export const MIN_UI_BASE_FONT_SIZE = 10;
export const MAX_UI_BASE_FONT_SIZE = 21;
export const MIN_CONTENT_FONT_SIZE = 10;
export const MAX_CONTENT_FONT_SIZE = 21;
export const MIN_CODE_FONT_SIZE = 9;
export const MAX_CODE_FONT_SIZE = 22;
/** The Work card's base size: its ladder never draws under 12 pt (`scaleWorkFontSize`), so its setting starts there. */
export const MIN_WORK_FONT_SIZE = 12;
export const MAX_WORK_FONT_SIZE = 21;

/** The transcript's column (`content-max-width`), centred; Markdown previews take it too. The dock takes it as well. */
export const CONTENT_MAX_WIDTH = 900;

/** A chat column width choice: its stored id, label and width in points (`null`: Full window, no cap). */
export const CHAT_WIDTH_CHOICES = [
  { id: "standard", label: "Standard", width: 900 },
  { id: "wide", label: "Wide", width: 1040 },
  { id: "wider", label: "Wider", width: 1240 },
  { id: "full", label: "Full window", width: null },
] as const;

export type ChatWidth = (typeof CHAT_WIDTH_CHOICES)[number]["id"];

/** The default chat width: today's 900 pt column. */
export const DEFAULT_CHAT_WIDTH: ChatWidth = "standard";

/** A stored chat width id the choices have, else Standard (unknown, missing, not a string). */
export function parseChatWidth(value: unknown): ChatWidth {
  const choice = CHAT_WIDTH_CHOICES.find((option) => option.id === value);
  return choice ? choice.id : DEFAULT_CHAT_WIDTH;
}

/** The column's widest width in points for a choice, or `null` for Full window (no cap). */
export function chatWidthMax(choice: ChatWidth): number | null {
  const option = CHAT_WIDTH_CHOICES.find((choiceOption) => choiceOption.id === choice);
  return option ? option.width : CONTENT_MAX_WIDTH;
}

/** The `content-max-width` and `dock-max-width` token value: a point width, or `100%` for Full window inside the gutters. */
export function chatWidthToken(choice: ChatWidth): string {
  const width = chatWidthMax(choice);
  return width === null ? "100%" : `${width}px`;
}

/**
 * The Work column's width as a whole percent over Standard's 240 pt column (`features/work/layout.ts`, `workCardWidth`):
 * -17 to 100, so 199 to 480 pt. 0 is Standard (240 pt, 264 pt on a wide window); any other value is a fixed width.
 */
export const MIN_WORK_WIDTH = -17;
export const MAX_WORK_WIDTH = 100;

/** The default Work column width: 0, Beta 33's column. */
export const DEFAULT_WORK_WIDTH = 0;

/** What earlier builds saved as the width, as the percent it drew (Beta 34 and 35's "wide" is 336 pt). */
const SAVED_WORK_WIDTHS = new Map([
  ["standard", 0],
  ["narrow", -17],
  ["plus10", 10],
  ["plus25", 25],
  ["plus40", 40],
  ["wide", 40],
]);

const CUSTOM_WORK_WIDTH_ID = /^custom(0|[1-9]\d{0,2})$/;

/**
 * A stored Work column width: a whole percent in range, or an id an earlier build saved (`standard`, `narrow`, `plus10`,
 * `plus25`, `plus40`, `wide`, `custom<N>`). Anything else (unknown, out of range, not whole, missing) reads as 0.
 */
export function parseWorkWidth(value: unknown): number {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= MIN_WORK_WIDTH && value <= MAX_WORK_WIDTH ? value : DEFAULT_WORK_WIDTH;
  }
  if (typeof value !== "string") return DEFAULT_WORK_WIDTH;
  const saved = SAVED_WORK_WIDTHS.get(value);
  if (saved !== undefined) return saved;
  const custom = CUSTOM_WORK_WIDTH_ID.exec(value);
  const percent = custom ? Number(custom[1]) : DEFAULT_WORK_WIDTH;
  return percent <= MAX_WORK_WIDTH ? percent : DEFAULT_WORK_WIDTH;
}

/** A typed percent: a number or numeric string, rounded to a whole number and clamped to -17 to 100; `null` when it is not a number. */
export function parseWorkWidthPercent(value: unknown): number | null {
  const percent = toFiniteNumber(value);
  if (percent === null) return null;
  // + 0 turns a rounded -0 into 0.
  return Math.min(MAX_WORK_WIDTH, Math.max(MIN_WORK_WIDTH, Math.round(percent))) + 0;
}

/** The stored id of Default: the platform's system face (`DEFAULT_UI_FONT_STACK`, `DEFAULT_MONO_FONT_STACK`). */
export const DEFAULT_FONT_ID = "default";

/** A font the Settings menus offer: its stored id, its name, and the CSS-style stack it resolves from. */
export interface FontChoice {
  readonly id: string;
  readonly label: string;
  readonly stack: string;
}

/** The Interface font choices, in menu order (Default comes first, added by the menu). */
export const UI_FONT_CHOICES: readonly FontChoice[] = [
  { id: "geist", label: "Geist", stack: `"Geist"` },
  // Inter 4.1's variable font registers under the family "Inter Variable" (its name table), not "Inter".
  { id: "inter", label: "Inter", stack: `"Inter Variable"` },
];

/** The Code font choices, in menu order. */
export const CODE_FONT_CHOICES: readonly FontChoice[] = [{ id: "geist-mono", label: "Geist Mono", stack: `"Geist Mono"` }];

/** A stored font id the list has, or Default: anything else (unknown, removed, not a string) reads as Default. */
export function parseFontChoice(value: unknown, choices: readonly FontChoice[]): string {
  const id = typeof value === "string" ? value : DEFAULT_FONT_ID;
  return id === DEFAULT_FONT_ID || choices.some((c) => c.id === id) ? id : DEFAULT_FONT_ID;
}

/** The appearance keys of the app settings, under their source names. */
export interface AppearanceSettings {
  theme: ThemePreference;
  /** A `UI_FONT_CHOICES` id; "default" is the system face. */
  uiFont: string;
  /** A `CODE_FONT_CHOICES` id; "default" is the system monospace. */
  codeFont: string;
  /** 10–21 in half points: `text-size-base`, and the scale of `text-size-xs` … `text-size-4xl` (`DEFAULT_APPEARANCE_SETTINGS`). */
  uiBaseFontSize: number;
  /** 10–21 in half points: `text-size-content`, chat text. */
  contentFontSize: number;
  /** 9–22 in half points: `text-size-code`. */
  codeFontSize: number;
  /** 12–21 in half points: the Work card's own `base`, and the scale of its `xs`, `meta` and `sm` (`scaleWorkFontSize`); not the shared `text-size-*` tokens. */
  workFontSize: number;
  /** -100…100 in steps of 50, added to text weights on top of the built-ins; code is never offset. 0 is the default. */
  textWeightOffset: number;
  /** A `CHAT_WIDTH_CHOICES` id; Standard is the 900 pt column. */
  chatWidth: ChatWidth;
  /** -17 to 100: the Work card's column width beside the chat, in whole percent over Standard's 240 pt; 0 is Standard, Beta 33's. */
  workWidth: number;
  /** The sidebar nav items the user hid (the pre-drop sidebarNavItems key, restored): an item with no entry, or visible true, shows. */
  sidebarNavItems: SidebarNavPreference[];
}

/** One sidebar nav item's saved visibility (sidebarNavItems entries in the stored settings object). */
export interface SidebarNavPreference {
  key: string;
  visible: boolean;
}

/** The saved sidebarNavItems entries: each well-formed entry as saved (the first for a key), the rest dropped; not an array reads as none. */
export function parseSidebarNavItems(value: unknown): SidebarNavPreference[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const prefs: SidebarNavPreference[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { key, visible } = entry as { key?: unknown; visible?: unknown };
    if (typeof key !== "string" || key.length === 0 || typeof visible !== "boolean" || seen.has(key)) continue;
    seen.add(key);
    prefs.push({ key, visible });
  }
  return prefs;
}

export const APPEARANCE_SETTING_KEYS = [
  "theme",
  "uiFont",
  "codeFont",
  "uiBaseFontSize",
  "contentFontSize",
  "codeFontSize",
  "workFontSize",
  "textWeightOffset",
  "chatWidth",
  "workWidth",
  "sidebarNavItems",
] as const satisfies readonly (keyof AppearanceSettings)[];

/** How the device is used: a pointer (the Mac) or a finger (iPhone, Android, iPad: `isNative`). */
export type SizeInput = "pointer" | "touch";

/**
 * The defaults by input: a pointer (the Mac) reads UI 15, chat text 15.5 and code 15; a finger (the phone and iPad)
 * UI 15, chat text 15.5 and code 13 (the phone's width). The Work card reads 16 on a pointer (a point over the UI 15) and 15 on a
 * finger (the phone's own sizes). Only these differ; every step derives from them (`scaleFontSize`, `scaleWorkFontSize`).
 */
export const DEFAULT_APPEARANCE_SETTINGS: Record<SizeInput, AppearanceSettings> = {
  pointer: { theme: DEFAULT_THEME_PREFERENCE, uiFont: DEFAULT_FONT_ID, codeFont: DEFAULT_FONT_ID, uiBaseFontSize: 15, contentFontSize: 15.5, codeFontSize: 15, workFontSize: 16, textWeightOffset: 0, chatWidth: DEFAULT_CHAT_WIDTH, workWidth: DEFAULT_WORK_WIDTH, sidebarNavItems: [] },
  touch: { theme: DEFAULT_THEME_PREFERENCE, uiFont: DEFAULT_FONT_ID, codeFont: DEFAULT_FONT_ID, uiBaseFontSize: 15, contentFontSize: 15.5, codeFontSize: 13, workFontSize: 15, textWeightOffset: 0, chatWidth: DEFAULT_CHAT_WIDTH, workWidth: DEFAULT_WORK_WIDTH, sidebarNavItems: [] },
};

/** A number or numeric string (a comma is a decimal separator too); `null` when it is not a finite one. */
function toFiniteNumber(value: unknown): number | null {
  let numericValue = NaN;
  if (typeof value === "number") {
    numericValue = value;
  } else if (typeof value === "string" && value.trim().length > 0) {
    numericValue = Number(value.trim().replace(",", "."));
  }
  return Number.isFinite(numericValue) ? numericValue : null;
}

/** Rounds to the nearest half point and clamps a number or numeric string (a comma is a decimal separator too); `null` when it is not one. */
export function parseClampedFontSize(value: unknown, bounds: { min: number; max: number }): number | null {
  const size = toFiniteNumber(value);
  if (size === null) {
    return null;
  }
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(size * 2) / 2));
}

/** The storage key of the type-scale marker: a load whose marker is not `TYPE_SCALE_VERSION` migrates the saved sizes once (`oldDefaultSizeKeys`). */
export const TYPE_SCALE_KEY = "@hoorse:type-scale";
/** The type-scale generation whose defaults the saved sizes were measured against (2 beta 8's Ink & Signal scale, 3 the raised defaults, 4 the Mac's 15 / 15.5 / 15). */
export const TYPE_SCALE_VERSION = "4";

type SizeKeys = "uiBaseFontSize" | "contentFontSize" | "codeFontSize";

/**
 * The defaults earlier generations shipped, by input: generation 1 is beta 7 and earlier (UI 15, chat text 16, code 15,
 * on every device), generation 2 is beta 8's Ink & Signal scale, generation 3 the raised defaults from earlier builds.
 * Settings saved all the size keys on any change, so a
 * saved value equal to one of these is a size the user never chose.
 */
const OLD_DEFAULT_SIZES: Record<"1" | "2" | "3", Record<SizeInput, Record<SizeKeys, number>>> = {
  "1": {
    pointer: { uiBaseFontSize: 15, contentFontSize: 16, codeFontSize: 15 },
    touch: { uiBaseFontSize: 15, contentFontSize: 16, codeFontSize: 15 },
  },
  "2": {
    pointer: { uiBaseFontSize: 13.5, contentFontSize: 13.5, codeFontSize: 12 },
    touch: { uiBaseFontSize: 15, contentFontSize: 15, codeFontSize: 11.5 },
  },
  "3": {
    pointer: { uiBaseFontSize: 14.5, contentFontSize: 15, codeFontSize: 13.5 },
    touch: { uiBaseFontSize: 15, contentFontSize: 15.5, codeFontSize: 13 },
  },
};

/** True when a stored type-scale marker names a generation newer than this build knows (a downgrade). */
export function isNewerTypeScaleMarker(marker?: string | null): boolean {
  if (marker === null || marker === undefined) return false;
  const version = Number(marker);
  return Number.isFinite(version) && version > Number(TYPE_SCALE_VERSION);
}

/**
 * The saved size keys that hold the previous generation's default, for this device's input and the stored marker
 * (absent or "1": an earlier default set; "2": a later one; "3": the most recent). The one-time migration drops them so the sizes follow the new
 * defaults; any other size stays. A newer marker (a build after this one wrote the blob) migrates nothing.
 */
export function oldDefaultSizeKeys(raw: Record<string, unknown>, input: SizeInput, marker?: string | null): string[] {
  if (marker === TYPE_SCALE_VERSION || isNewerTypeScaleMarker(marker)) return [];
  const old = OLD_DEFAULT_SIZES[marker === "2" || marker === "3" ? marker : "1"][input];
  return (Object.keys(old) as SizeKeys[]).filter(
    (key) => parseClampedFontSize(raw[key], { min: 0, max: 99 }) === old[key],
  );
}

/** Keys of settings that were removed: a load deletes them from storage. */
const RETIRED_APPEARANCE_KEYS = ["contentWidth", "uiFontFamily", "monoFontFamily", "syntaxTheme"] as const;

/** Theme ids earlier builds shipped and this one knows are retired: only these saved theme values are cleared. */
export const RETIRED_THEME_IDS = [
  "dualRail",
  "monokaiMachine",
  "monokaiOctagon",
  "monokaiRistretto",
  "monokaiSpectrum",
  "obsidian",
] as const;

/** Whether a stored theme id was a theme this app retired (not any other unknown or future id). */
export function isRetiredThemeId(value: unknown): boolean {
  return typeof value === "string" && (RETIRED_THEME_IDS as readonly string[]).includes(value);
}

/**
 * The stored keys a load deletes: the removed settings' keys, and a theme this build knows is retired (its user gets
 * the default, and the saved value goes with it). Other invalid values, including an unknown or newer theme id, keep
 * falling back to their defaults in `parseAppearanceSettings` without touching the stored value.
 */
export function staleAppearanceKeys(raw: Record<string, unknown>): string[] {
  const stale: string[] = RETIRED_APPEARANCE_KEYS.filter((key) => key in raw);
  if ("theme" in raw && isRetiredThemeId(raw.theme)) stale.push("theme");
  return stale;
}

/** Reads the appearance keys of a stored settings object; each invalid key falls back to `d`, the device's defaults. */
export function parseAppearanceSettings(raw: unknown, d: AppearanceSettings): AppearanceSettings {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    theme: isThemePreference(source.theme) ? source.theme : d.theme,
    uiFont: parseFontChoice(source.uiFont, UI_FONT_CHOICES),
    codeFont: parseFontChoice(source.codeFont, CODE_FONT_CHOICES),
    uiBaseFontSize:
      parseClampedFontSize(source.uiBaseFontSize, { min: MIN_UI_BASE_FONT_SIZE, max: MAX_UI_BASE_FONT_SIZE }) ??
      d.uiBaseFontSize,
    contentFontSize:
      parseClampedFontSize(source.contentFontSize, { min: MIN_CONTENT_FONT_SIZE, max: MAX_CONTENT_FONT_SIZE }) ??
      d.contentFontSize,
    codeFontSize:
      parseClampedFontSize(source.codeFontSize, { min: MIN_CODE_FONT_SIZE, max: MAX_CODE_FONT_SIZE }) ??
      d.codeFontSize,
    workFontSize:
      parseClampedFontSize(source.workFontSize, { min: MIN_WORK_FONT_SIZE, max: MAX_WORK_FONT_SIZE }) ??
      d.workFontSize,
    textWeightOffset: parseTextWeightOffset(source.textWeightOffset) ?? d.textWeightOffset,
    chatWidth: parseChatWidth(source.chatWidth),
    workWidth: parseWorkWidth(source.workWidth),
    sidebarNavItems: parseSidebarNavItems(source.sidebarNavItems),
  };
}
