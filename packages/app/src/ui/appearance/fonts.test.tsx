// The system faces the theme names, their Default menu labels and the ligature settings.
//   nsh test src/ui/appearance/fonts.test.tsx
import { platform } from "nsh";
import { expect, open, test } from "nsh/test";
import { codeTextStyle } from "../text";
import { DEFAULT_CODE_FONT_LABEL, DEFAULT_MONO_FONT, DEFAULT_UI_FONT, DEFAULT_UI_FONT_LABEL, NO_LIGATURES, NO_LIGATURES_CLASS, NO_LIGATURES_STYLE } from "./fonts";
import { codeFontStyle } from "./store";

test("the Default label is System on phones and tablets, named on the desktop", () => {
  if (platform.desktop) {
    expect(DEFAULT_UI_FONT_LABEL).toBe("Default (SF Pro)");
    expect(DEFAULT_CODE_FONT_LABEL).toBe("Default (SF Mono)");
  } else {
    expect(DEFAULT_UI_FONT_LABEL).toBe("System");
    expect(DEFAULT_CODE_FONT_LABEL).toBe("System");
  }
});

for (const os of ["macos", "ios", "android"] as const) {
  test(`${os}: text draws in the system face and code in the system monospace at its regular weight`, async () => {
    const app = await open("../gallery/entry.tsx", { platform: os, width: 1194, height: 834 });
    await app.waitFor("id:page-typography");
    await app.waitFor(`text:UI: ${DEFAULT_UI_FONT}`);
    const code = app.spanStyle(`text:Code: ${DEFAULT_MONO_FONT}`);
    expect(code.fontFamily).toBe("ui-monospace, monospace");
    expect(code.fontWeight).toBe(400);
  });
}

test("ligatures and contextual alternates are off in the shared text and code styles", () => {
  expect(NO_LIGATURES).toBe('"liga" 0, "clig" 0, "calt" 0, "dlig" 0');
  expect(NO_LIGATURES_STYLE.fontFeatureSettings).toBe(NO_LIGATURES);
  expect(codeFontStyle().fontFeatureSettings).toBe(NO_LIGATURES);
  expect(codeTextStyle().fontFeatureSettings).toBe(NO_LIGATURES);
  for (const tag of ["liga", "clig", "calt", "dlig"]) expect(NO_LIGATURES_CLASS).toContain(`'${tag}'_0`);
});
