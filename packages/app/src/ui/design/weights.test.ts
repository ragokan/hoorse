// The weights module: the base table against nsh.json, the offset steps and clamp, and the saved setting's parsing.
//   nsh test src/ui/design/weights.test.ts
import { expect, test } from "nsh/test";
import nshJson from "../../../nsh.json";
import { DEFAULT_APPEARANCE_SETTINGS, parseAppearanceSettings } from "../appearance/settings";
import { candidateFor, DEFAULT_FONT_STACKS, parseFontStack } from "../appearance/fonts";
import {
  applyWeightOffset,
  bindWeightOffset,
  CODE_WEIGHT_BASE,
  MAX_TEXT_WEIGHT,
  MIN_TEXT_WEIGHT,
  parseFontWeightOffset,
  weightClass,
  WEIGHT_BASE,
  WEIGHT_OFFSETS,
  weightValue,
} from "./weights";

test("nsh.json's tailwind.fontWeight is the module's base table", () => {
  expect(nshJson.tailwind.fontWeight).toEqual(WEIGHT_BASE);
});

test("the offsets are −100…100 in steps of 50, and 0 leaves every weight as designed", () => {
  expect([...WEIGHT_OFFSETS]).toEqual([-100, -50, 0, 50, 100]);
  for (const base of Object.values(WEIGHT_BASE)) expect(applyWeightOffset(base, 0)).toBe(base);
});

test("an effective weight is held to 300…600: normal (350) at −100 stays 300, bold (600) stays 600 at +100", () => {
  expect([MIN_TEXT_WEIGHT, MAX_TEXT_WEIGHT]).toEqual([300, 600]);
  expect(applyWeightOffset(WEIGHT_BASE.normal, -100)).toBe(300);
  expect(applyWeightOffset(WEIGHT_BASE.bold, 100)).toBe(600);
  expect(applyWeightOffset(WEIGHT_BASE.semibold, 50)).toBe(600);
  expect(applyWeightOffset(WEIGHT_BASE.book, 100)).toBe(550);
  expect(applyWeightOffset(CODE_WEIGHT_BASE.bold, 100)).toBe(600);
  expect(applyWeightOffset(900, 100)).toBe(600);
  expect(Object.values(WEIGHT_BASE).every((weight) => weight <= 600)).toBe(true);
});

test("no weight draws over 600: every token, code token and font face, at every offset", () => {
  // Faces a code font stack can name (a custom stack's `SFMono-Bold` is 600 too) and the default stacks' first-choice faces.
  const faces = ["SFMono-Regular", "SFMono-Medium", "SFMono-SemiBold", "SFMono-Bold", "SF Mono", ...Object.values(DEFAULT_FONT_STACKS).flatMap((stacks) => [...parseFontStack(stacks.ui), ...parseFontStack(stacks.mono)])];
  const bases = [
    ...Object.values(WEIGHT_BASE),
    ...Object.values(CODE_WEIGHT_BASE),
    ...faces.map((face) => candidateFor(face).weight ?? WEIGHT_BASE.regular),
  ];
  expect(Math.max(...bases)).toBeLessThanOrEqual(600);
  for (const offset of WEIGHT_OFFSETS) {
    for (const base of bases) expect(applyWeightOffset(base, offset)).toBeLessThanOrEqual(600);
    // Even a base an old setting or a stray face carries above the max is held to it.
    expect(applyWeightOffset(700, offset)).toBeLessThanOrEqual(600);
  }
  // At +100: regular 500, normal 450, book 550, then medium, semibold and bold all at the 600 max.
  bindWeightOffset(() => 100);
  expect(Object.keys(WEIGHT_BASE).map((name) => weightValue(name as keyof typeof WEIGHT_BASE))).toEqual([500, 450, 550, 600, 600, 600]);
  bindWeightOffset(() => 0);
});

test("the lightest text at −100 is never under 300: no token, code token or table weight goes below it", () => {
  const all = [...Object.values(WEIGHT_BASE), ...Object.values(CODE_WEIGHT_BASE)];
  for (const base of all) expect(applyWeightOffset(base, -100)).toBeGreaterThanOrEqual(300);
});

test("weightClass and weightValue read the bound offset", () => {
  let offset = 0;
  bindWeightOffset(() => offset);
  expect([weightClass("book"), weightValue("medium")]).toEqual(["font-[450]", 500]);
  offset = 50;
  expect([weightClass("book"), weightValue("medium")]).toEqual(["font-[500]", 550]);
  offset = -100;
  expect([weightClass("normal"), weightClass("regular"), weightValue(650)]).toEqual(["font-[300]", "font-[300]", 550]);
  bindWeightOffset(() => 0);
});

test("the saved offset: absent is 0, a step is kept, a stray number rounds to a step, junk falls back", () => {
  expect(parseFontWeightOffset(50)).toBe(50);
  expect(parseFontWeightOffset("-100")).toBe(-100);
  expect(parseFontWeightOffset(30)).toBe(50);
  expect(parseFontWeightOffset(400)).toBe(100);
  expect(parseFontWeightOffset(-1000)).toBe(-100);
  for (const junk of ["", "x", null, undefined, Number.NaN, {}]) expect(parseFontWeightOffset(junk)).toBeNull();
  const d = DEFAULT_APPEARANCE_SETTINGS.pointer;
  expect(d.fontWeightOffset).toBe(0);
  expect(DEFAULT_APPEARANCE_SETTINGS.touch.fontWeightOffset).toBe(0);
  expect(parseAppearanceSettings({}, d).fontWeightOffset).toBe(0);
  expect(parseAppearanceSettings({ fontWeightOffset: 50 }, d).fontWeightOffset).toBe(50);
  expect(parseAppearanceSettings({ fontWeightOffset: "heavy" }, d).fontWeightOffset).toBe(0);
});
