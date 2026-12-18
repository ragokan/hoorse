// The theme tables (catalog, Ink & Signal's mixes, lines, signals, the
// Markdown table grid and the tree indent guides).
//   nsh test src/ui/tokens.test.ts
import { expect, test } from "nsh/test";
import { DEFAULT_APPEARANCE_SETTINGS } from "./appearance/settings";
import { buildThemeTokens } from "./appearance/theme";
import { flattenColorOver, oklabLightness, parseHexColor } from "./color";
import { STATUS_PRESENTATION } from "./controls/status";
import { FOCUS_RING_COLOR, isThemePreference, SHADOW_CLASS, SHADOW_ELEVATION, SHADOWS, THEME_OPTIONS, type ThemePreference } from "./tokens";

const byName = (name: string) => THEME_OPTIONS.find((option) => option.name === name)!.colors as unknown as Record<string, string>;

/** OKLab lightness and chroma of a hex colour, for comparing two colours' strength. */
function oklch(hex: string): { L: number; C: number } {
  const [r, g, b] = parseHexColor(hex)!.map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!);
  const m = Math.cbrt(0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!);
  const s = Math.cbrt(0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, C: Math.hypot(a, bb) };
}

function contrastRatio(first: string, second: string): number {
  const luminance = (hex: string) =>
    [1, 3, 5]
      .map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

/** R, G, B channels (0-255) of a hex or rgb()/rgba() token. */
function rgbChannels(color: string): number[] {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) return [0, 2, 4].map((offset) => Number.parseInt(hex[1]!.slice(offset, offset + 2), 16));
  const rgba = /^rgba?\((\d+), (\d+), (\d+)/.exec(color);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
  throw new Error(`Expected a hex or rgba() colour, received ${color}`);
}

/** A colour's sRGB channel spread: 0 for a pure neutral grey, higher for tinted fills, text and lines. */
function chroma(color: string): number {
  const channels = rgbChannels(color);
  return Math.max(...channels) - Math.min(...channels);
}

/** Paints an `rgba()` token over a hex surface, as the renderer does. */
function paintOver(surface: string, rgba: string): string {
  const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(rgba);
  if (!match) throw new Error(`Expected an rgba() token, received ${rgba}`);
  const alpha = Number(match[4]);
  return `#${[1, 3, 5]
    .map((offset, index) => {
      const under = parseInt(surface.slice(offset, offset + 2), 16);
      return Math.round(under + (Number(match[index + 1]) - under) * alpha)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/** Chrome tokens that must stay neutral grey (chroma <= 2) in the neutralised themes. */
const NEUTRAL_TOKENS = [
  "surface0",
  "surface1",
  "surface2",
  "surface3",
  "surface4",
  "surfaceSidebar",
  "surfaceSidebarHover",
  "surfaceSidebarSelected",
  "surfaceFolder",
  "surfaceWell",
  "treeGuide",
  "interactionHighlight",
  "foreground",
  "foregroundUnselected",
  "foregroundSecondary",
  "foregroundMuted",
  "border",
  "borderAccent",
  "borderOverPage",
  "borderAccentOverPage",
  "borderOverSidebar",
  "tableGrid",
  "selectionTint",
  "selectionBorder",
  "choiceTint",
  "statusPillMutedTint",
] as const;

const NEUTRAL_SURFACES = ["surface0", "surface1", "surface2", "surface3", "surfaceWell"] as const;

test("the six dark theme choices, in their order, with their labels", () => {
  expect(THEME_OPTIONS.map((option) => option.name)).toEqual([
    "dark",
    "monokaiPro",
    "monokaiProDark",
    "monokaiDarker",
    "monokaiEvenDarker",
    "monokaiDarkest",
  ]);
  expect(THEME_OPTIONS.map((option) => option.name as string)).not.toContain("obsidian");
  expect(isThemePreference("obsidian")).toBe(false);
  expect(THEME_OPTIONS.find((option) => option.name === "monokaiProDark")!.label).toBe("Monokai Pro Dark");
  expect(isThemePreference("monokaiProDark")).toBe(true);
  expect(THEME_OPTIONS.find((option) => option.name === "monokaiDarkest")!.label).toBe("Monokai Pro Darkest");
  expect(THEME_OPTIONS.find((option) => option.name === "monokaiEvenDarker")!.label).toBe("Monokai Pro Even Darker");
});

test("Ink & Signal: surfaces and text levels are the text mixed into the page, which the sidebar shares", () => {
  const proDark = byName("monokaiProDark");
  const darker = byName("monokaiDarker");
  const even = byName("monokaiEvenDarker");
  const darkest = byName("monokaiDarkest");
  // Monokai Pro Darker (the default): Spectrum's #1e1e1e a quarter to black, #171717, is the page and the sidebar; its
  // text is #f4f4f4 (Spectrum's #f7f1ff at the same OKLab lightness), so every surface, tone and line is neutral. The
  // surfaces mix 4 / 7.5 / 11 / 20 % toward the text, the well is the page 20 % toward black.
  expect(darker.surface0).toBe("#171717");
  expect(darker.surface1).toBe("#202020");
  expect(darker.surface2).toBe("#282828");
  expect(darker.surface3).toBe("#2f2f2f");
  expect(darker.surface4).toBe("#434343");
  expect(darker.surfaceSidebar).toBe("#171717");
  expect(darker.surfaceSidebarHover).toBe("#202020");
  expect(darker.surfaceSidebarSelected).toBe("#262626");
  expect(darker.surfaceWell).toBe("#121212");
  expect(darker.foreground).toBe("#e7e7e7");
  expect(darker.foregroundSecondary).toBe("#b2b2b2");
  // The neutral #8a8a8a (Spectrum's dimmed2 #8b888f at the same OKLab lightness, kept as the syntax comment) lifted to AA on surface2.
  expect(darker.foregroundMuted).toBe("#8e8e8e");
  expect(darker.accent).toBe("#fce566");
  expect(darker.accentForeground).toBe("#171717");
  // Pro's page is its own darker background, the page and the sidebar.
  expect(byName("monokaiPro").surface0).toBe("#222023");
  expect(byName("monokaiPro").surfaceSidebar).toBe("#222023");
  // Monokai Pro Dark: Pro's palette on a neutral #222222, a quarter to black (#1a1a1a) for the page and the
  // sidebar, every surface derived the same way (the well 20 % toward black).
  expect(proDark.surface0).toBe("#1a1a1a");
  expect(proDark.surface1).toBe("#232323");
  expect(proDark.surface2).toBe("#2b2b2b");
  expect(proDark.surface3).toBe("#333333");
  expect(proDark.surfaceSidebar).toBe("#1a1a1a");
  expect(proDark.surfaceWell).toBe("#151515");
  expect(proDark.accent).toBe("#ffd866");
  expect(oklabLightness(byName("monokaiPro").background!)).toBeGreaterThan(oklabLightness(proDark.background!));
  expect(oklabLightness(proDark.background!)).toBeGreaterThan(oklabLightness(darker.background!));
  expect(even.surface0).toBe("#141414");
  // The picker's swatch disc is each theme's page (surface0); its dot is the theme's bright accent.
  for (const option of THEME_OPTIONS) {
    expect(option.colors.surface0).toBe(option.colors.background);
    expect(option.colors.accentBright).toBeTruthy();
  }
  expect(byName("dark").accentBright).toBe("#7ccba0");
  expect(byName("monokaiPro").accentBright).toBe("#ffd866");
  expect(darkest.surface0).toBe("#131313");
  for (const [lighter, darkerTheme] of [[darker, even], [even, darkest]] as const) {
    expect(oklabLightness(darkerTheme.background!)).toBeLessThan(oklabLightness(lighter.background!));
    expect(oklabLightness(darkerTheme.surface1!)).toBeLessThan(oklabLightness(lighter.surface1!));
  }
  expect(contrastRatio(darkest.background!, "#000000")).toBeGreaterThanOrEqual(1.1);
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    // The chat page is the sidebar's colour; the code well is a recess under it (at least the 0.013 OKLab step Dark's
    // well had under its old page), and the raised surfaces step up from it.
    expect(c.surfaceSidebar).toBe(c.surface0);
    expect(oklabLightness(c.surface0!) - oklabLightness(c.surfaceWell!)).toBeGreaterThanOrEqual(0.013);
    const steps = [c.surfaceWell, c.surface0, c.surface1, c.surface2, c.surface3, c.surface4].map((s) => oklabLightness(s!));
    for (let i = 1; i < steps.length; i += 1) expect(steps[i]!).toBeGreaterThan(steps[i - 1]!);
    const text = [c.foregroundMuted, c.foregroundSecondary, c.foregroundUnselected, c.foreground].map((s) => oklabLightness(s!));
    for (let i = 1; i < text.length; i += 1) expect(text[i]!).toBeGreaterThan(text[i - 1]!);
  }
});


test("Monokai Pro Dark's page is neutral (#1a1a1a, R=G=B) and brighter than Darker's", () => {
  const proDark = byName("monokaiProDark");
  const darker = byName("monokaiDarker");
  expect(proDark.surface0).toBe("#1a1a1a");
  expect(proDark.background).toBe("#1a1a1a");
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  expect([channel(proDark.surface0!, 0), channel(proDark.surface0!, 1), channel(proDark.surface0!, 2)]).toEqual([26, 26, 26]);
  expect(oklabLightness(proDark.surface0!)).toBeGreaterThan(oklabLightness(darker.surface0!));
  expect(channel(proDark.surface0!, 0) - channel(darker.surface0!, 0)).toBe(3);
  // Body and dimmed text stay at AA on the new page (the dim tone is lifted on surface2 by the builder).
  expect(contrastRatio(proDark.foreground!, proDark.surface0!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(proDark.foregroundSecondary!, proDark.surface0!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(proDark.foregroundMuted!, proDark.surface0!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(proDark.foregroundMuted!, proDark.surface2!)).toBeGreaterThanOrEqual(4.5);
});

test("Monokai Pro Dark's neutral chrome: neutral text, lines and selected-option tokens; idle is a soft yellow and the accent stays the full yellow", () => {
  const option = THEME_OPTIONS.find((o) => o.name === "monokaiProDark")!;
  const c = option.colors as unknown as Record<string, string>;
  // Near-white text is neutral (#fcfcfc), so every tone, ring and guide mixed from it is a pure grey.
  expect(c.foreground).toBe("#eeeeee");
  expect(c.foregroundUnselected).toBe("#dcdcdc");
  expect(c.foregroundSecondary).toBe("#b8b8b8");
  expect(c.foregroundMuted).toBe("#939293");
  expect(c.surface4).toBe("#474747");
  expect(c.treeGuide).toBe("rgba(252, 252, 252, 0.104)");
  expect(c.interactionHighlight).toBe("rgba(252, 252, 252, 0.04)");
  expect(c.border).toBe("rgba(252, 252, 252, 0.075)");
  expect(c.borderAccent).toBe("rgba(252, 252, 252, 0.13)");
  expect(c.borderOverPage).toBe("#2b2b2b");
  expect(c.borderAccentOverPage).toBe("#373737");
  expect(c.borderOverSidebar).toBe("#2b2b2b");
  expect(c.tableGrid).toBe("#3b3b3b");
  // Idle is a soft yellow (the accent's yellow settled toward grey) on its own 11 % tint; Done keeps the grey muted tint.
  expect(c.statusIdle).toBe("#eed17b");
  expect(c.statusPillIdle).toBe("#cfb66e");
  expect(c.statusPillIdleTint).toBe("rgba(238, 209, 123, 0.11)");
  expect(c.statusPillMutedTint).toBe("rgba(252, 252, 252, 0.07)");
  // Selected option rows and chosen settings rows use neutral fills/rings.
  expect(c.selectionTint).toBe("rgba(252, 252, 252, 0.08)");
  expect(c.selectionBorder).toBe("rgba(252, 252, 252, 0.35)");
  expect(c.choiceTint).toBe("rgba(252, 252, 252, 0.06)");
  // Yellow stays where it is the accent: primary fills, active toggles, focus, links, brand tick.
  expect(c.accent).toBe("#ffd866");
  expect(c.accentBright).toBe("#ffd866");
  expect(c.accentForeground).toBe("#1a1a1a");
  // Status signals (success / warning / danger) and syntax keep their hues (comment is the Pro palette's own).
  expect(c.statusSuccess).toBe("#a9dc76");
  expect(c.statusWarning).toBe("#fc9867");
  expect(c.statusDanger).toBe("#ff6188");
  expect(option.colors.syntax).toEqual({
    comment: { color: "#939293", font_style: "italic" },
    keyword: { color: "#ff6188" },
    string: { color: "#ffd866" },
    number: { color: "#ab9df2" },
    title: { color: "#a9dc76" },
    attribute: { color: "#fc9867", font_style: "italic" },
    type: { color: "#78dce8" },
  });
  // Hoorse Dark keeps its accent-tinted selection tokens (byte-identical to the old bg-accent/8 etc.);
  // Monokai Pro, Even Darker and Darkest tint selection chrome from their own text colour, and idle is a soft yellow (below).
  expect(byName("dark").selectionTint).toBe("rgba(32, 116, 74, 0.08)");
  expect(byName("dark").choiceTint).toBe("rgba(32, 116, 74, 0.06)");
});

test("Monokai Pro Dark has no warm neutral fill, text or border (chroma <= 2)", () => {
  const c = byName("monokaiProDark");
  for (const token of NEUTRAL_TOKENS) {
    const spread = chroma(c[token]!);
    expect([token, spread, spread <= 2]).toEqual([token, spread, true]);
  }
  // Neutral option fills stay neutral once painted on every surface they sit on.
  for (const surface of NEUTRAL_SURFACES) {
    for (const token of ["selectionTint", "selectionBorder", "choiceTint"]) {
      const spread = chroma(paintOver(c[surface]!, c[token]!));
      expect([surface, token, spread, spread <= 2]).toEqual([surface, token, spread, true]);
    }
  }
  // The accent itself stays the warm Monokai yellow (153 is #ffd866's channel spread).
  expect(chroma(c.accent!)).toBe(153);
});

test("Monokai Pro Dark's chrome keeps body, muted and idle-pill text at WCAG AA", () => {
  const c = byName("monokaiProDark");
  for (const surface of ["surface0", "surface1", "surface2", "surfaceSidebar", "surfaceSidebarHover", "surfaceSidebarSelected", "surfaceWell"]) {
    expect([surface, "foreground", contrastRatio(c.foreground!, c[surface]!) >= 4.5]).toEqual([surface, "foreground", true]);
    expect([surface, "foregroundMuted", contrastRatio(c.foregroundMuted!, c[surface]!) >= 4.5]).toEqual([surface, "foregroundMuted", true]);
    const pill = paintOver(c[surface]!, c.statusPillIdleTint!);
    expect([surface, "statusPillIdle", contrastRatio(c.statusPillIdle!, pill) >= 4.5]).toEqual([surface, "statusPillIdle", true]);
  }
  expect(contrastRatio(c.foreground!, c.surface0!)).toBeGreaterThan(13);
  expect(contrastRatio(c.foregroundMuted!, c.surface2!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(c.statusPillIdle!, paintOver(c.surface2!, c.statusPillIdleTint!))).toBeGreaterThanOrEqual(4.5);
});

test("Monokai Pro Darker's neutral chrome: neutral text, surfaces, lines and selected-option tokens; idle is a soft yellow and the accent stays the full yellow", () => {
  const option = THEME_OPTIONS.find((o) => o.name === "monokaiDarker")!;
  const c = option.colors as unknown as Record<string, string>;
  // Near-white text is neutral #f4f4f4 (the same OKLab lightness as Spectrum's #f7f1ff), so every tone, ring,
  // guide and surface mixed from it is a pure grey.
  expect(c.surface0).toBe("#171717");
  expect(c.surface1).toBe("#202020");
  expect(c.surface2).toBe("#282828");
  expect(c.surface3).toBe("#2f2f2f");
  expect(c.surface4).toBe("#434343");
  expect(c.surfaceSidebar).toBe("#171717");
  expect(c.surfaceSidebarHover).toBe("#202020");
  expect(c.surfaceSidebarSelected).toBe("#262626");
  expect(c.surfaceFolder).toBe("#202020");
  expect(c.surfaceWell).toBe("#121212");
  expect(c.foreground).toBe("#e7e7e7");
  expect(c.foregroundUnselected).toBe("#d5d5d5");
  expect(c.foregroundSecondary).toBe("#b2b2b2");
  expect(c.foregroundMuted).toBe("#8e8e8e");
  expect(c.treeGuide).toBe("rgba(244, 244, 244, 0.111)");
  expect(c.interactionHighlight).toBe("rgba(244, 244, 244, 0.04)");
  expect(c.border).toBe("rgba(244, 244, 244, 0.075)");
  expect(c.borderAccent).toBe("rgba(244, 244, 244, 0.13)");
  expect(c.borderOverPage).toBe("#282828");
  expect(c.borderAccentOverPage).toBe("#343434");
  expect(c.borderOverSidebar).toBe("#282828");
  expect(c.tableGrid).toBe("#373737");
  // Idle is a soft yellow (the accent's yellow settled toward grey) on its own 11 % tint; Done keeps the grey muted tint.
  expect(c.statusIdle).toBe("#ead97a");
  expect(c.statusPillIdle).toBe("#cbbd6d");
  expect(c.statusPillIdleTint).toBe("rgba(234, 217, 122, 0.11)");
  expect(c.statusPillMutedTint).toBe("rgba(244, 244, 244, 0.07)");
  // Selected option rows and chosen settings rows use neutral fills/rings.
  expect(c.selectionTint).toBe("rgba(244, 244, 244, 0.08)");
  expect(c.selectionBorder).toBe("rgba(244, 244, 244, 0.35)");
  expect(c.choiceTint).toBe("rgba(244, 244, 244, 0.06)");
  // Yellow stays where it is the accent: primary fills, active toggles, focus, links, brand tick.
  expect(c.accent).toBe("#fce566");
  expect(c.accentBright).toBe("#fce566");
  expect(c.accentForeground).toBe("#171717");
  // Status signals (success / warning / danger) and syntax keep their hues; the syntax comment stays Spectrum's #8b888f.
  expect(c.statusSuccess).toBe("#7bd88f");
  expect(c.statusWarning).toBe("#fd9353");
  expect(c.statusDanger).toBe("#fc618d");
  expect(option.colors.syntax).toEqual({
    comment: { color: "#8b888f", font_style: "italic" },
    keyword: { color: "#fc618d" },
    string: { color: "#fce566" },
    number: { color: "#948ae3" },
    title: { color: "#7bd88f" },
    attribute: { color: "#fd9353", font_style: "italic" },
    type: { color: "#5ad4e6" },
  });
  // Even Darker and Darkest keep Spectrum's lavender text and own backgrounds/surfaces; only their selection
  // chrome changes to text tints and their idle to a soft yellow (checked in the next tests).
  expect(byName("monokaiEvenDarker").foreground).toBe("#e9e4f1");
  expect(byName("monokaiEvenDarker").surface0).toBe("#141414");
  expect(byName("monokaiDarkest").foreground).toBe("#e9e4f1");
  expect(byName("monokaiDarkest").surface0).toBe("#131313");
});

test("Monokai Pro Darker has no warm neutral fill, text or border (chroma <= 2)", () => {
  const c = byName("monokaiDarker");
  for (const token of NEUTRAL_TOKENS) {
    const spread = chroma(c[token]!);
    expect([token, spread, spread <= 2]).toEqual([token, spread, true]);
  }
  // Neutral option fills stay neutral once painted on every surface they sit on.
  for (const surface of NEUTRAL_SURFACES) {
    for (const token of ["selectionTint", "selectionBorder", "choiceTint"]) {
      const spread = chroma(paintOver(c[surface]!, c[token]!));
      expect([surface, token, spread, spread <= 2]).toEqual([surface, token, spread, true]);
    }
  }
  // The accent itself stays the warm Monokai yellow (150 is #fce566's channel spread).
  expect(chroma(c.accent!)).toBe(150);
});

test("Monokai Pro Darker's chrome keeps body, muted and idle-pill text at WCAG AA", () => {
  const c = byName("monokaiDarker");
  for (const surface of ["surface0", "surface1", "surface2", "surfaceSidebar", "surfaceSidebarHover", "surfaceSidebarSelected", "surfaceWell"]) {
    expect([surface, "foreground", contrastRatio(c.foreground!, c[surface]!) >= 4.5]).toEqual([surface, "foreground", true]);
    expect([surface, "foregroundMuted", contrastRatio(c.foregroundMuted!, c[surface]!) >= 4.5]).toEqual([surface, "foregroundMuted", true]);
    const pill = paintOver(c[surface]!, c.statusPillIdleTint!);
    expect([surface, "statusPillIdle", contrastRatio(c.statusPillIdle!, pill) >= 4.5]).toEqual([surface, "statusPillIdle", true]);
  }
  expect(contrastRatio(c.foreground!, c.surface0!)).toBeGreaterThan(13);
  expect(contrastRatio(c.foregroundMuted!, c.surface2!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(c.statusPillIdle!, paintOver(c.surface2!, c.statusPillIdleTint!))).toBeGreaterThanOrEqual(4.5);
});

test("Monokai Pro, Even Darker and Darkest take a soft-yellow idle and selection chrome from their own text colour, not the yellow accent", () => {
  const cases = [
    {
      name: "monokaiPro",
      text: [252, 252, 250],
      surface0: "#222023",
      surface1: "#2b292c",
      surface2: "#323133",
      surfaceSidebar: "#222023",
      foreground: "#efefed",
      foregroundUnselected: "#dddddc",
      foregroundSecondary: "#bbbaba",
      foregroundMuted: "#999899",
      treeGuide: "rgba(252, 252, 250, 0.101)",
      border: "rgba(252, 252, 250, 0.075)",
      accent: "#ffd866",
      statusSuccess: "#a9dc76",
      statusWarning: "#fc9867",
      statusDanger: "#ff6188",
      statusIdle: "#efd17c",
      statusPillIdle: "#d1b770",
      statusPillIdleTint: "rgba(239, 209, 124, 0.11)",
    },
    {
      name: "monokaiEvenDarker",
      text: [247, 241, 255],
      surface0: "#141414",
      surface1: "#1d1d1d",
      surface2: "#252526",
      surfaceSidebar: "#141414",
      foreground: "#e9e4f1",
      foregroundUnselected: "#d7d2de",
      foregroundSecondary: "#b3afb9",
      foregroundMuted: "#8d8a91",
      treeGuide: "rgba(247, 241, 255, 0.116)",
      border: "rgba(247, 241, 255, 0.075)",
      accent: "#fce566",
      statusSuccess: "#7bd88f",
      statusWarning: "#fd9353",
      statusDanger: "#fc618d",
      statusIdle: "#ead87b",
      statusPillIdle: "#cbbb6d",
      statusPillIdleTint: "rgba(234, 216, 123, 0.11)",
    },
    {
      name: "monokaiDarkest",
      text: [247, 241, 255],
      surface0: "#131313",
      surface1: "#1c1c1c",
      surface2: "#242425",
      surfaceSidebar: "#131313",
      foreground: "#e9e4f1",
      foregroundUnselected: "#d7d2de",
      foregroundSecondary: "#b3aeb8",
      foregroundMuted: "#8c8990",
      treeGuide: "rgba(247, 241, 255, 0.115)",
      border: "rgba(247, 241, 255, 0.075)",
      accent: "#fce566",
      statusSuccess: "#7bd88f",
      statusWarning: "#fd9353",
      statusDanger: "#fc618d",
      statusIdle: "#ead87b",
      statusPillIdle: "#cabb6d",
      statusPillIdleTint: "rgba(234, 216, 123, 0.11)",
    },
  ] as const;
  for (const item of cases) {
    const c = byName(item.name);
    const [r, g, b] = item.text;
    // Backgrounds, surfaces and text tint stay the theme's own: only idle and selection chrome change.
    for (const key of [
      "surface0",
      "surface1",
      "surface2",
      "surfaceSidebar",
      "foreground",
      "foregroundUnselected",
      "foregroundSecondary",
      "foregroundMuted",
      "treeGuide",
      "border",
      "accent",
      "statusSuccess",
      "statusWarning",
      "statusDanger",
    ] as const) {
      expect([item.name, key, c[key]]).toEqual([item.name, key, item[key]]);
    }
    // Idle status/dot, pill label and pill tint are a soft yellow, softer than the accent; Done's muted tint stays the text at 7 %.
    expect([item.name, c.statusIdle]).toEqual([item.name, item.statusIdle]);
    expect([item.name, c.statusIdle === c.accent]).toEqual([item.name, false]);
    expect([item.name, c.statusPillIdle]).toEqual([item.name, item.statusPillIdle]);
    expect([item.name, c.statusPillIdleTint]).toEqual([item.name, item.statusPillIdleTint]);
    expect([item.name, c.statusPillMutedTint]).toEqual([item.name, `rgba(${r}, ${g}, ${b}, 0.07)`]);
    // Selected-option fills/ring and chosen settings rows take the text's own tints, not the accent's yellow.
    expect([item.name, c.selectionTint]).toEqual([item.name, `rgba(${r}, ${g}, ${b}, 0.08)`]);
    expect([item.name, c.selectionBorder]).toEqual([item.name, `rgba(${r}, ${g}, ${b}, 0.35)`]);
    expect([item.name, c.choiceTint]).toEqual([item.name, `rgba(${r}, ${g}, ${b}, 0.06)`]);
    // Nothing selected reads yellow: blue stays at least red (the yellow accent drops blue far below red).
    for (const surface of NEUTRAL_SURFACES) {
      for (const token of ["selectionTint", "selectionBorder", "choiceTint"] as const) {
        const channels = rgbChannels(paintOver(c[surface]!, c[token]!));
        expect([item.name, surface, token, channels[2]! >= channels[0]! - 2]).toEqual([item.name, surface, token, true]);
      }
    }
  }
});

test("Monokai Pro, Even Darker and Darkest keep text and soft-yellow idle pills at WCAG AA on every surface", () => {
  for (const name of ["monokaiPro", "monokaiEvenDarker", "monokaiDarkest"]) {
    const c = byName(name);
    for (const surface of ["surface0", "surface1", "surface2", "surfaceSidebar", "surfaceSidebarHover", "surfaceSidebarSelected", "surfaceWell"]) {
      for (const text of ["foreground", "foregroundUnselected", "foregroundSecondary", "foregroundMuted"]) {
        expect([name, surface, text, contrastRatio(c[text]!, c[surface]!) >= 4.5]).toEqual([name, surface, text, true]);
      }
      const pill = paintOver(c[surface]!, c.statusPillIdleTint!);
      expect([name, surface, "statusPillIdle", contrastRatio(c.statusPillIdle!, pill) >= 4.5]).toEqual([name, surface, "statusPillIdle", true]);
    }
  }
});

test("Idle and Done resolve to different colours in every theme: the glyph, the pill label and the pill tint", () => {
  const key = (token: string) => token.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  const idle = STATUS_PRESENTATION.idle;
  const done = STATUS_PRESENTATION.done;
  // The badge variants map to these tokens (status.tsx `PILL_TEXT` / `PILL_FILL`): idle's own, muted for Done.
  expect([idle.badge, done.badge]).toEqual(["idle", "muted"]);
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    const pairs = [
      [c[key(idle.glyphColor)], c[key(done.glyphColor)]],
      [c.statusPillIdle, c.foregroundSecondary],
      [c.statusPillIdleTint, c.statusPillMutedTint],
    ] as const;
    for (const [idleColour, doneColour] of pairs) {
      expect([option.name, idleColour === doneColour]).toEqual([option.name, false]);
    }
    // Not a lightness nudge of the same grey: idle is a warm yellow (red and green well above blue) while Done is grey.
    const [r, g, b] = rgbChannels(c[key(idle.glyphColor)]!);
    expect([option.name, r! - b! >= 60 && g! - b! >= 50]).toEqual([option.name, true]);
    expect([option.name, chroma(c[key(done.glyphColor)]!) <= 12]).toEqual([option.name, true]);
  }
});

test("the Work count, the Attention row and the machine Swap ring keep the colours idle had before it turned yellow", () => {
  // They read statusNeutral / statusPillNeutral: idle's old grey in the Monokai themes, the palette's yellow in Dark.
  const expected: Record<string, readonly [string, string]> = {
    dark: ["#fbbf24", "#d9a725"],
    monokaiPro: ["#bbbaba", "#aaaaa9"],
    monokaiProDark: ["#bbbbbb", "#a4a4a4"],
    monokaiDarker: ["#b4b4b4", "#9e9e9e"],
    monokaiEvenDarker: ["#b3afb9", "#9d9aa2"],
    monokaiDarkest: ["#bdb9c3", "#a4a1a9"],
  };
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    expect([option.name, c.statusNeutral, c.statusPillNeutral]).toEqual([option.name, ...expected[option.name]!]);
  }
});

test("text levels meet WCAG AA (4.5 : 1) on every surface text sits on, in every theme", () => {
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    for (const surface of [c.surface0, c.surface1, c.surface2, c.surfaceSidebar, c.surfaceSidebarSelected, c.surfaceWell]) {
      for (const text of [c.foreground, c.foregroundUnselected, c.foregroundSecondary, c.foregroundMuted]) {
        expect(contrastRatio(text!, surface!)).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

test("every theme's lines are its text at 7.5 % (border) and 13 % (borderAccent)", () => {
  for (const option of THEME_OPTIONS) {
    const colors = option.colors as unknown as Record<string, string>;
    expect(colors.border).toMatch(/^rgba\(\d+, \d+, \d+, 0\.075\)$/);
    expect(colors.borderAccent).toMatch(/^rgba\(\d+, \d+, \d+, 0\.13\)$/);
  }
  expect(byName("monokaiDarker").border).toBe("rgba(244, 244, 244, 0.075)");
});

test("a filled box's ring is the line flattened over what the box sits on, where mockup 01's outside ring lands", () => {
  for (const option of THEME_OPTIONS) {
    const colors = option.colors as unknown as Record<string, string>;
    expect(colors.borderOverPage).toBe(flattenColorOver(colors.surface0!, colors.border!));
    expect(colors.borderAccentOverPage).toBe(flattenColorOver(colors.surface0!, colors.borderAccent!));
    expect(colors.borderOverSidebar).toBe(flattenColorOver(colors.surfaceSidebar!, colors.border!));
    // Over a surface1 fill the translucent ring would read a step brighter than the mockup's.
    expect(oklabLightness(flattenColorOver(colors.surface1!, colors.borderAccent!))).toBeGreaterThan(oklabLightness(colors.borderAccentOverPage!));
  }
  expect(byName("monokaiDarker").borderAccentOverPage).toBe("#343434");
});

test("status, pill and diff colours come from the theme's own signals", () => {
  const pro = byName("monokaiPro");
  expect([pro.statusDotWarning, pro.statusDotSuccess, pro.statusDotDanger, pro.statusDotRunning, pro.statusIdle, pro.statusMerged]).toEqual([
    "#fc9867",
    "#a9dc76",
    "#ff6188",
    "#78dce8",
    "#efd17c",
    "#ab9df2",
  ]);
  // The pill's text is the signal dimmed toward its fill, not the dot's own colour.
  expect(pro.statusPillWarning).toBe("#e09d7b");
  expect(pro.statusPillWarning).not.toBe(pro.statusDotWarning);
  expect(pro.statusPillWarningTint).toBe("rgba(252, 152, 103, 0.13)");
  expect(pro.statusPillMutedTint).toBe("rgba(252, 252, 250, 0.07)");
  expect(pro.diffAddLine).toBe("rgba(169, 220, 118, 0.11)");
  const dark = byName("dark");
  expect([dark.statusDotWarning, dark.statusDotRunning, dark.accent, dark.accentForeground]).toEqual(["#db932e", "#5caaf6", "#20744A", "#ffffff"]);
});


test("status pill text is the dimmed signal, and meets WCAG AA on the pill in every theme", () => {
  const variants = [
    ["statusPillSuccess", "statusPillSuccessTint"],
    ["statusPillDanger", "statusPillDangerTint"],
    ["statusPillWarning", "statusPillWarningTint"],
    ["statusPillRunning", "statusPillRunningTint"],
    ["statusPillWaiting", "statusPillWaitingTint"],
    ["statusPillIdle", "statusPillIdleTint"],
    ["foregroundSecondary", "statusPillMutedTint"],
  ] as const;
  // Each variant's signal mixed 18 % toward its own tinted fill over surface2 (the lightest surface a
  // pill sits on), kept at AA there: a signal already under 4.5 : 1 is lifted toward the foreground.
  const expected: Record<string, readonly string[]> = {
    dark: ["#47b26b", "#db8880", "#c79650", "#6ba3d9", "#6ba3d9", "#d9a725"],
    monokaiPro: ["#96c16b", "#fc809e", "#e09d7b", "#6dc1cb", "#6dc1cb", "#d1b770"],
    monokaiProDark: ["#95c06a", "#fd7294", "#dd9470", "#6cc0ca", "#6cc0ca", "#cfb66e"],
    monokaiDarker: ["#6ebc7f", "#fa6d95", "#dd8f5f", "#52b9c8", "#52b9c8", "#cbbd6d"],
    monokaiEvenDarker: ["#6dbc7e", "#fb6791", "#dc8a59", "#52b8c8", "#52b8c8", "#cbbb6d"],
    monokaiDarkest: ["#6dbc7e", "#fc638f", "#dc8855", "#51b8c7", "#51b8c7", "#cabb6d"],
  };
  for (const option of THEME_OPTIONS) {
    const colors = option.colors as unknown as Record<string, string>;
    expect(variants.slice(0, 6).map(([text]) => colors[text])).toEqual(expected[option.name]);
    for (const [textKey, tintKey] of variants) {
      for (const surface of [
        colors.surfaceSidebar,
        colors.surfaceSidebarHover,
        colors.surfaceSidebarSelected,
        colors.surface0,
        colors.surface1,
        colors.surface2,
      ]) {
        const pill = paintOver(surface!, colors[tintKey]!);
        expect(contrastRatio(colors[textKey]!, pill)).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

test("the Markdown table grid is opaque and a visible step off every row", () => {
  const darker = byName("monokaiDarker");
  const visibleStep = oklabLightness(darker.surface1!) - oklabLightness(darker.background!);
  for (const option of THEME_OPTIONS) {
    const colors = option.colors as unknown as Record<string, string>;
    expect(colors.tableGrid).toMatch(/^#[0-9a-f]{6}$/i);
    for (const row of [colors.surface0, colors.surface1, colors.surface2]) {
      expect(Math.abs(oklabLightness(colors.tableGrid!) - oklabLightness(row!))).toBeGreaterThanOrEqual(visibleStep / 2);
    }
  }
});

test("tree indent guides draw at one weight on every tree surface", () => {
  for (const option of THEME_OPTIONS) {
    const { treeGuide, surfaceSidebar, surfaceSidebarHover, surface0, surface1 } = option.colors as unknown as Record<string, string>;
    const onSidebar = contrastRatio(paintOver(surfaceSidebar!, treeGuide!), surfaceSidebar!);
    expect(onSidebar).toBeGreaterThanOrEqual(1.34);
    expect(onSidebar).toBeLessThanOrEqual(1.37);
    for (const surface of [surfaceSidebarHover, surface0, surface1]) {
      expect(contrastRatio(paintOver(surface!, treeGuide!), surface!)).toBeGreaterThanOrEqual(1.3);
    }
  }
});

test("shadows: theme.ts darkShadow's sm and md, the mockup's raised card for lg, and the Android elevation in their place there", () => {
  expect(SHADOWS).toEqual({
    sm: "0px 2px 4px rgba(0, 0, 0, 0.25)",
    md: "0px 4px 8px rgba(0, 0, 0, 0.20)",
    lg: "0px 14px 34px -14px rgba(0, 0, 0, 0.60)",
  });
  expect(SHADOW_ELEVATION).toEqual({ sm: 2, md: 8, lg: 8 });
  for (const level of ["sm", "md", "lg"] as const) expect(SHADOW_CLASS[level]).toBe(`shadow-${level} android:shadow-none`);
});

test("each theme's syntax group carries its palette's Monokai Pro code colours", () => {
  const spectrum = {
    comment: { color: "#8b888f", font_style: "italic" },
    keyword: { color: "#fc618d" },
    string: { color: "#fce566" },
    number: { color: "#948ae3" },
    title: { color: "#7bd88f" },
    attribute: { color: "#fd9353", font_style: "italic" },
    type: { color: "#5ad4e6" },
  };
  const pro = {
    comment: { color: "#939293", font_style: "italic" },
    keyword: { color: "#ff6188" },
    string: { color: "#ffd866" },
    number: { color: "#ab9df2" },
    title: { color: "#a9dc76" },
    attribute: { color: "#fc9867", font_style: "italic" },
    type: { color: "#78dce8" },
  };
  const dark = {
    comment: { color: "#A1A5A4", font_style: "italic" },
    keyword: { color: "#f7796d" },
    string: { color: "#fbbf24" },
    number: { color: "#a890d5" },
    title: { color: "#35c264" },
    attribute: { color: "#db932e", font_style: "italic" },
    type: { color: "#5caaf6" },
  };
  // Hoorse's presets; a Trustme build's own (src/trustme/) is checked by src/trustme/theme.test.ts.
  const expected: Record<Exclude<ThemePreference, "trustme" | "trustmeLight">, typeof dark> = { dark, monokaiPro: pro, monokaiProDark: pro, monokaiDarker: spectrum, monokaiEvenDarker: spectrum, monokaiDarkest: spectrum };
  for (const option of THEME_OPTIONS) {
    if (option.name === "trustme" || option.name === "trustmeLight") continue;
    const want = expected[option.name];
    expect(option.colors.syntax).toEqual(want);
    const tokens = buildThemeTokens({
      settings: { ...DEFAULT_APPEARANCE_SETTINGS.pointer, theme: option.name },
      uiFamily: "system-ui",
      monoFamily: "Menlo",
    });
    expect(tokens.syntax).toEqual(want);
    // Every solid background a syntax-coloured code container draws on: chat and Markdown code blocks, tool-call
    // code wells, the Files panel's Source view (desktop Editor and phone Markdown block), Settings' Appearance code
    // preview, Markdown previews and the diff's base/gutter fill use surfaceWell (the File Source view moved here from
    // surface2, review-a #3; the Appearance preview from surface1, layout QA #18a); the page surface0 sits beneath an
    // unboxed code view (the Source view's outer padding, Markdown pages). A diff row's line and changed-word tints
    // are overlays over surfaceWell (review-a #4) and are not a container fill.
    const codeBackgrounds = ["surfaceWell", "surface0"] as const;
    for (const background of codeBackgrounds) {
      const fill = option.colors[background] as string;
      for (const [kind, style] of Object.entries(want)) {
        expect([option.name, kind, background, contrastRatio(style.color, fill) >= 4.5]).toEqual([option.name, kind, background, true]);
      }
    }
  }
});


test("destructive text is a lighter text-only red meeting AA on every surface error text sits on; the destructive fill is unchanged", () => {
  // Lifted from the fill toward the foreground on surface3 (the lightest surface error text sits on), so Dark's
  // deep fill red (#c64f43, 2.76-3.95 : 1) and Pro's on surface2/surface3 read at AA without touching button fills.
  const expected: Record<string, string> = {
    dark: "#d28077",
    monokaiPro: "#da8e85",
    monokaiProDark: "#d8847b",
    monokaiDarker: "#d8847b",
    monokaiEvenDarker: "#d8847b",
    monokaiDarkest: "#d8847b",
  };
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    expect([option.name, c.destructiveText]).toEqual([option.name, expected[option.name]]);
    expect(c.destructive).toBe(option.name === "dark" ? "#c64f43" : "#d8847b");
    for (const surface of [c.surface0, c.surface1, c.surface2, c.surface3, c.surfaceSidebar, c.surfaceWell]) {
      expect([option.name, surface, contrastRatio(c.destructiveText!, surface!) >= 4.5]).toEqual([option.name, surface, true]);
    }
  }
});

test("danger text (diff deletions, diff counts and error rows) meets AA on surface1/surface2 in every theme; the palette red stays for syntax and dots", () => {
  // Lifted from the palette red toward the foreground just enough for surface2 (the lightest of the surfaces the
  // diff stat, the composer pill and the error row sit on): on the sidebar-dark page no Monokai red needs a lift.
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    for (const surface of [c.surface0, c.surface1, c.surface2]) {
      expect([option.name, "statusDangerText", surface, contrastRatio(c.statusDangerText!, surface!) >= 4.5]).toEqual([option.name, "statusDangerText", surface, true]);
      expect([option.name, "diffDeletion", surface, contrastRatio(c.diffDeletion!, surface!) >= 4.5]).toEqual([option.name, "diffDeletion", surface, true]);
    }
  }
  const pro = byName("monokaiPro");
  expect(pro.statusDangerText).toBe("#ff6188");
  expect(pro.diffDeletion).toBe("#ff6188");
  expect(pro.statusDanger).toBe("#ff6188");
  expect(pro.statusDotDanger).toBe("#ff6188");
  // Pro Dark carries Pro's palette red, lifted only as far as its own surface2 needs (none).
  const proDark = byName("monokaiProDark");
  expect(proDark.statusDangerText).toBe("#ff6188");
  expect(proDark.diffDeletion).toBe("#ff6188");
  expect(proDark.statusDanger).toBe("#ff6188");
  expect(proDark.statusDotDanger).toBe("#ff6188");
});

test("the bolder usage orange is a deeper, more saturated orange than the warning, and its text keeps at least the warning's contrast everywhere text sits", () => {
  const expected: Record<string, readonly [string, string]> = {
    dark: ["#f27610", "#f5850c"],
    monokaiPro: ["#fe7824", "#ff9a11"],
    monokaiProDark: ["#fe7824", "#ff9a11"],
    monokaiDarker: ["#fe761d", "#fe9510"],
    monokaiEvenDarker: ["#fe761d", "#fe9510"],
    monokaiDarkest: ["#fe761d", "#fe9510"],
  };
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    expect([option.name, c.statusWarningStrong, c.statusWarningStrongText]).toEqual([option.name, ...expected[option.name]!]);
    // The fill is stronger: more chroma and lower lightness than the warning orange.
    const warning = c.statusWarning!;
    const strong = c.statusWarningStrong!;
    const [wc, sc] = [oklch(warning), oklch(strong)];
    expect([option.name, sc.C > wc.C, sc.L < wc.L]).toEqual([option.name, true, true]);
    expect([option.name, contrastRatio(strong, c.surface3!) >= 3]).toEqual([option.name, true]);
    // Text: the warning's contrast or better on every surface a percentage figure sits on.
    for (const surface of [c.surface0, c.surface1, c.surface2, c.surface3, c.surface4, c.surfaceSidebar, c.surfaceSidebarHover, c.surfaceSidebarSelected, c.surfaceWell]) {
      expect([option.name, surface, contrastRatio(c.statusWarningStrongText!, surface!) >= contrastRatio(warning, surface!)]).toEqual([option.name, surface, true]);
    }
  }
});

test("the keyboard focus ring meets 3 : 1 on the dialog surface, the page, menus and the code well in every theme", () => {
  // #25855a was 2.76 : 1 on Monokai Pro's dialog (surface1) and 2.45 on its surface2; #2a9768 keeps the hue and clears 3 on all of them.
  expect(FOCUS_RING_COLOR).toBe("#2a9768");
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    for (const surface of [c.surface0, c.surface1, c.surface2, c.surfaceSidebar, c.surfaceWell]) {
      expect([option.name, surface, contrastRatio(FOCUS_RING_COLOR, surface!) >= 3]).toEqual([option.name, surface, true]);
    }
    const tokens = buildThemeTokens({ settings: { ...DEFAULT_APPEARANCE_SETTINGS.pointer, theme: option.name }, uiFamily: "system-ui", monoFamily: "Menlo" });
    expect([tokens["ring"], tokens["sidebar-ring"], tokens["focus-ring"]]).toEqual([FOCUS_RING_COLOR, FOCUS_RING_COLOR, FOCUS_RING_COLOR]);
  }
});

