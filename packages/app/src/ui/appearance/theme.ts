// Builds the NSH theme (`setTheme`'s `{ cssVars: { theme } }`) from the appearance settings,
// through design.md §5's naming.
// Pure: no nsh imports (theme.json is generated from it with `bun src/ui/appearance/generate-theme-json.ts`).

import {
  baseColors,
  DEFAULT_THEME_PREFERENCE,
  FOCUS_RING_COLOR,
  IDENTITY_COLOR_NAMES,
  IDENTITY_FOREGROUND_DARK,
  type IdentityColorName,
  THEME_OPTIONS,
  type SemanticColors,
  type SyntaxColors,
} from "../tokens";
import { opaqueStep } from "../color";
import { radiusTokens } from "../design/radius";
import { chatWidthToken, DEFAULT_APPEARANCE_SETTINGS, type AppearanceSettings, type SizeInput } from "./settings";

/** The UI steps: every size of the ladder but `base` (the setting itself), `content` and `code` (their own settings). */
export type LadderStep = "2xs" | "xs" | "meta" | "sm" | "note" | "picker" | "compact" | "lg" | "xl" | "2xl" | "3xl" | "4xl";

/**
 * The UI ladder at each input's defaults, the mockup's desktop frame and phone frame. A step is a role, the same on both
 * frames: `2xs` keycaps; `xs` pills, section labels, hints, the usage pin; `meta` ages, footers, dividers, counts; `sm` meta lines, group
 * headers; `note` the project line, chips, errors, notes (the phone's subtitles and chips); `picker` the composer's
 * model, reasoning and access picker labels (14 on the Mac and the phone); `compact` tool rows, summaries, buttons
 * (the phone's rows, 14); `base` (the setting) rows, titles, controls; `lg` the title and
 * nav on the phone, headings on the Mac; `xl` sheet titles. The phone's frame sizes its roles on their own (a meta
  * line 13 beside a chip 12.5, a tool row 14), so each input has an explicit table, not a ratio between them, and the
  * order of the steps is the Mac's: the phone's `sm` is above its `note`. A size setting scales its input's table from
  * the default (`scaleFontSize`). The Mac's table is drawn at its 15 default: the 14.5 table scaled by 15 / 14.5, with
  * `sm` and `note` held at 13 (`font-floor.test.ts`: no role above that floor).
  */
export const FONT_SIZE: Record<SizeInput, Record<LadderStep, number>> = {
  pointer: { "2xs": 12.5, xs: 12.5, meta: 13, sm: 13, note: 13, picker: 14, compact: 14.5, lg: 16.5, xl: 18.5, "2xl": 20.5, "3xl": 24, "4xl": 28 },
  touch: { "2xs": 12, xs: 12, meta: 12.5, sm: 13, note: 13, picker: 14, compact: 14, lg: 16, xl: 18, "2xl": 20, "3xl": 23, "4xl": 27 },
};

/** Markdown heading steps: they scale with the chat text (`contentSize`), a point under content × 1.6 / 1.4 / 1.2 / 1.1. */
export type HeadingStep = "h1" | "h2" | "h3" | "h4";
export type FontSizeStep = "base" | "content" | "code" | HeadingStep | LadderStep;
export type FontSizes = Record<FontSizeStep, number>;

/** A heading's size, in whole points, from the chat text's size: 25 / 21 / 18 / 16 at the default 15.5. */
export const HEADING_SCALE = { h1: 1.6, h2: 1.35, h3: 1.15, h4: 1.05 } as const satisfies Record<HeadingStep, number>;

/**
 * Line height ÷ font size, per kind of text. UI text keeps 1.4, which the components' own row heights are built on
 * (`round(base × 1.4)`); `tight` 1.25 is a one-line label in a dense row (a menu row's 18 at 14.5, the sidebar's marks);
 * the mockup's chat and Markdown prose is 1.62, a chat bubble 1.55, a list's items and code 1.6 (a code block's 19 px
 * lines at 12 px).
 */
export const LINE_HEIGHT_RATIO = { ui: 1.4, tight: 1.25, content: 1.62, bubble: 1.55, list: 1.6, code: 1.6 } as const;

/** The UI steps that have line heights: every ladder step and `base`. */
export const UI_STEPS = ["2xs", "xs", "meta", "sm", "note", "picker", "compact", "base", "lg", "xl", "2xl", "3xl", "4xl"] as const satisfies readonly FontSizeStep[];
export type UiStep = (typeof UI_STEPS)[number];

/** `LINE_HEIGHT_RATIO` applied to a size, in whole points. */
export function lineHeightOf(size: number, ratio: keyof typeof LINE_HEIGHT_RATIO): number {
  return Math.round(size * LINE_HEIGHT_RATIO[ratio]);
}

/** Rounds to the nearest half point, the grain of the settings. */
const toHalf = (size: number): number => Math.round(size * 2) / 2;

/**
 * `scaleFontSize`: `base` is `uiBaseSize`; the other UI steps are `input`'s table (`FONT_SIZE`) scaled by the base's ratio
 * to that input's default, in half points; content and code are taken as they are. Components read the steps through
 * `fontSizes()` (the store), which passes the device's input.
 */
export function scaleFontSize(uiBaseSize: number, contentSize: number, codeSize: number, input: SizeInput = "pointer"): FontSizes {
  const ratio = uiBaseSize / DEFAULT_APPEARANCE_SETTINGS[input].uiBaseFontSize;
  const table = FONT_SIZE[input];
  const at = (step: LadderStep) => toHalf(table[step] * ratio);
  return {
    "2xs": at("2xs"),
    xs: at("xs"),
    meta: at("meta"),
    sm: at("sm"),
    note: at("note"),
    picker: at("picker"),
    compact: at("compact"),
    base: uiBaseSize,
    lg: at("lg"),
    xl: at("xl"),
    "2xl": at("2xl"),
    "3xl": at("3xl"),
    "4xl": at("4xl"),
    h1: Math.round(contentSize * HEADING_SCALE.h1),
    h2: Math.round(contentSize * HEADING_SCALE.h2),
    h3: Math.round(contentSize * HEADING_SCALE.h3),
    h4: Math.round(contentSize * HEADING_SCALE.h4),
    content: contentSize,
    code: codeSize,
  };
}

/** The steps the Work card draws: its `base` and the three ladder steps below it that its rows use. */
export type WorkFontSizes = Pick<FontSizes, "base" | "sm" | "meta" | "xs">;

/** The smallest the Work card's text draws, whatever its size setting. */
export const WORK_FONT_FLOOR = 12;

/**
 * The Work card's own ladder: `input`'s table scaled by `workBase` over the UI default of that input (as `scaleFontSize` scales
 * from Interface size, in half points), floored at `WORK_FONT_FLOOR`. It does not read Interface size: the card's sizes move
 * only with its own setting, and the shared `text-size-*` tokens stay as they are.
 */
export function scaleWorkFontSize(workBase: number, input: SizeInput = "pointer"): WorkFontSizes {
  const ratio = workBase / DEFAULT_APPEARANCE_SETTINGS[input].uiBaseFontSize;
  const table = FONT_SIZE[input];
  const at = (step: "xs" | "meta" | "sm") => Math.max(WORK_FONT_FLOOR, toHalf(table[step] * ratio));
  return { base: Math.max(WORK_FONT_FLOOR, workBase), sm: at("sm"), meta: at("meta"), xs: at("xs") };
}

/** `foregroundMuted` → `foreground-muted`; digits stay attached (`surface0`). */
export function kebabToken(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** A preset (`THEME_OPTIONS`) by preference name; the default's for a name this build does not offer. */
function themeOption(theme: AppearanceSettings["theme"]) {
  const named = (name: string) => THEME_OPTIONS.find((o) => o.name === name);
  return named(theme) ?? named(DEFAULT_THEME_PREFERENCE)!;
}

/** The colors of a preset (`ThemeOption.colors`), by preference name. */
export function themeColors(theme: AppearanceSettings["theme"]): SemanticColors {
  return themeOption(theme).colors;
}

/**
 * A project tile's fill, with the sidebar's colour for its initial. The table's pastels are for dark themes; a light theme
 * deepens each toward its text just enough for the initial to read (4.5 : 1).
 */
export function identityFill(name: IdentityColorName, colors: Pick<SemanticColors, "surfaceSidebar" | "foreground">, light: boolean): string {
  const fill = IDENTITY_FOREGROUND_DARK[name];
  return light ? opaqueStep(colors.surfaceSidebar, fill, colors.foreground, 4.5) : fill;
}

/** The colour scheme a preset draws in (the store sets it, so native chrome and `dark:` classes follow). */
export function themeScheme(theme: AppearanceSettings["theme"]): "light" | "dark" {
  return themeOption(theme).scheme;
}

export interface NshThemeInput {
  settings: AppearanceSettings;
  /** One installed family for `font-sans` (`resolveFontStack`); `system-ui` is the system font. */
  uiFamily: string;
  /** One installed family for `font-mono`. */
  monoFamily: string;
  /** What the device is used with (`isNative`): the titles' sizes follow its default. Default `pointer`. */
  sizeInput?: SizeInput;
}

export type ThemeTokens = Record<string, string | number | SyntaxColors>;

/** Every token of the app's theme for these settings (design.md §5/§6). */
export function buildThemeTokens(input: NshThemeInput): ThemeTokens {
  const { settings } = input;
  const colors = themeColors(settings.theme);
  const tokens: ThemeTokens = {};

  for (const [key, value] of Object.entries(colors)) {
    if (key === "terminal" || key === "syntax") continue;
    tokens[kebabToken(key)] = value as string;
  }
  // NSH's theme `syntax` group (#6065): TextView's code blocks, Editor and DiffView colour their tokens from it.
  tokens.syntax = colors.syntax;
  // `terminal.selectionBackground`: Markdown's text selection.
  for (const [key, value] of Object.entries(colors.terminal)) {
    tokens[`terminal-${kebabToken(key)}`] = value;
  }
  for (const [hue, value] of Object.entries(baseColors)) {
    if (typeof value === "string") {
      tokens[`palette-${hue}`] = value;
    } else {
      for (const [shade, hex] of Object.entries(value)) tokens[`palette-${hue}-${shade}`] = hex as string;
    }
  }

  // shadcn tokens NSH's built-ins read (design.md §5.1); the app's own code uses the canonical names (`surface2`,
  // `foreground`, `foreground-muted`).
  tokens["popover"] = colors.surface2;
  tokens["popover-foreground"] = colors.foreground;
  tokens["primary"] = colors.foreground;
  tokens["muted-foreground"] = colors.foregroundMuted;
  tokens["card"] = colors.surface1;
  tokens["card-foreground"] = colors.foreground;
  tokens["primary-foreground"] = colors.surface0;
  tokens["secondary"] = colors.surface3;
  tokens["secondary-foreground"] = colors.foreground;
  tokens["muted"] = colors.surface2;
  tokens["input"] = colors.border;
  tokens["ring"] = FOCUS_RING_COLOR;
  tokens["sidebar"] = colors.surfaceSidebar;
  tokens["sidebar-foreground"] = colors.foreground;
  tokens["sidebar-primary"] = colors.accent;
  tokens["sidebar-primary-foreground"] = colors.accentForeground;
  tokens["sidebar-accent"] = colors.surfaceSidebarHover;
  tokens["sidebar-accent-foreground"] = colors.foreground;
  tokens["sidebar-border"] = colors.border;
  tokens["sidebar-ring"] = FOCUS_RING_COLOR;
  // The app's own radii are `radius-<name>` (ui/design/radius.ts); shadcn's `radius` is a button's.
  const radii = radiusTokens(settings.corners);
  Object.assign(tokens, radii);
  tokens["radius"] = radii["radius-button"]!;

  tokens["font-sans"] = input.uiFamily;
  tokens["font-mono"] = input.monoFamily;

  const fontSize = scaleFontSize(settings.uiBaseFontSize, settings.contentFontSize, settings.codeFontSize, input.sizeInput);
  // Named `text-size-*`, not design.md's `font-size-*`: NSH reads every `font-*` token as a font family.
  for (const [step, size] of Object.entries(fontSize)) tokens[`text-size-${step}`] = `${size}px`;
  // Text line heights: `LINE_HEIGHT_RATIO` of each size; every UI step at `ui` and at `tight` (`line-height-tight-<step>`).
  for (const step of UI_STEPS) {
    tokens[`line-height-${step}`] = `${lineHeightOf(fontSize[step], "ui")}px`;
    tokens[`line-height-tight-${step}`] = `${lineHeightOf(fontSize[step], "tight")}px`;
  }
  tokens["line-height-content"] = `${lineHeightOf(fontSize.content, "content")}px`;
  tokens["line-height-bubble"] = `${lineHeightOf(fontSize.content, "bubble")}px`;
  tokens["line-height-code"] = `${lineHeightOf(fontSize.code, "code")}px`;
  tokens["focus-ring"] = FOCUS_RING_COLOR;
  const maxWidth = chatWidthToken(settings.chatWidth);
  tokens["content-max-width"] = maxWidth;
  // The dock (the composer, the waiting cards and the notices) is the transcript's column width too.
  tokens["dock-max-width"] = maxWidth;

  const light = themeScheme(settings.theme) === "light";
  for (const name of IDENTITY_COLOR_NAMES) tokens[`identity-fg-${name}`] = identityFill(name, colors, light);
  return tokens;
}

/** `setTheme`'s argument: every token under `theme`. */
export function buildNshTheme(input: NshThemeInput): { cssVars: { theme: Record<string, string | number> } } {
  // NSH's TS `Theme` type lists only string and number values, while its theme reader accepts the `syntax` group
  // object (#6065) as it does in theme.json.
  return { cssVars: { theme: buildThemeTokens(input) as unknown as Record<string, string | number> } };
}