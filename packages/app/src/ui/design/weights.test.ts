// The weights module: the text and code tables against nsh.json, the Font weight offset, the family bounds and the
// retired key. Phones use the same built-ins as the Mac and iPad; the setting is the only offset.
//   nsh test src/ui/design/weights.test.ts
import { expect, test } from "nsh/test";
import nshJson from "../../../nsh.json";
import { APPEARANCE_SETTING_KEYS, DEFAULT_APPEARANCE_SETTINGS, parseAppearanceSettings, staleAppearanceKeys } from "../appearance/settings";
import { candidateFor, DEFAULT_FONT_STACKS, parseFontStack } from "../appearance/fonts";
import { chatBodyWeightClass, composerTextWeightClass, scopedInputWeightClass } from "../text";
import {
  bindWeightOffset,
  CODE_WEIGHT_BASE,
  codeWeightValue,
  fontWeightOffset,
  MAX_CODE_WEIGHT,
  MAX_TEXT_WEIGHT,
  MIN_TEXT_WEIGHT,
  parseTextWeightOffset,
  WEIGHT_BASE,
  WEIGHT_OFFSETS,
  weightClass,
  weightValue,
} from "./weights";

const TOKENS = ["regular", "normal", "book", "medium", "semibold", "bold"] as const;
const resolveTokens = () => TOKENS.map((name) => weightValue(name));

test("nsh.json's tailwind.fontWeight is the module's text table", () => {
  expect(nshJson.tailwind.fontWeight).toEqual(WEIGHT_BASE);
});

test("text weights are the former design's minus 50 on every device: regular 350, normal 300, book 400, medium 450, semibold 500, bold 550", () => {
  expect(WEIGHT_BASE).toEqual({ regular: 350, normal: 300, book: 400, medium: 450, semibold: 500, bold: 550 });
});

test("the offset steps are −100, −50, 0, +50 and +100; text is clamped to 200…650 and code to 600", () => {
  expect([...WEIGHT_OFFSETS]).toEqual([-100, -50, 0, 50, 100]);
  expect([MIN_TEXT_WEIGHT, MAX_TEXT_WEIGHT, MAX_CODE_WEIGHT]).toEqual([200, 650, 600]);
});

test("−100 / −50 / 0 / +50 / +100 resolve the text tokens; code is unchanged in all five", () => {
  bindWeightOffset(() => -100);
  expect(fontWeightOffset()).toBe(-100);
  expect(resolveTokens()).toEqual([250, 200, 300, 350, 400, 450]);
  expect([codeWeightValue("normal"), codeWeightValue("book"), codeWeightValue("medium"), codeWeightValue("semibold"), codeWeightValue("bold")]).toEqual([400, 500, 550, 600, 600]);
  bindWeightOffset(() => -50);
  expect(fontWeightOffset()).toBe(-50);
  expect(resolveTokens()).toEqual([300, 250, 350, 400, 450, 500]);
  expect([codeWeightValue("normal"), codeWeightValue("book"), codeWeightValue("medium"), codeWeightValue("semibold"), codeWeightValue("bold")]).toEqual([400, 500, 550, 600, 600]);
  bindWeightOffset(() => 0);
  expect(resolveTokens()).toEqual([350, 300, 400, 450, 500, 550]);
  expect([codeWeightValue("normal"), codeWeightValue("book"), codeWeightValue("medium"), codeWeightValue("semibold"), codeWeightValue("bold")]).toEqual([400, 500, 550, 600, 600]);
  bindWeightOffset(() => 50);
  expect(fontWeightOffset()).toBe(50);
  expect(resolveTokens()).toEqual([400, 350, 450, 500, 550, 600]);
  expect([codeWeightValue("normal"), codeWeightValue("book"), codeWeightValue("medium"), codeWeightValue("semibold"), codeWeightValue("bold")]).toEqual([400, 500, 550, 600, 600]);
  bindWeightOffset(() => 100);
  expect(fontWeightOffset()).toBe(100);
  expect(resolveTokens()).toEqual([450, 400, 500, 550, 600, 650]);
  expect([codeWeightValue("normal"), codeWeightValue("book"), codeWeightValue("medium"), codeWeightValue("semibold"), codeWeightValue("bold")]).toEqual([400, 500, 550, 600, 600]);
  bindWeightOffset(() => 0);
});

test("the six text weights draw six different numbers at every step, +100 included (bold is not clamped onto semibold)", () => {
  for (const offset of WEIGHT_OFFSETS) {
    bindWeightOffset(() => offset);
    const weights = resolveTokens();
    expect([offset, new Set(weights).size]).toEqual([offset, TOKENS.length]);
  }
  bindWeightOffset(() => 100);
  expect(weightValue("bold")).toBeGreaterThan(weightValue("semibold"));
  bindWeightOffset(() => 0);
});

test("text is clamped to 200…650 at every token and offset; numeric bases are clamped too", () => {
  expect(Object.values(WEIGHT_BASE).every((weight) => weight <= MAX_TEXT_WEIGHT)).toBe(true);
  expect(Object.values(WEIGHT_BASE).every((weight) => weight >= MIN_TEXT_WEIGHT)).toBe(true);
  for (const offset of WEIGHT_OFFSETS) {
    bindWeightOffset(() => offset);
    for (const base of [100, 250, 300, 400, 600, 650, 900]) {
      const value = weightValue(base);
      expect(value).toBeGreaterThanOrEqual(MIN_TEXT_WEIGHT);
      expect(value).toBeLessThanOrEqual(MAX_TEXT_WEIGHT);
    }
  }
  bindWeightOffset(() => -50);
  expect(weightValue(900)).toBe(650);
  expect(weightValue("normal")).toBe(250);
  bindWeightOffset(() => -100);
  expect(weightValue("normal")).toBe(200);
  expect(weightValue(100)).toBe(200);
  bindWeightOffset(() => 0);
  expect(weightValue(900)).toBe(650);
  expect(weightValue(100)).toBe(200);
  expect(codeWeightValue(900)).toBe(600);
  // Every code font stack face (a custom stack's `SFMono-Bold` included) and default stack stays within 600.
  const faces = ["SFMono-Regular", "SFMono-Medium", "SFMono-SemiBold", "SFMono-Bold", "SF Mono", ...Object.values(DEFAULT_FONT_STACKS).flatMap((stacks) => [...parseFontStack(stacks.ui), ...parseFontStack(stacks.mono)])];
  for (const face of faces) {
    const weight = candidateFor(face).weight;
    if (weight !== undefined) expect(codeWeightValue(weight)).toBeLessThanOrEqual(MAX_CODE_WEIGHT);
  }
});

test("the composer's text, placeholder and measuring copies take the chat body's weight (book, 400) plus the step, at every step", () => {
  for (const offset of WEIGHT_OFFSETS) {
    bindWeightOffset(() => offset);
    expect([offset, composerTextWeightClass()]).toEqual([offset, `font-[${400 + offset}]`]);
    expect(chatBodyWeightClass()).toBe(composerTextWeightClass());
    // An input outside BookTextProvider (a field, a search box) takes regular (350) plus the step.
    expect([offset, scopedInputWeightClass()]).toEqual([offset, `font-[${350 + offset}]`]);
  }
  bindWeightOffset(() => 0);
});

test("weightClass and weightValue read the bound offset", () => {
  let offset = 0;
  bindWeightOffset(() => offset);
  expect([weightClass("normal"), weightClass("book"), weightClass("bold"), weightValue("medium")]).toEqual(["font-[300]", "font-[400]", "font-[550]", 450]);
  offset = 50;
  expect([weightClass("normal"), weightClass("book"), weightClass("bold"), weightValue("medium")]).toEqual(["font-[350]", "font-[450]", "font-[600]", 500]);
  offset = 100;
  expect([weightClass("normal"), weightClass("book"), weightClass("bold"), weightValue("medium")]).toEqual(["font-[400]", "font-[500]", "font-[650]", 550]);
  offset = -100;
  expect([weightClass("normal"), weightClass("book"), weightClass("bold"), weightValue("medium")]).toEqual(["font-[200]", "font-[300]", "font-[450]", 350]);
  offset = -50;
  expect([weightClass("normal"), weightClass("book"), weightClass("bold"), weightValue("medium")]).toEqual(["font-[250]", "font-[350]", "font-[500]", 400]);
  bindWeightOffset(() => 0);
});

test("the saved offset: absent is 0, a step is kept, a stray number rounds to a step and is held to −100…100, junk falls back", () => {
  expect(parseTextWeightOffset(50)).toBe(50);
  expect(parseTextWeightOffset(100)).toBe(100);
  expect(parseTextWeightOffset("100")).toBe(100);
  expect(parseTextWeightOffset("-50")).toBe(-50);
  expect(parseTextWeightOffset(-100)).toBe(-100);
  expect(parseTextWeightOffset("-100")).toBe(-100);
  expect(parseTextWeightOffset(-80)).toBe(-100);
  expect(parseTextWeightOffset(-150)).toBe(-100);
  expect(parseTextWeightOffset(30)).toBe(50);
  expect(parseTextWeightOffset(80)).toBe(100);
  expect(parseTextWeightOffset(150)).toBe(100);
  expect(parseTextWeightOffset(400)).toBe(100);
  expect(parseTextWeightOffset(-1000)).toBe(-100);
  for (const junk of ["", "x", null, undefined, Number.NaN, {}]) expect(parseTextWeightOffset(junk)).toBeNull();
  const d = DEFAULT_APPEARANCE_SETTINGS.pointer;
  expect(d.textWeightOffset).toBe(0);
  expect(DEFAULT_APPEARANCE_SETTINGS.touch.textWeightOffset).toBe(0);
  expect(APPEARANCE_SETTING_KEYS).toContain("textWeightOffset");
  expect(parseAppearanceSettings({}, d).textWeightOffset).toBe(0);
  expect(parseAppearanceSettings({ textWeightOffset: 50 }, d).textWeightOffset).toBe(50);
  expect(parseAppearanceSettings({ textWeightOffset: 100 }, d).textWeightOffset).toBe(100);
  expect(parseAppearanceSettings({ textWeightOffset: -100 }, d).textWeightOffset).toBe(-100);
  expect(parseAppearanceSettings({ textWeightOffset: "heavy" }, d).textWeightOffset).toBe(0);
});

test("the retired fontWeightOffset key is ignored, not migrated and left untouched", () => {
  const d = DEFAULT_APPEARANCE_SETTINGS.pointer;
  expect(APPEARANCE_SETTING_KEYS).not.toContain("fontWeightOffset");
  expect("fontWeightOffset" in d).toBe(false);
  expect("fontWeightOffset" in DEFAULT_APPEARANCE_SETTINGS.touch).toBe(false);
  expect(parseAppearanceSettings({ fontWeightOffset: -100, uiBaseFontSize: 16 }, d)).toEqual({ ...d, uiBaseFontSize: 16 });
  expect(parseAppearanceSettings({ fontWeightOffset: "heavy" }, d)).toEqual(d);
  expect(staleAppearanceKeys({ fontWeightOffset: -100 })).toEqual([]);
});
