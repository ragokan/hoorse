// Raw color data of the app's theme: the only TS file allowed to hold hex values (AGENTS.md).
//
// Ink & Signal (mockup 01): every surface, line, text level and status colour of a theme is mixed from its
// palette (`InkPalette`), once, the first time a preset's colors are read (`THEME_OPTIONS`): nothing is computed while rendering.
// The Monokai palettes are the filters' own; Hoorse Dark and OpenCode Dark have no Monokai palette, so their inputs
// are their own surface, text and status colours. The colour maths is src/ui/color.ts.

import { type IdentityColorName } from "../core/model/identity-colors";
import { contrastRatio, flattenColorOver, hexColorWithAlpha, opaqueStep, translucentStep } from "./color";
import { trustme } from "#trustme";

export const baseColors = {
  white: "#ffffff",
  black: "#000000",
  blue: { 300: "#93c5fd" },
  green: { 500: "#22c55e" },
  red: { 300: "#fca5a5", 500: "#ef4444" },
  amber: { 500: "#f59e0b" },
} as const;

interface MonokaiPalette {
  background: string;
  text: string;
  dimmed: string;
  red: string;
  orange: string;
  yellow: string;
  green: string;
  cyan: string;
  purple: string;
}

const spectrum: MonokaiPalette = {
  background: "#222222",
  text: "#f7f1ff",
  dimmed: "#8b888f",
  red: "#fc618d",
  orange: "#fd9353",
  yellow: "#fce566",
  green: "#7bd88f",
  cyan: "#5ad4e6",
  purple: "#948ae3",
};

const proPalette: MonokaiPalette = {
  background: "#2d2a2e",
  text: "#fcfcfa",
  dimmed: "#939293",
  red: "#ff6188",
  orange: "#fc9867",
  yellow: "#ffd866",
  green: "#a9dc76",
  cyan: "#78dce8",
  purple: "#ab9df2",
};

// The other dark filters, as Monokai Pro's own editor theme (2.0.18) has them.
const machinePalette: MonokaiPalette = {
  background: "#273136",
  text: "#f2fffc",
  dimmed: "#8b9798",
  red: "#ff6d7e",
  orange: "#ffb270",
  yellow: "#ffed72",
  green: "#a2e57b",
  cyan: "#7cd5f1",
  purple: "#baa0f8",
};

const octagonPalette: MonokaiPalette = {
  background: "#282a3a",
  text: "#eaf2f1",
  dimmed: "#888d94",
  red: "#ff657a",
  orange: "#ff9b5e",
  yellow: "#ffd76d",
  green: "#bad761",
  cyan: "#9cd1bb",
  purple: "#c39ac9",
};

const ristrettoPalette: MonokaiPalette = {
  background: "#2c2525",
  text: "#fff1f3",
  dimmed: "#948a8b",
  red: "#fd6883",
  orange: "#f38d70",
  yellow: "#f9cc6c",
  green: "#adda78",
  cyan: "#85dacc",
  purple: "#a8a9eb",
};

const darkerPalette: MonokaiPalette = {
  ...spectrum,
  background: "#1e1e1e",
  // Spectrum's #f7f1ff neutralised at the same OKLab lightness (#f7f1ff L 0.96682, #f4f4f4 L 0.96715), so
  // Darker's near-white text, tones, lines and surfaces turn neutral while Even Darker/Darkest keep Spectrum's lavender.
  text: "#f4f4f4",
};

const MONOKAI_PALETTES = {
  pro: proPalette,
  // Monokai Pro Dark (Hoorse): Pro's palette on a neutral #222222 with neutral #fcfcfc text, four steps brighter
  // than Darker's #1e1e1e; every surface, text tone, line and guide then derives neutral from the page and text.
  // A theme's page is its background a quarter to black (`monokaiInk`), so the chat and the sidebar share it.
  // Monokai syntax and status signals stay Pro's own (the syntax comment keeps the palette's #939293).
  proDark: { ...proPalette, background: "#222222", text: "#fcfcfc" },
  darker: darkerPalette,
  // Hoorse's Even Darker (the owner's Warp theme): Spectrum on #1b1b1b.
  evenDarker: { ...spectrum, background: "#1b1b1b" },
  darkest: { ...spectrum, background: "#191919" },
  machine: machinePalette,
  octagon: octagonPalette,
  ristretto: ristrettoPalette,
  spectrum,
} satisfies Record<string, MonokaiPalette>;

/** Mixes two `#rrggbb` colors channel by channel in sRGB (CSS `color-mix(in srgb, …)`); `amount` 0 is `from`, 1 is `to`. */
function mixColor(from: string, to: string, amount: number): string {
  return `#${[1, 3, 5]
    .map((offset) => {
      const start = Number.parseInt(from.slice(offset, offset + 2), 16);
      const end = Number.parseInt(to.slice(offset, offset + 2), 16);
      return Math.round(start + (end - start) * amount)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/** What a theme's colours are mixed from: its page, its text tones and six signal colours. */
export interface InkPalette {
  /** A light page with dark text; unset is a dark theme (every Hoorse preset). The mixing runs the same way for both. */
  scheme?: "light";
  /** The page: the chat, the sidebar, the phone drawer and the side panel share it; the raised surfaces mix from it. */
  background: string;
  text: string;
  /** `foregroundMuted` (lifted to AA on surface2): meta lines, ages, placeholders' neighbours. */
  dimmed: string;
  /** The weight of every line and ring (`LINES`); unset is faint. */
  lines?: "strong";
  red: string;
  orange: string;
  yellow: string;
  green: string;
  cyan: string;
  purple: string;
  /** The one primary fill (Accept, Next, Send) and the selected row's edge. */
  accent: string;
  accentBright: string;
  accentForeground: string;
  /** The fill of a destructive confirmation's button. */
  destructive: string;
  /**
   * Code colours that are not the Monokai mapping's (`buildInkColors`): OpenCode Dark's are all its own, and Darker
   * keeps Spectrum's #8b888f comment while its muted text input is neutral #8a8a8a.
   */
  syntax?: Partial<Record<keyof SyntaxColors, string>>;
  /**
   * When set (the Monokai themes), the idle status, its dot and pill use this soft yellow (`idleYellow`) instead of the
   * palette's yellow, so idle reads as resting next to the saturated warning orange and stays apart from Done's grey;
   * without it the palette's yellow is the idle signal (Hoorse Dark, Trustme).
   */
  idleSignal?: string;
  /**
   * The grey of the idle-or-neutral tokens (`statusNeutral`, `statusPillNeutral`: the Work count, the "Attention" row,
   * the machine Swap ring) in the Monokai themes: the theme's text mixed into its page, what idle was before it took
   * `idleSignal`'s yellow. Without it they use the palette's yellow on its 11 % tint (Hoorse Dark, Trustme), as idle did.
   */
  neutralSignal?: string;
  /** When true (Pro, Even Darker, Darkest, Pro Dark, Darker), selected option rows and chosen settings rows take the theme's own text tints and rings, not the accent's. */
  neutralSelection?: boolean;
}

/** How far `idleYellow` settles the palette's yellow toward the theme's resting grey. */
const IDLE_YELLOW_SETTLE = 0.25;

/**
 * Idle's soft yellow: the Monokai palette's yellow settled 25 % toward the grey that was idle's signal (the theme's text
 * mixed `greyMix` into its background). Less saturated than the status colours (Monokai Pro's #ffd866 keeps about
 * 0.7 of its saturation, the orange warning 0.96), so it reads as at rest, not as a warning, and it differs from
 * Done's grey by hue as well as lightness.
 */
function idleYellow(palette: MonokaiPalette, greyMix = 0.7): string {
  return mixColor(palette.yellow, mixColor(palette.background, palette.text, greyMix), IDLE_YELLOW_SETTLE);
}

/** How far a status pill's label is mixed toward the pill's own tinted fill: a little dimmer than the status dot. */
const PILL_TEXT_DIM = 0.18;

/**
 * A status pill's label: its signal mixed `PILL_TEXT_DIM` toward the pill's own fill (its tint over `surface2`,
 * the lightest surface a pill sits on), so it reads a little dimmer than the dot. Kept at WCAG AA (4.5 : 1) on
 * that pill: a dimmed colour that falls short, or a signal that already did, is lifted toward the theme's
 * foreground just enough.
 */
function pillText(signal: string, tint: string, background: string, foreground: string): string {
  const fill = flattenColorOver(background, tint);
  const dimmed = contrastRatio(fill, signal) < 4.5 ? signal : mixColor(signal, fill, PILL_TEXT_DIM);
  return opaqueStep(fill, dimmed, foreground, 4.5);
}

// The 1px indent guide beside an open folder's rows, as WCAG contrast on the sidebar. The guide is
// the foreground made translucent rather than a solid token, so it keeps this weight on the hover
// fill and on the side panel's surface, and every theme draws it equally.
const TREE_GUIDE_CONTRAST = 1.35;

// How far a code well is mixed from the page toward black. The page is the sidebar's colour, so the well steps
// down from it (Darker: #171717 to #121212, about the step the well kept under the old #1e1e1e page).
const WELL_DEPTH = 0.2;
/** How far the shell behind the window's panes sinks under the page (toward black). */
const SHELL_DEPTH = 0.5;

/**
 * How much text is in a line: `line` (`border`) and `accent` (`borderAccent`) over any surface, `ring` and
 * `accentRing` where a filled box's ring is flattened over the page. The faint rings are a step over the lines: at
 * 4 % a ring is surface1, the box's own fill, and is gone. Trustme keeps the strong lines: its light theme needs them.
 */
const LINES = {
  faint: { line: 0.04, ring: 0.055, accent: 0.07, accentRing: 0.075 },
  strong: { line: 0.075, ring: 0.075, accent: 0.13, accentRing: 0.13 },
} as const;

/**
 * A theme's tokens from its palette (mockup 01's `--s1`…`--t3`, `--line`, `--well`): surfaces are the text mixed
 * into the page (4, 7.5, 11 and 20 %), lines the text at the scheme's `LINES`, text levels
 * 94 % (`foreground`), 86 % (`foregroundUnselected`) and 70 % (`foregroundSecondary`), and every status and diff
 * colour one of the six signals.
 */
export function buildInkColors(ink: InkPalette) {
  const tone = (amount: number) => mixColor(ink.background, ink.text, amount);
  const side = (amount: number) => mixColor(ink.background, ink.text, amount);
  const alpha = hexColorWithAlpha;
  const foreground = tone(0.94);
  const surface1 = tone(0.04);
  const surface2 = tone(0.075);
  const surface3 = tone(0.11);
  // Text-only reds, lifted toward the foreground just enough for AA: destructiveText on surface3 (the lightest
  // surface error text sits on; the Dark fill red was 2.76-3.95 : 1 as text) and the danger text on surface2 (the
  // lightest surface a diff stat, the composer pill and an error row sit on; Monokai Pro's red was 3.91 : 1 there).
  // The fills (destructive, statusDanger), the dots and the syntax red stay the palette's own.
  const destructiveText = opaqueStep(surface3, ink.destructive, foreground, 4.5);
  const dangerText = opaqueStep(surface2, ink.red, foreground, 4.5);
  // The bolder orange for usage over 85% (and under danger): the palette orange deepened and saturated
  // toward a strong orange, #ff6600; as text it is lifted toward amber, #ffb800, just enough to keep at
  // least the warning's contrast on surface2 (the lightest surface usage figures sit on).
  // A light theme's orange is already dark: it deepens less and, as text, is lifted toward its own text colour.
  const light = ink.scheme === "light";
  const statusWarningStrong = mixColor(ink.orange, "#ff6600", light ? 0.35 : 0.65);
  const statusWarningStrongText = opaqueStep(
    surface2,
    statusWarningStrong,
    light ? ink.text : "#ffb800",
    contrastRatio(surface2, ink.orange),
  );
  const lines = LINES[ink.lines ?? "faint"];
  const border = alpha(ink.text, lines.line);
  const borderAccent = alpha(ink.text, lines.accent);
  const ring = flattenColorOver(ink.background, alpha(ink.text, lines.ring));
  const foregroundMuted = opaqueStep(surface2, ink.dimmed, ink.text, 4.5);
  // Pills: each signal on its own tint; the label a little dimmer, kept at AA on that fill.
  const successTint = alpha(ink.green, 0.12);
  const dangerTint = alpha(ink.red, 0.13);
  const warningTint = alpha(ink.orange, 0.13);
  const runningTint = alpha(ink.cyan, 0.12);
  const idleSignal = ink.idleSignal ?? ink.yellow;
  const idleTint = alpha(idleSignal, 0.11);
  const neutralSignal = ink.neutralSignal ?? ink.yellow;
  const neutralTint = ink.neutralSignal ? alpha(ink.text, 0.07) : alpha(ink.yellow, 0.11);
  const mutedTint = alpha(ink.text, 0.07);
  // Selected option rows (radio / checkbox) and chosen settings rows: the accent's fill and ring normally;
  // the theme's own text tints in Pro, Even Darker, Darkest, Pro Dark and Darker, where yellow is only the accent.
  const selectionTint = ink.neutralSelection ? alpha(ink.text, 0.08) : alpha(ink.accent, 0.08);
  const selectionBorder = ink.neutralSelection ? alpha(ink.text, 0.35) : alpha(ink.accent, 0.35);
  const choiceTint = ink.neutralSelection ? alpha(ink.text, 0.06) : alpha(ink.accent, 0.06);
  return {
    surface0: ink.background,
    surface1,
    surface2,
    surface3,
    surface4: tone(0.2),
    surfaceSidebar: ink.background,
    surfaceSidebarHover: side(0.04),
    surfaceSidebarSelected: side(0.07),
    surfaceFolder: surface1,
    /** Behind the window's panes: the gaps between them and round them (app/layout/panes.ts). */
    surfaceShell: mixColor(ink.background, "#000000", SHELL_DEPTH),
    /** Code blocks, diffs and command output: the page mixed `WELL_DEPTH` toward black, a recess under the page. */
    surfaceWell: mixColor(ink.background, "#000000", WELL_DEPTH),
    treeGuide: translucentStep(ink.background, ink.text, TREE_GUIDE_CONTRAST),
    /** Hover and press fills over any surface: the text at 4 %, the surface's next step (the mockup's `:hover` `--s1`). */
    interactionHighlight: alpha(ink.text, 0.04),

    foreground,
    /** A list's unselected titles (the mockup's sidebar rows): 86 %, a step under `foreground`. */
    foregroundUnselected: tone(0.86),
    foregroundSecondary: tone(0.7),
    // t3 (meta, ages, glyphs): the palette's dim tone, lifted toward the text where it would miss WCAG AA (4.5 : 1)
    // on surface2, the lightest surface text sits on (menus, popovers, hovered rows).
    foregroundMuted,

    border,
    borderAccent,
    // A filled box's ring (a card, the composer, a chip, a settings group): the line flattened over what the box sits
    // on. Mockup 01 draws these rings as a box-shadow outside the box, over the page; a border sits inside, over the
    // box's own lighter fill, where the same share of text reads up to twice as strong.
    borderOverPage: ring,
    borderAccentOverPage: flattenColorOver(ink.background, alpha(ink.text, lines.accentRing)),
    borderOverSidebar: ring,
    // Markdown tables: opaque, because iOS strokes each cell's outline and a translucent line's coats brighten
    // where grid lines cross; the line over the header's surface2, the lightest surface it crosses.
    tableGrid: flattenColorOver(surface2, border),

    accent: ink.accent,
    accentBright: ink.accentBright,
    accentForeground: ink.accentForeground,
    /** A selected option row's fill (8 %) and ring (35 %), and a chosen settings row's fill (6 %). */
    selectionTint,
    selectionBorder,
    choiceTint,

    destructive: ink.destructive,
    destructiveText,
    destructiveForeground: "#ffffff",
    success: ink.accent,

    background: ink.background,

    diffAddition: ink.green,
    diffDeletion: dangerText,
    // The line and changed-word fills (the gallery sample and the settings preview; tool-call diffs draw NSH's own).
    diffAddLine: alpha(ink.green, 0.11),
    diffRemoveLine: alpha(ink.red, 0.11),
    diffAddHighlight: alpha(ink.green, 0.24),
    diffRemoveHighlight: alpha(ink.red, 0.26),

    statusSuccess: ink.green,
    statusDanger: ink.red,
    statusDangerText: dangerText,
    statusWarning: ink.orange,
    statusWarningStrong,
    statusWarningStrongText,
    statusMerged: ink.purple,
    statusIdle: idleSignal,
    statusNeutral: neutralSignal,
    statusRunning: ink.cyan,
    statusWarningTint: alpha(ink.orange, 0.16),

    // Pills: the signal on its own tint (`StatusBadge`); the muted pill is the text at 7 %.
    statusPillSuccess: pillText(ink.green, successTint, surface2, foreground),
    statusPillDanger: pillText(ink.red, dangerTint, surface2, foreground),
    statusPillWarning: pillText(ink.orange, warningTint, surface2, foreground),
    statusPillRunning: pillText(ink.cyan, runningTint, surface2, foreground),
    statusPillWaiting: pillText(ink.cyan, runningTint, surface2, foreground),
    statusPillIdle: pillText(idleSignal, idleTint, surface2, foreground),
    statusPillNeutral: pillText(neutralSignal, neutralTint, surface2, foreground),
    statusPillSuccessTint: successTint,
    statusPillDangerTint: dangerTint,
    statusPillWarningTint: warningTint,
    statusPillRunningTint: runningTint,
    statusPillWaitingTint: runningTint,
    statusPillMutedTint: mutedTint,
    statusPillIdleTint: idleTint,

    statusDotSuccess: ink.green,
    statusDotDanger: ink.red,
    statusDotWarning: ink.orange,
    statusDotRunning: ink.cyan,
    statusDotWaiting: ink.cyan,

    // Markdown's text selection.
    terminal: { selectionBackground: light ? alpha(ink.cyan, 0.3) : "rgba(255, 255, 255, 0.2)" },

    // Code colours (NSH's theme `syntax` group, #6065): Monokai Pro's mapping, from this theme's own palette:
    // keyword red, string yellow, title (function and class names) green, attribute (parameters) orange italic,
    // number purple, comment the palette's dim tone italic, type cyan. NSH ec27ee3 accepts only comment, keyword,
    // string, number, title, attribute, type and operator: there is no separate key for diff inserted/deleted
    // lines or storage-type keywords, so a diff's added lines take string (yellow), its removed lines keep NSH's
    // built-in red, and word operators follow keyword when `operator` is unset.
    syntax: {
      comment: { color: ink.syntax?.comment ?? ink.dimmed, font_style: "italic" as const },
      keyword: { color: ink.syntax?.keyword ?? ink.red },
      string: { color: ink.syntax?.string ?? ink.yellow },
      number: { color: ink.syntax?.number ?? ink.purple },
      title: { color: ink.syntax?.title ?? ink.green },
      attribute: { color: ink.syntax?.attribute ?? ink.orange, font_style: "italic" as const },
      type: { color: ink.syntax?.type ?? ink.cyan },
    },
  };
}

/** One kind of code token in the theme's `syntax` group: a colour, and optionally italic and a weight. */
export interface SyntaxStyle {
  color: string;
  font_style?: "italic" | "normal";
  font_weight?: number;
}

/** The theme's `syntax` group: the kinds of code token NSH colours (#6065). */
export type SyntaxColors = Record<"comment" | "keyword" | "string" | "number" | "title" | "attribute" | "type", SyntaxStyle>;

export type SemanticColors = ReturnType<typeof buildInkColors>;

/** A Monokai Pro filter's inputs: its page is the filter's own a quarter of the way to black (Pro's `#221f22`), the colour its sidebar has always had. */
function monokaiInk(palette: MonokaiPalette): InkPalette {
  const background = mixColor(palette.background, "#000000", 0.25);
  return {
    background,
    text: palette.text,
    dimmed: palette.dimmed,
    red: palette.red,
    orange: palette.orange,
    yellow: palette.yellow,
    green: palette.green,
    cyan: palette.cyan,
    purple: palette.purple,
    accent: palette.yellow,
    accentBright: palette.yellow,
    accentForeground: background,
    destructive: "#d8847b",
  };
}

/**
 * A Monokai preset with a soft-yellow idle and text-tinted selection chrome: the idle status/pill/dots use
 * `idleYellow`, and selectionTint/selectionBorder/choiceTint use the theme's text colour. Its background, surfaces
 * and text tint stay the theme's own (no neutral text or surfaces).
 */
function textChromeInk(palette: MonokaiPalette): InkPalette {
  const ink = monokaiInk(palette);
  return {
    ...ink,
    idleSignal: idleYellow(palette),
    neutralSignal: mixColor(ink.background, ink.text, 0.7),
    neutralSelection: true,
  };
}

/** Hoorse Dark: subtle teal-green tint; its signals are its status-dot colours, its primary the green fill. */
const hoorseDarkInk: InkPalette = {
  background: "#141716",
  text: "#fafafa",
  dimmed: "#A1A5A4",
  red: "#f7796d",
  orange: "#db932e",
  yellow: "#fbbf24",
  green: "#35c264",
  cyan: "#5caaf6",
  purple: "#a890d5",
  accent: "#20744A",
  accentBright: "#7ccba0",
  accentForeground: "#ffffff",
  destructive: "#c64f43",
};

/**
 * Monokai Pro Dark: Pro's palette on the neutral #222222 page with neutral #fcfcfc text. Its chrome stays neutral:
 * selected-option rows take neutral fills/rings, and the idle status is the soft `idleYellow`, not the accent's full
 * yellow (the accent stays on primary fills, active toggles, focus, links, brand tick).
 */
const proDarkInk: InkPalette = {
  ...monokaiInk(MONOKAI_PALETTES.proDark),
  idleSignal: idleYellow(MONOKAI_PALETTES.proDark),
  neutralSignal: mixColor(MONOKAI_PALETTES.proDark.background, MONOKAI_PALETTES.proDark.text, 0.7),
  neutralSelection: true,
};

/**
 * Monokai Pro Darker (the app default): Spectrum on #1e1e1e with neutral #f4f4f4 text, neutral #8a8a8a muted
 * text and neutral selection chrome; syntax comments keep Spectrum's #8b888f and yellow stays only the accent.
 */
const darkerInk: InkPalette = {
  ...monokaiInk(MONOKAI_PALETTES.darker),
  dimmed: "#8a8a8a",
  syntax: { comment: MONOKAI_PALETTES.darker.dimmed },
  idleSignal: idleYellow(MONOKAI_PALETTES.darker),
  neutralSignal: mixColor(MONOKAI_PALETTES.darker.background, MONOKAI_PALETTES.darker.text, 0.7),
  neutralSelection: true,
};

/** Monokai Pro, Even Darker and Darkest: own tint and surfaces, soft-yellow idle and text-tinted selection chrome. */
const proInk = textChromeInk(MONOKAI_PALETTES.pro);
const evenDarkerInk = textChromeInk(MONOKAI_PALETTES.evenDarker);
/**
 * Monokai Pro Darkest's neutral grey is one step lighter than the other two (0.74, not 0.7): the Work count's label
 * keeps 4.6 : 1 on surface2, the lightest surface it sits on (4.5 : 1 at 0.7).
 */
const darkestInk: InkPalette = {
  ...textChromeInk(MONOKAI_PALETTES.darkest),
  neutralSignal: mixColor(MONOKAI_PALETTES.darkest.background, MONOKAI_PALETTES.darkest.text, 0.74),
};

/**
 * OpenCode Dark: the dark side of the OpenCode app's own theme (its `oc-2.json`): neutral greys on #161616, its state
 * colours as the signals, its blue as the accent, and its code colours. Chrome is neutral there, so selection and the
 * counts are too. Its faint text (#808080) is the muted tone, lifted to AA like every theme's.
 */
const openCodeInk: InkPalette = {
  background: "#161616",
  text: "#fafafa",
  dimmed: "#808080",
  red: "#f17471",
  orange: "#ffa478",
  yellow: "#f2cf76",
  green: "#6bd586",
  cyan: "#7698fd",
  purple: "#9e99f7",
  accent: "#3b5cf6",
  accentBright: "#a2bcff",
  accentForeground: "#ffffff",
  destructive: "#d92e3c",
  syntax: {
    comment: "#aeaeae",
    keyword: "#f799c6",
    string: "#96e3a6",
    number: "#93e9f6",
    title: "#f799c6",
    attribute: "#ffc1a4",
    type: "#9e99f7",
  },
  neutralSignal: mixColor("#161616", "#fafafa", 0.7),
  neutralSelection: true,
};

export type ThemePreference =
  | "trustme"
  | "trustmeLight"
  | "dark"
  | "openCodeDark"
  | "monokaiPro"
  | "monokaiProDark"
  | "monokaiDarker"
  | "monokaiEvenDarker"
  | "monokaiDarkest"
  | "monokaiMachine"
  | "monokaiOctagon"
  | "monokaiRistretto"
  | "monokaiSpectrum";

export interface ThemeOption {
  name: ThemePreference;
  /** The label of Settings › Appearance › Theme. */
  label: string;
  group: "primary" | "variant";
  /** The app's colour scheme while the theme is on (the store sets it; every Hoorse preset is dark). */
  scheme: "light" | "dark";
  colors: SemanticColors;
}

/**
 * One preset. Its colors are mixed from `ink` the first time they are read and kept: the app draws one theme, so the
 * other presets cost nothing until Settings › Appearance lists them.
 */
function preset(name: ThemePreference, label: string, group: ThemeOption["group"], ink: InkPalette): ThemeOption {
  let colors: SemanticColors | undefined;
  return {
    name,
    label,
    group,
    scheme: ink.scheme ?? "dark",
    get colors() {
      return (colors ??= buildInkColors(ink));
    },
  };
}

/**
 * The theme presets, in the picker's order (`THEME_OPTIONS`); labels are shown in the appearance settings. A Trustme build
 * offers its own two and none of Hoorse's. `trustme` is the first Trustme theme, which is dark and was its only one, so a
 * saved `trustme` keeps its colours.
 */
export const THEME_OPTIONS: readonly ThemeOption[] = trustme
  ? [
      preset("trustmeLight", "Trustme Light", "primary", trustme.lightInk),
      preset("trustme", "Trustme Dark", "primary", trustme.ink),
    ]
  : [
      preset("dark", "Dark", "primary", hoorseDarkInk),
      preset("openCodeDark", "OpenCode Dark", "primary", openCodeInk),
      preset("monokaiPro", "Monokai Pro", "variant", proInk),
      preset("monokaiProDark", "Monokai Pro Dark", "variant", proDarkInk),
      preset("monokaiDarker", "Monokai Pro Darker", "variant", darkerInk),
      preset("monokaiEvenDarker", "Monokai Pro Even Darker", "variant", evenDarkerInk),
      preset("monokaiDarkest", "Monokai Pro Darkest", "variant", darkestInk),
      preset("monokaiMachine", "Monokai Pro Machine", "variant", textChromeInk(MONOKAI_PALETTES.machine)),
      preset("monokaiOctagon", "Monokai Pro Octagon", "variant", textChromeInk(MONOKAI_PALETTES.octagon)),
      preset("monokaiRistretto", "Monokai Pro Ristretto", "variant", textChromeInk(MONOKAI_PALETTES.ristretto)),
      preset("monokaiSpectrum", "Monokai Pro Spectrum", "variant", textChromeInk(MONOKAI_PALETTES.spectrum)),
    ];

/** New installs and invalid saved choices. */
export const DEFAULT_THEME_PREFERENCE: ThemePreference = trustme ? "trustme" : "monokaiDarker";

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && THEME_OPTIONS.some((option) => option.name === value);
}

// ---------------------------------------------------------------------------
// Identity colors. Order is load-bearing.
// ---------------------------------------------------------------------------

// The names live in core so the host palette uses the same list; the colours stay here (theme tokens).
export { DEFAULT_IDENTITY_COLOR_NAMES, IDENTITY_COLOR_NAMES, type IdentityColorName } from "../core/model/identity-colors";

export const IDENTITY_FOREGROUND_DARK: Record<IdentityColorName, string> = {
  // Exact colours kept as-is: stored host colours and projects name them.
  indigo: "#9299d5",
  violet: "#a392d5",
  pink: "#d87da3",
  red: "#d88381",
  orange: "#cc8f64",
  amber: "#b29d64",
  emerald: "#6cae96",
  teal: "#6cacab",
  sky: "#6aa6ce",
  blue: "#7ba1d5",
  // The additions at OKLCH lightness 0.63-0.92: every one reads ≥4.5:1 against every dark theme's side surface
  // (the initial's colour), and every pair involving an added colour is ≥0.08 ΔE OK (identity-colors.test.ts).
  periwinkle: "#acaffc",
  mauve: "#bb9eae",
  rose: "#faaad9",
  blush: "#fedbd5",
  coral: "#f8a189",
  stone: "#99866f",
  gold: "#d4b863",
  lime: "#ebe68e",
  forest: "#5e9a5d",
  mint: "#8fd8a7",
  aqua: "#aafcdf",
  lagoon: "#229aa5",
  cyan: "#51c6e1",
  azure: "#a9dcfd",
};

// ---------------------------------------------------------------------------
// Shadows (theme.shadow on web: `box-shadow: x y radius color`, shadowOpacity 1)
// ---------------------------------------------------------------------------

/**
 * The keyboard focus ring: Hoorse Dark's accent hue, lightened so it clears 3 : 1 on the dialog surface
 * (surface1), the page (surface0), menus (surface2), the sidebar and the code well in every theme (#25855a
 * was 2.76 : 1 on Monokai Pro's dialog surface). The Dark accent fill itself is unchanged.
 */
export const FOCUS_RING_COLOR = "#2a9768";

/**
 * The box shadows (nsh.json `tailwind.shadow`: `shadow-sm` / `-md` / `-lg`): theme.ts `darkShadow` for the popups'
 * `sm` and `md`; `lg` is the raised surface over the transcript (the docked cards, the wide composer, the panel
 * dialog), the Ink & Signal mockup's card shadow, cast below the surface and drawn in under its sides.
 */
export const SHADOWS = {
  sm: "0px 2px 4px rgba(0, 0, 0, 0.25)",
  md: "0px 4px 8px rgba(0, 0, 0, 0.20)",
  lg: "0px 14px 34px -14px rgba(0, 0, 0, 0.60)",
} as const;

export type ShadowLevel = keyof typeof SHADOWS;

/**
 * theme.ts `darkShadow`'s `elevation`, its Android branch: React Native draws only the material elevation on
 * Android (`shadowOffset` and `shadowRadius` are iOS's; `shadowColor` only tints the elevation there), while the
 * Mac (RN-web) and iOS draw the shadow from `shadowColor` / `shadowOffset` / `shadowRadius`. Pass it as
 * `android={{ elevation: SHADOW_ELEVATION.md }}` with `SHADOW_CLASS.md`.
 */
export const SHADOW_ELEVATION = { sm: 2, md: 8, lg: 8 } as const satisfies Record<ShadowLevel, number>;

/**
 * A surface's shadow class on every platform: the box shadow on the Mac and iOS, none on Android, where the
 * view takes `SHADOW_ELEVATION` instead (`class={cx(…, SHADOW_CLASS.md)} android={{ elevation: SHADOW_ELEVATION.md }}`).
 */
export const SHADOW_CLASS = {
  sm: "shadow-sm android:shadow-none",
  md: "shadow-md android:shadow-none",
  lg: "shadow-lg android:shadow-none",
} as const satisfies Record<ShadowLevel, string>;

/** The gallery's placeholder pictures: GitHub's dark code colors, kept for that sample art only. */
export const SAMPLE_ART_COLORS = {
  keyword: "#ff7b72",
  string: "#a5d6ff",
  number: "#79c0ff",
  function: "#d2a8ff",
  class: "#ffa657",
  tag: "#7ee787",
} as const;
