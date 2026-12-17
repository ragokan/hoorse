// The weights module: the text and code tables against nsh.json, the family ceilings, and the removed setting's old key.
//   nsh test src/ui/design/weights.test.ts
import { expect, test } from "nsh/test";
import nshJson from "../../../nsh.json";
import { APPEARANCE_SETTING_KEYS, DEFAULT_APPEARANCE_SETTINGS, parseAppearanceSettings } from "../appearance/settings";
import { candidateFor, DEFAULT_FONT_STACKS, parseFontStack } from "../appearance/fonts";
import {
  CODE_WEIGHT_BASE,
  codeWeightValue,
  MAX_CODE_WEIGHT,
  MAX_PHONE_TEXT_WEIGHT,
  MAX_TEXT_WEIGHT,
  bindPhoneWeights,
  MIN_TEXT_WEIGHT,
  phoneWeights,
  weightClass,
  WEIGHT_BASE,
  weightValue,
} from "./weights";

test("nsh.json's tailwind.fontWeight is the module's text table", () => {
  expect(nshJson.tailwind.fontWeight).toEqual(WEIGHT_BASE);
});

test("text weights are the former design's minus 50: regular 350, normal 300, book 400, medium 450, semibold 500, bold 550", () => {
  expect(WEIGHT_BASE).toEqual({ regular: 350, normal: 300, book: 400, medium: 450, semibold: 500, bold: 550 });
});

test("phones add 50 to the text tokens: 400/350/450/500/550/600 with a 600 ceiling; Mac and iPad stay at 350/300/400/450/500/550", () => {
  bindPhoneWeights(() => false);
  expect(["regular", "normal", "book", "medium", "semibold", "bold"].map((n) => weightValue(n as Parameters<typeof weightValue>[0]))).toEqual([350, 300, 400, 450, 500, 550]);
  expect(weightValue(900)).toBe(550);
  expect(phoneWeights()).toBe(false);
  bindPhoneWeights(() => true);
  expect(["regular", "normal", "book", "medium", "semibold", "bold"].map((n) => weightValue(n as Parameters<typeof weightValue>[0]))).toEqual([400, 350, 450, 500, 550, 600]);
  expect(["regular", "bold"].map((n) => weightValue(n as Parameters<typeof weightValue>[0]))).toEqual([400, 600]);
  expect(weightValue(900)).toBe(600);
  expect(phoneWeights()).toBe(true);
  expect(codeWeightValue("normal")).toBe(400);
  expect(codeWeightValue("bold")).toBe(600);
});

test("code keeps its former weights: normal 400, book 500, medium 550, semibold 600, bold 600", () => {
  expect(CODE_WEIGHT_BASE).toEqual({ normal: 400, book: 500, medium: 550, semibold: 600, bold: 600 });
});

test("nothing draws over its family's max: text 550 (600 on phones) and code 600, and numeric bases are clamped to them", () => {
  bindPhoneWeights(() => false);
  expect([MIN_TEXT_WEIGHT, MAX_TEXT_WEIGHT, MAX_PHONE_TEXT_WEIGHT, MAX_CODE_WEIGHT]).toEqual([300, 550, 600, 600]);
  expect(Object.values(WEIGHT_BASE).every((weight) => weight <= MAX_TEXT_WEIGHT)).toBe(true);
  expect(Object.values(WEIGHT_BASE).every((weight) => weight >= MIN_TEXT_WEIGHT)).toBe(true);
  expect(Object.values(CODE_WEIGHT_BASE).every((weight) => weight <= MAX_CODE_WEIGHT)).toBe(true);
  for (const base of [100, 300, 400, 600, 650, 900]) expect(weightValue(base)).toBeLessThanOrEqual(MAX_TEXT_WEIGHT);
  expect(weightValue(900)).toBe(550);
  expect(weightValue(100)).toBe(300);
  bindPhoneWeights(() => true);
  for (const base of [100, 300, 400, 600, 650, 900]) expect(weightValue(base)).toBeLessThanOrEqual(MAX_PHONE_TEXT_WEIGHT);
  expect(weightValue(900)).toBe(600);
  expect(weightValue(100)).toBe(300);
  bindPhoneWeights(() => false);
  expect(codeWeightValue(900)).toBe(600);
  // Every code font stack face (a custom stack's `SFMono-Bold` included) and default stack stays within 600.
  const faces = ["SFMono-Regular", "SFMono-Medium", "SFMono-SemiBold", "SFMono-Bold", "SF Mono", ...Object.values(DEFAULT_FONT_STACKS).flatMap((stacks) => [...parseFontStack(stacks.ui), ...parseFontStack(stacks.mono)])];
  for (const face of faces) {
    const weight = candidateFor(face).weight;
    if (weight !== undefined) expect(codeWeightValue(weight)).toBeLessThanOrEqual(MAX_CODE_WEIGHT);
  }
});

test("weightClass and weightValue resolve the text tokens and clamp base numbers, +50 on phones", () => {
  bindPhoneWeights(() => false);
  expect([weightClass("normal"), weightClass("book"), weightClass("bold"), weightValue("medium")]).toEqual(["font-[300]", "font-[400]", "font-[550]", 450]);
  expect([weightClass(650), weightClass(100)]).toEqual(["font-[550]", "font-[300]"]);
  bindPhoneWeights(() => true);
  expect([weightClass("normal"), weightClass("book"), weightClass("bold"), weightValue("medium")]).toEqual(["font-[350]", "font-[450]", "font-[600]", 500]);
  expect([weightClass(650), weightClass(100)]).toEqual(["font-[600]", "font-[300]"]);
  bindPhoneWeights(() => false);
});

test("the removed Font weight setting has no key or default, and an old saved offset is ignored", () => {
  const d = DEFAULT_APPEARANCE_SETTINGS.pointer;
  expect(APPEARANCE_SETTING_KEYS).not.toContain("fontWeightOffset");
  expect("fontWeightOffset" in d).toBe(false);
  expect("fontWeightOffset" in DEFAULT_APPEARANCE_SETTINGS.touch).toBe(false);
  expect(parseAppearanceSettings({ fontWeightOffset: -100, uiBaseFontSize: 16 }, d)).toEqual({ ...d, uiBaseFontSize: 16 });
  expect(parseAppearanceSettings({ fontWeightOffset: "heavy" }, d)).toEqual(d);
});
