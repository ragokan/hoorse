// Settings › Appearance's Interface and Code font choices: the Mac and Android offer the bundled fonts without an
// installed-font check, register the chosen ones before the first frame, and draw them; iOS bundles none. Saved ids
// (old and new) parse.
//   nsh test src/ui/appearance/font-choices.test.tsx
import { expect, open, test } from "nsh/test";
import { BUNDLED_FONT_FAMILIES } from "./bundled-fonts";
import { DEFAULT_CODE_FONT_LABEL, DEFAULT_UI_FONT_LABEL, fontMenuOptions, parseFontStack } from "./fonts";
import { CODE_FONT_CHOICES, DEFAULT_APPEARANCE_SETTINGS, parseAppearanceSettings, parseFontChoice, UI_FONT_CHOICES } from "./settings";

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

test("the chosen bundled font registers before the root mounts; System registers nothing", async () => {
  const saved = (choices: Record<string, string>) => ({ "@hoorse:app-settings": JSON.stringify(choices) });
  const mac = { platform: "macos" } as const;
  const inter = await open("./dev/ChosenFontsEntry.tsx", { ...mac, storage: saved({ uiFont: "inter", codeFont: "default" }) });
  await inter.waitFor("id:chosen-registry");
  expect(inter.texts()).toContain("inter=Inter Variable");
  expect(inter.texts()).toContain("selected=inter");
  expect(inter.spanStyle("text:The quick brown fox").fontFamily).toBe("Inter Variable");
  expect(inter.spanStyle("text:const value = 1;").fontFamily).not.toBe("Geist Mono");
  inter.dispose();

  const geist = await open("./dev/ChosenFontsEntry.tsx", { ...mac, storage: saved({ uiFont: "geist", codeFont: "geist-mono" }) });
  await geist.waitFor("id:chosen-registry");
  expect(geist.texts()).toContain("geist=Geist,geist-mono=Geist Mono");
  expect(geist.texts()).toContain("selected=geist,geist-mono");
  expect(geist.spanStyle("text:The quick brown fox").fontFamily).toBe("Geist");
  expect(geist.spanStyle("text:const value = 1;").fontFamily).toBe("Geist Mono");
  expect(geist.spanStyle("text:const value = 1;").fontWeight).toBe(400);
  geist.dispose();

  const system = await open("./dev/ChosenFontsEntry.tsx", { ...mac, storage: saved({ uiFont: "default", codeFont: "default" }) });
  await system.waitFor("id:chosen-registry");
  expect(system.texts()).toContain("none");
  expect(system.texts()).toContain("selected=");
  expect(system.spanStyle("text:The quick brown fox").fontFamily).not.toBe("Geist");
  system.dispose();
});

test("Android registers the chosen bundled fonts before the root mounts and offers every font", async () => {
  const saved = (choices: Record<string, string>) => ({ "@hoorse:app-settings": JSON.stringify(choices) });
  const android = { platform: "android" } as const;
  const inter = await open("./dev/ChosenFontsEntry.tsx", { ...android, storage: saved({ uiFont: "inter", codeFont: "default" }) });
  await inter.waitFor("id:chosen-registry");
  expect(inter.texts()).toContain("inter=Inter Variable");
  expect(inter.texts()).toContain("ui=default,geist,inter code=default,geist-mono");
  expect(inter.spanStyle("text:The quick brown fox").fontFamily).toBe("Inter Variable");
  inter.dispose();

  const geist = await open("./dev/ChosenFontsEntry.tsx", { ...android, storage: saved({ uiFont: "geist", codeFont: "geist-mono" }) });
  await geist.waitFor("id:chosen-registry");
  expect(geist.texts()).toContain("geist=Geist,geist-mono=Geist Mono");
  expect(geist.spanStyle("text:The quick brown fox").fontFamily).toBe("Geist");
  expect(geist.spanStyle("text:const value = 1;").fontFamily).toBe("Geist Mono");
  expect(geist.spanStyle("text:const value = 1;").fontWeight).toBe(400);
  geist.dispose();

  const system = await open("./dev/ChosenFontsEntry.tsx", { ...android, storage: saved({ uiFont: "default", codeFont: "default" }) });
  await system.waitFor("id:chosen-registry");
  expect(system.texts()).toContain("none");
  expect(system.spanStyle("text:The quick brown fox").fontFamily).not.toBe("Geist");
  system.dispose();
});

test("the Mac menus offer every bundled font", async () => {
  const app = await open("./dev/ChosenFontsEntry.tsx", { platform: "macos" });
  await app.waitFor("id:chosen-options");
  expect(app.texts()).toContain("ui=default,geist,inter code=default,geist-mono");
  app.dispose();
});

test("iOS ships no bundled fonts: nothing is offered, registered or drawn, and a saved choice reads as System", async () => {
  const saved = { "@hoorse:app-settings": JSON.stringify({ uiFont: "inter", codeFont: "geist-mono" }) };
  const app = await open("./dev/ChosenFontsEntry.tsx", { platform: "ios", storage: saved });
  await app.waitFor("id:chosen-registry");
  expect(app.texts()).toContain("none");
  expect(app.texts()).toContain("ui=default code=default");
  expect(app.spanStyle("text:The quick brown fox").fontFamily).not.toBe("Inter Variable");
  expect(app.spanStyle("text:const value = 1;").fontFamily).not.toBe("Geist Mono");
  app.dispose();
});
