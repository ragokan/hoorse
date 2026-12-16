// Settings › Appearance's Interface and Code font choices: the bundled fonts are offered everywhere without an
// installed-font check, saved ids (old and new) parse, and the theme and code text draw in the bundled families.
//   nsh test src/ui/appearance/font-choices.test.tsx
import { expect, test } from "nsh/test";
import { BUNDLED_FONT_FAMILIES } from "./bundled-fonts";
import { DEFAULT_CODE_FONT_LABEL, DEFAULT_UI_FONT_LABEL, fontMenuOptions, parseFontStack } from "./fonts";
import { CODE_FONT_CHOICES, DEFAULT_APPEARANCE_SETTINGS, parseAppearanceSettings, parseFontChoice, UI_FONT_CHOICES } from "./settings";
import { codeFontChoice, codeFontStyle, reportProbe, uiFont, uiFontChoice, updateAppearance } from "./store";

test("the listed fonts, in Settings' order: Interface has Geist and Inter, Code has Geist Mono", () => {
  expect(UI_FONT_CHOICES.map((c) => c.label)).toEqual(["Geist", "Inter"]);
  expect(UI_FONT_CHOICES.find((c) => c.id === "geist")?.stack).toBe(`"Geist"`);
  expect(UI_FONT_CHOICES.find((c) => c.id === "inter")?.stack).toBe(`"Inter Variable"`);
  expect(CODE_FONT_CHOICES.map((c) => c.label)).toEqual(["Geist Mono"]);
  expect(CODE_FONT_CHOICES.find((c) => c.id === "geist-mono")?.stack).toBe(`"Geist Mono"`);
});

test("the choices' stacks name the families the bundled font files register under", () => {
  for (const choice of [...UI_FONT_CHOICES, ...CODE_FONT_CHOICES]) {
    expect(BUNDLED_FONT_FAMILIES[choice.id]).toBe(parseFontStack(choice.stack)[0]);
  }
  expect(BUNDLED_FONT_FAMILIES).toEqual({ geist: "Geist", inter: "Inter Variable", "geist-mono": "Geist Mono" });
});

test("a menu offers Default first, then every listed font, with no installed-font check", () => {
  expect(fontMenuOptions(UI_FONT_CHOICES, DEFAULT_UI_FONT_LABEL).map((o) => o.label)).toEqual([
    DEFAULT_UI_FONT_LABEL,
    "Geist",
    "Inter",
  ]);
  expect(fontMenuOptions(UI_FONT_CHOICES, DEFAULT_UI_FONT_LABEL).map((o) => o.id)).toEqual(["default", "geist", "inter"]);
  expect(fontMenuOptions(CODE_FONT_CHOICES, DEFAULT_CODE_FONT_LABEL).map((o) => o.id)).toEqual(["default", "geist-mono"]);
});

test("old and current saved choices parse; unknown or removed ids read as Default", () => {
  expect(parseFontChoice("geist", UI_FONT_CHOICES)).toBe("geist");
  expect(parseFontChoice("inter", UI_FONT_CHOICES)).toBe("inter");
  expect(parseFontChoice("geist-mono", CODE_FONT_CHOICES)).toBe("geist-mono");
  const parsed = parseAppearanceSettings({ uiFont: "inter", codeFont: "geist-mono" }, DEFAULT_APPEARANCE_SETTINGS.pointer);
  expect([parsed.uiFont, parsed.codeFont]).toEqual(["inter", "geist-mono"]);
  for (const id of ["avenir-next", "menlo", "comic-sans", undefined, 42]) expect(parseFontChoice(id, UI_FONT_CHOICES)).toBe("default");
  for (const id of ["menlo", "fira-code", "jetbrains-mono", "monaco", undefined]) expect(parseFontChoice(id, CODE_FONT_CHOICES)).toBe("default");
});

test("choosing each bundled font draws in its bundled family, whatever the probe measured", () => {
  reportProbe({ Geist: false, "Inter Variable": false, "Geist Mono": false });
  updateAppearance({ uiFont: "geist", codeFont: "geist-mono" });
  expect(uiFontChoice()).toBe("geist");
  expect(uiFont().family).toBe("Geist");
  expect(codeFontChoice()).toBe("geist-mono");
  expect(codeFontStyle().fontFamily).toBe("Geist Mono");
  expect(codeFontStyle().fontWeight).toBe("400");

  updateAppearance({ uiFont: "inter" });
  expect(uiFontChoice()).toBe("inter");
  expect(uiFont().family).toBe("Inter Variable");

  updateAppearance({ uiFont: "default", codeFont: "default" });
  expect(uiFontChoice()).toBe("default");
  expect(codeFontChoice()).toBe("default");
});
