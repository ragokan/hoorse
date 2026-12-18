// The type scale: the mockup's sizes at each input's defaults, half-point rounding and the line heights.
//   nsh test src/ui/appearance/type-scale.test.ts
import { expect, test } from "nsh/test";
import { MOCKUP_WEIGHT } from "../design/weights";
import { textRole } from "../text";
import { buildThemeTokens, lineHeightOf, scaleFontSize, scaleWorkFontSize } from "./theme";
import {
  CHAT_WIDTH_CHOICES,
  chatWidthMax,
  chatWidthToken,
  DEFAULT_APPEARANCE_SETTINGS,
  oldDefaultSizeKeys,
  MAX_WORK_WIDTH,
  MIN_WORK_WIDTH,
  parseAppearanceSettings,
  parseChatWidth,
  parseClampedFontSize,
  parseWorkWidth,
  parseWorkWidthPercent,
} from "./settings";

const sizesAt = (input: "pointer" | "touch") => {
  const { uiBaseFontSize, contentFontSize, codeFontSize } = DEFAULT_APPEARANCE_SETTINGS[input];
  return scaleFontSize(uiBaseFontSize, contentFontSize, codeFontSize, input);
};

test("the Mac's defaults are 15 / 15.5 / 15: the desktop table at 15, with sm and note held at 13", () => {
  expect(sizesAt("pointer")).toEqual({
    "2xs": 12.5, xs: 12.5, meta: 13, sm: 13, note: 13, picker: 14, compact: 14.5, base: 15,
    lg: 16.5, xl: 18.5, "2xl": 20.5, "3xl": 24, "4xl": 28, h1: 25, h2: 21, h3: 18, h4: 16, content: 15.5, code: 15,
  });
});

test("the phone's defaults are 15 / 15.5 / 13: its own table, not the Mac's scaled", () => {
  expect(sizesAt("touch")).toEqual({
    "2xs": 12, xs: 12, meta: 12.5, sm: 13, note: 13, picker: 14, compact: 14, base: 15,
    lg: 16, xl: 18, "2xl": 20, "3xl": 23, "4xl": 27, h1: 25, h2: 21, h3: 18, h4: 16, content: 15.5, code: 13,
  });
});

test("a size setting scales its input's table in half points", () => {
  expect(scaleFontSize(18, 18, 14, "pointer")).toMatchObject({ xs: 15, sm: 15.5, picker: 17, base: 18, lg: 20, h1: 29 });
  expect(scaleFontSize(18, 18, 14, "touch")).toMatchObject({ xs: 14.5, sm: 15.5, picker: 17, compact: 17, base: 18, lg: 19, h1: 29 });
});

test("the Work card's ladder: 16 on the Mac (a point over the UI's 15), the phone's own sizes on a finger", () => {
  expect(DEFAULT_APPEARANCE_SETTINGS.pointer.workFontSize).toBe(16);
  expect(DEFAULT_APPEARANCE_SETTINGS.touch.workFontSize).toBe(15);
  expect(scaleWorkFontSize(16, "pointer")).toEqual({ base: 16, sm: 14, meta: 14, xs: 13.5 });
  // The Mac at 15 is what the card drew before the setting: the UI ladder's base, sm, meta and xs at Interface size 15.
  const ui = sizesAt("pointer");
  expect(scaleWorkFontSize(15, "pointer")).toEqual({ base: ui.base, sm: ui.sm, meta: ui.meta, xs: ui.xs });
  // The phone's default is the phone's ladder at Interface size 15, so its card is unchanged.
  const phone = sizesAt("touch");
  expect(scaleWorkFontSize(DEFAULT_APPEARANCE_SETTINGS.touch.workFontSize, "touch")).toEqual({ base: phone.base, sm: phone.sm, meta: phone.meta, xs: phone.xs });
});

test("the Work card's ladder scales in half points, never draws under 12, and ignores the shared steps", () => {
  expect(scaleWorkFontSize(18, "pointer")).toEqual({ base: 18, sm: 15.5, meta: 15.5, xs: 15 });
  expect(scaleWorkFontSize(21, "touch")).toEqual({ base: 21, sm: 18, meta: 17.5, xs: 17 });
  expect(scaleWorkFontSize(12, "pointer")).toEqual({ base: 12, sm: 12, meta: 12, xs: 12 });
  expect(scaleWorkFontSize(12, "touch")).toEqual({ base: 12, sm: 12, meta: 12, xs: 12 });
  // The shared UI ladder is the same whatever the Work card's size is.
  expect(sizesAt("pointer")).toEqual(scaleFontSize(15, 15.5, 15, "pointer"));
});

test("the Work card size is saved like the other sizes: half points, 12 to 21, the device's default when junk", () => {
  const d = DEFAULT_APPEARANCE_SETTINGS.pointer;
  expect(parseAppearanceSettings({ workFontSize: 17.3 }, d).workFontSize).toBe(17.5);
  expect(parseAppearanceSettings({ workFontSize: "18" }, d).workFontSize).toBe(18);
  expect(parseAppearanceSettings({ workFontSize: 5 }, d).workFontSize).toBe(12);
  expect(parseAppearanceSettings({ workFontSize: 99 }, d).workFontSize).toBe(21);
  expect(parseAppearanceSettings({ workFontSize: "junk" }, d).workFontSize).toBe(16);
  expect(parseAppearanceSettings({}, DEFAULT_APPEARANCE_SETTINGS.touch).workFontSize).toBe(15);
  // A saved blob from before the setting has no key, and the migration leaves it alone.
  expect(oldDefaultSizeKeys({ workFontSize: 15 }, "pointer")).toEqual([]);
});

test("sizes round to half points and clamp", () => {
  const bounds = { min: 10, max: 21 };
  expect(parseClampedFontSize("13.5", bounds)).toBe(13.5);
  expect(parseClampedFontSize("13,5", bounds)).toBe(13.5);
  expect(parseClampedFontSize("12.3", bounds)).toBe(12.5);
  expect(parseClampedFontSize(12.2, bounds)).toBe(12);
  expect(parseClampedFontSize("40", bounds)).toBe(21);
  expect(parseClampedFontSize("", bounds)).toBeNull();
});

test("line heights: 1.4 UI, 1.62 prose, 1.55 bubble, 1.6 list and code", () => {
  expect(lineHeightOf(13.5, "ui")).toBe(19);
  expect(lineHeightOf(13.5, "content")).toBe(22);
  expect(lineHeightOf(15, "content")).toBe(24);
  expect(lineHeightOf(15, "bubble")).toBe(23);
  expect(lineHeightOf(13.5, "list")).toBe(22);
  expect(lineHeightOf(12, "code")).toBe(19);
  expect(lineHeightOf(11.5, "code")).toBe(18);
});

test("stored sizes equal to the previous generation's defaults are the ones the migration drops", () => {
  // Beta 7 and earlier (no marker): 15 / 16 / 15 on every device.
  for (const input of ["pointer", "touch"] as const) {
    expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 16, codeFontSize: 15 }, input)).toEqual(["uiBaseFontSize", "contentFontSize", "codeFontSize"]);
    expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 17, codeFontSize: 12 }, input)).toEqual(["uiBaseFontSize"]);
    expect(oldDefaultSizeKeys({ uiBaseFontSize: "15", codeFontSize: 15.2 }, input)).toEqual(["uiBaseFontSize", "codeFontSize"]);
    expect(oldDefaultSizeKeys({ uiBaseFontSize: 18, theme: "monokaiPro" }, input)).toEqual([]);
    expect(oldDefaultSizeKeys({}, input)).toEqual([]);
  }
  // Beta 8 (marker "2"): the pointer's 13.5 / 13.5 / 12, the touch's 15 / 15 / 11.5.
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 13.5, contentFontSize: 13.5, codeFontSize: 12 }, "pointer", "2")).toEqual(["uiBaseFontSize", "contentFontSize", "codeFontSize"]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 15, codeFontSize: 11.5 }, "touch", "2")).toEqual(["uiBaseFontSize", "contentFontSize", "codeFontSize"]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 13.5, contentFontSize: 17, codeFontSize: 12 }, "pointer", "2")).toEqual(["uiBaseFontSize", "codeFontSize"]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 14.5, contentFontSize: 15, codeFontSize: 13.5 }, "pointer", "2")).toEqual([]);
  // Beta 8's touch UI default is 15, the new touch default too: it drops to the same 15; the raised content and code stay.
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 15.5, codeFontSize: 13 }, "touch", "2")).toEqual(["uiBaseFontSize"]);
  // Each input drops only its own beta 8 defaults.
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 15 }, "pointer", "2")).toEqual([]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 13.5, contentFontSize: 13.5 }, "touch", "2")).toEqual([]);
  // Earlier betas (marker "3"): the pointer's 14.5 / 15 / 13.5 go to the raised 15 / 15.5 / 15; a size the user
  // picked stays. The touch's 15 / 15.5 / 13 are its defaults still, so dropping them changes nothing.
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 14.5, contentFontSize: 15, codeFontSize: 13.5 }, "pointer", "3")).toEqual(["uiBaseFontSize", "contentFontSize", "codeFontSize"]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 14.5, contentFontSize: 16, codeFontSize: 12 }, "pointer", "3")).toEqual(["uiBaseFontSize"]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 16, codeFontSize: 15 }, "pointer", "3")).toEqual([]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 15.5, codeFontSize: 13 }, "touch", "3")).toEqual(["uiBaseFontSize", "contentFontSize", "codeFontSize"]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 14.5, contentFontSize: 15, codeFontSize: 13.5 }, "touch", "3")).toEqual([]);
  // The current marker ("4") drops nothing: every saved size is the user's.
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 14.5, contentFontSize: 15, codeFontSize: 13.5 }, "pointer", "4")).toEqual([]);
  // A newer marker ("5", a downgrade) runs no destructive migration either.
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 15, contentFontSize: 16, codeFontSize: 15 }, "pointer", "5")).toEqual([]);
  expect(oldDefaultSizeKeys({ uiBaseFontSize: 14.5, contentFontSize: 15, codeFontSize: 13.5 }, "pointer", "5")).toEqual([]);
});

test("chat width choices: Standard 900, Wide 1040, Wider 1240, Full window no cap", () => {
  expect(CHAT_WIDTH_CHOICES.map((choice) => [choice.id, choice.label, choice.width])).toEqual([
    ["standard", "Standard", 900],
    ["wide", "Wide", 1040],
    ["wider", "Wider", 1240],
    ["full", "Full window", null],
  ]);
  expect(CHAT_WIDTH_CHOICES.map((choice) => chatWidthToken(choice.id))).toEqual(["900px", "1040px", "1240px", "100%"]);
  expect(chatWidthMax("full")).toBeNull();
  expect(chatWidthMax("standard")).toBe(900);
});

test("a stored chat width parses; an unknown or missing value reads as Standard", () => {
  for (const id of ["standard", "wide", "wider", "full"]) expect(parseChatWidth(id)).toBe(id);
  for (const value of ["huge", "", 42, null, undefined, {}, "Full"]) expect(parseChatWidth(value)).toBe("standard");
  const defaults = DEFAULT_APPEARANCE_SETTINGS.pointer;
  expect(defaults.chatWidth).toBe("standard");
  expect(DEFAULT_APPEARANCE_SETTINGS.touch.chatWidth).toBe("standard");
  expect(parseAppearanceSettings({ chatWidth: "wide" }, defaults).chatWidth).toBe("wide");
  expect(parseAppearanceSettings({ chatWidth: "bogus" }, defaults).chatWidth).toBe("standard");
});

test("the Work column width is a whole percent from -17 to 100 over Standard's 240 pt, 0 by default", () => {
  expect([MIN_WORK_WIDTH, MAX_WORK_WIDTH]).toEqual([-17, 100]);
  expect(DEFAULT_APPEARANCE_SETTINGS.pointer.workWidth).toBe(0);
  expect(DEFAULT_APPEARANCE_SETTINGS.touch.workWidth).toBe(0);
  for (const percent of [-17, -1, 0, 1, 7, 10, 25, 40, 60, 99, 100]) expect(parseWorkWidth(percent)).toBe(percent);
  const defaults = DEFAULT_APPEARANCE_SETTINGS.pointer;
  expect(parseAppearanceSettings({ workWidth: 60 }, defaults).workWidth).toBe(60);
  expect(parseAppearanceSettings({ workWidth: -17 }, DEFAULT_APPEARANCE_SETTINGS.touch).workWidth).toBe(-17);
  expect(parseAppearanceSettings({}, defaults).workWidth).toBe(0);
});

test("a stored Work column width out of range, not whole or not readable reads as 0", () => {
  for (const value of [-18, 101, 150, -1000, 0.5, 12.5, Number.NaN, Infinity, -Infinity, "60", "", "huge", "Wide", "plus", "plus50", "plus0", null, undefined, true, {}, []]) {
    expect(parseWorkWidth(value)).toBe(0);
  }
  expect(parseAppearanceSettings({ workWidth: 101 }, DEFAULT_APPEARANCE_SETTINGS.pointer).workWidth).toBe(0);
  expect(parseAppearanceSettings({ workWidth: "bogus" }, DEFAULT_APPEARANCE_SETTINGS.pointer).workWidth).toBe(0);
});

test("every width an earlier build saved keeps its width: standard 0, narrow -17, plus10/25/40, wide 40, custom<N> N", () => {
  expect(
    ["standard", "narrow", "plus10", "plus25", "plus40", "wide"].map((saved) => parseWorkWidth(saved)),
  ).toEqual([0, -17, 10, 25, 40, 40]);
  for (const percent of [0, 1, 7, 60, 99, 100]) expect(parseWorkWidth(`custom${percent}`)).toBe(percent);
  // A custom id out of range or not written plainly, and names that only an object has, read as 0.
  for (const saved of ["custom", "custom101", "custom150", "custom-1", "custom6.5", "custom060", "custom 60", "custom60 ", "Custom60", "custom1e2", "customNaN", "custom+5", "custom60x", "constructor", "toString"]) {
    expect(parseWorkWidth(saved)).toBe(0);
  }
  const touch = DEFAULT_APPEARANCE_SETTINGS.touch;
  expect(parseAppearanceSettings({ workWidth: "wide" }, touch).workWidth).toBe(40);
  expect(parseAppearanceSettings({ workWidth: "narrow" }, touch).workWidth).toBe(-17);
  expect(parseAppearanceSettings({ workWidth: "custom60" }, touch).workWidth).toBe(60);
});

test("the typed Work column width is a whole number clamped to -17 to 100; anything that is not a number is null", () => {
  expect(parseWorkWidthPercent("60")).toBe(60);
  expect(parseWorkWidthPercent("0")).toBe(0);
  expect(parseWorkWidthPercent("-0")).toBe(0);
  expect(Object.is(parseWorkWidthPercent("-0"), 0)).toBe(true);
  expect(parseWorkWidthPercent("007")).toBe(7);
  expect(parseWorkWidthPercent(" 42 ")).toBe(42);
  expect(parseWorkWidthPercent("-5")).toBe(-5);
  expect(parseWorkWidthPercent("-17")).toBe(-17);
  expect(parseWorkWidthPercent("-18")).toBe(-17);
  expect(parseWorkWidthPercent("-500")).toBe(-17);
  expect(parseWorkWidthPercent("100")).toBe(100);
  expect(parseWorkWidthPercent("101")).toBe(100);
  expect(parseWorkWidthPercent("5000")).toBe(100);
  expect(parseWorkWidthPercent("12.6")).toBe(13);
  expect(parseWorkWidthPercent("12,4")).toBe(12);
  expect(parseWorkWidthPercent(35)).toBe(35);
  expect(parseWorkWidthPercent(250)).toBe(100);
  for (const value of ["", "  ", "x", "%", "-", "NaN", "Infinity", null, undefined, {}, Number.NaN]) expect(parseWorkWidthPercent(value)).toBeNull();
});

test("the theme's tokens do not carry the Work column width", () => {
  const tokens = (workWidth: number) => buildThemeTokens({ settings: { ...DEFAULT_APPEARANCE_SETTINGS.pointer, workWidth }, uiFamily: "system-ui", monoFamily: "Menlo" });
  expect(tokens(-17)).toEqual(tokens(40));
});

test("the theme's content and dock tokens follow the chat width setting", () => {
  for (const choice of CHAT_WIDTH_CHOICES) {
    const tokens = buildThemeTokens({
      settings: { ...DEFAULT_APPEARANCE_SETTINGS.pointer, chatWidth: choice.id },
      uiFamily: "system-ui",
      monoFamily: "Menlo",
    });
    expect(tokens["content-max-width"]).toBe(chatWidthToken(choice.id));
    expect(tokens["dock-max-width"]).toBe(chatWidthToken(choice.id));
  }
});

test("the mockup's weights map to the nearest of the four tokens", () => {
  expect(Object.entries(MOCKUP_WEIGHT).map(([w, token]) => `${w}:${token}`)).toEqual([
    "400:normal", "450:normal", "500:medium", "550:medium", "600:semibold", "620:semibold", "650:bold",
  ]);
});

test("the named roles: one table per input (the title is the base step, 600, on the Mac; lg, 600, on the phone)", () => {
  expect(textRole("title", "pointer")).toEqual({ size: "base", weight: "bold", tracking: "snug" });
  expect(textRole("title", "touch")).toEqual({ size: "lg", weight: "bold", tracking: "tight" });
  expect(textRole("meta", "pointer")).toEqual({ size: "meta" });
  expect(textRole("picker", "pointer")).toEqual({ size: "picker" });
  expect(textRole("picker", "touch")).toEqual({ size: "picker" });
  expect(textRole("verb", "touch")).toEqual({ size: "compact", weight: "medium" });
  expect(textRole("section", "pointer")).toEqual({ size: "xs", weight: "semibold", tracking: "wide" });
  expect(textRole("placeholder", "touch")).toEqual({ size: "base" });
  expect(textRole("question", "pointer")).toEqual({ size: "base", weight: "book" });
  expect(textRole("question", "touch")).toEqual({ size: "base", weight: "book", leading: "base" });
});
