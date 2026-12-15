// Settings › Appearance's Interface and Code font choices: the listed fonts, the installed ones the menus offer,
// a saved id that is unknown or not installed reads as Default, and the faces the theme and code text draw in.
//   nsh test src/ui/appearance/font-choices.test.tsx
import { expect, test } from "nsh/test";
import { DEFAULT_CODE_FONT_LABEL, DEFAULT_UI_FONT_LABEL, fontMenuOptions, installedChoice } from "./fonts";
import { CODE_FONT_CHOICES, parseFontChoice, UI_FONT_CHOICES } from "./settings";
import { codeFontChoice, codeFontStyle, reportProbe, uiFont, uiFontChoice, updateAppearance } from "./store";

const onlyInter = (family: string) => family === "Inter";
const everything = () => true;

test("the listed fonts, in Settings' order: Interface has Geist and Inter, Code has Geist Mono", () => {
  expect(UI_FONT_CHOICES.map((c) => c.label)).toEqual(["Geist", "Inter"]);
  expect(UI_FONT_CHOICES.find((c) => c.id === "geist")?.stack).toBe(`"Geist"`);
  expect(CODE_FONT_CHOICES.map((c) => c.label)).toEqual(["Geist Mono"]);
  expect(CODE_FONT_CHOICES.find((c) => c.id === "geist-mono")?.stack).toBe(`"Geist Mono"`);
});

test("a menu offers Default first, then only the listed fonts installed here, in list order", () => {
  expect(fontMenuOptions(UI_FONT_CHOICES, DEFAULT_UI_FONT_LABEL, everything).map((o) => o.label)).toEqual([
    DEFAULT_UI_FONT_LABEL,
    "Geist",
    "Inter",
  ]);
  expect(fontMenuOptions(UI_FONT_CHOICES, DEFAULT_UI_FONT_LABEL, onlyInter).map((o) => o.id)).toEqual(["default", "inter"]);
  expect(fontMenuOptions(CODE_FONT_CHOICES, DEFAULT_CODE_FONT_LABEL, () => false).map((o) => o.id)).toEqual(["default"]);
});

test("a saved id of a removed font reads as Default", () => {
  for (const id of ["avenir-next", "menlo"]) expect(parseFontChoice(id, UI_FONT_CHOICES)).toBe("default");
  for (const id of ["menlo", "fira-code", "jetbrains-mono", "monaco"]) expect(parseFontChoice(id, CODE_FONT_CHOICES)).toBe("default");
});

test("an unknown saved id is Default; a listed one stays; a listed font not installed is not offered", () => {
  expect(parseFontChoice("comic-sans", CODE_FONT_CHOICES)).toBe("default");
  expect(parseFontChoice(undefined, CODE_FONT_CHOICES)).toBe("default");
  expect(parseFontChoice("geist-mono", CODE_FONT_CHOICES)).toBe("geist-mono");
  expect(installedChoice(UI_FONT_CHOICES, "inter", onlyInter)?.id).toBe("inter");
  expect(installedChoice(UI_FONT_CHOICES, "geist", onlyInter)).toBeUndefined();
  expect(installedChoice(CODE_FONT_CHOICES, "geist-mono", everything)?.id).toBe("geist-mono");
  expect(installedChoice(CODE_FONT_CHOICES, "comic-sans", everything)).toBeUndefined();
});

test("Inter is the Interface face and Geist Mono the code face, in the theme's and in codeFontStyle()", () => {
  reportProbe({ Inter: true, "Geist Mono": true, Geist: false });
  updateAppearance({ uiFont: "inter", codeFont: "geist-mono" });
  expect(uiFontChoice()).toBe("inter");
  expect(uiFont().family).toBe("Inter");
  expect(codeFontChoice()).toBe("geist-mono");
  expect(codeFontStyle().fontFamily).toBe("Geist Mono");
  expect(codeFontStyle().fontWeight).toBeUndefined();
});

test("an uninstalled saved choice draws exactly as Default does", () => {
  reportProbe({ Geist: false, "Geist Mono": false });
  updateAppearance({ uiFont: "default", codeFont: "default" });
  const ui = uiFont();
  const code = codeFontStyle();
  updateAppearance({ uiFont: "geist", codeFont: "geist-mono" });
  expect(uiFontChoice()).toBe("default");
  expect(codeFontChoice()).toBe("default");
  expect(uiFont()).toEqual(ui);
  expect(codeFontStyle()).toEqual(code);
});
