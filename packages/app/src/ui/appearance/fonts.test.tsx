// Each platform's default font stacks, Default menu labels and how they resolve.
//   nsh test src/ui/appearance/fonts.test.tsx
import { platform } from "nsh";
import { expect, open, test } from "nsh/test";
import { codeTextStyle } from "../text";
import {
  DEFAULT_CODE_FONT_LABEL,
  DEFAULT_FONT_STACKS,
  DEFAULT_MONO_FONT_STACK,
  DEFAULT_UI_FONT_LABEL,
  FONT_STACK_PLATFORM,
  NO_LIGATURES,
  NO_LIGATURES_CLASS,
  NO_LIGATURES_STYLE,
  resolveFontStack,
} from "./fonts";
import { codeFontStyle } from "./store";

test("stacks per platform; the Mac's is the desktop stack and a phone/tablet browser's is the system stack", () => {
  expect(DEFAULT_FONT_STACKS.ios).toEqual({ ui: "system-ui", mono: "ui-monospace" });
  expect(DEFAULT_FONT_STACKS.android).toEqual({ ui: "normal", mono: "monospace" });
  expect(DEFAULT_FONT_STACKS.mobile).toEqual({ ui: "system-ui", mono: "ui-monospace" });
  expect(DEFAULT_FONT_STACKS.desktop.mono.split(", ")[0]).toBe("SFMono-Regular");
  // The test runtime's own platform picks its row.
  const expected =
    platform.os === "ios" ? "ios" : platform.os === "android" ? "android" : !platform.desktop ? "mobile" : "desktop";
  expect(FONT_STACK_PLATFORM).toBe(expected);
  expect(DEFAULT_MONO_FONT_STACK).toBe(DEFAULT_FONT_STACKS[expected].mono);
});

test("the Default label is System on phones and tablets, named on the desktop", () => {
  if (platform.desktop) {
    expect(DEFAULT_UI_FONT_LABEL).toBe("Default (SF Pro)");
    expect(DEFAULT_CODE_FONT_LABEL).toBe("Default (SF Mono)");
  } else {
    expect(DEFAULT_UI_FONT_LABEL).toBe("System");
    expect(DEFAULT_CODE_FONT_LABEL).toBe("System");
  }
});

test("the iOS, Android and phone/tablet browser stacks are the system faces, at their own weight", () => {
  const none = () => false;
  expect(resolveFontStack(DEFAULT_FONT_STACKS.android.ui, none)).toEqual({ family: "system-ui" });
  expect(resolveFontStack(DEFAULT_FONT_STACKS.android.mono, none)).toEqual({ family: "monospace" });
  expect(resolveFontStack(DEFAULT_FONT_STACKS.ios.ui, none)).toEqual({ family: "system-ui" });
  expect(resolveFontStack(DEFAULT_FONT_STACKS.ios.mono, none)).toEqual({ family: "monospace" });
  expect(resolveFontStack(DEFAULT_FONT_STACKS.mobile.ui, none)).toEqual({ family: "system-ui" });
  expect(resolveFontStack(DEFAULT_FONT_STACKS.mobile.mono, none)).toEqual({ family: "monospace" });
});

for (const [os, stack, mono] of [["ios", "system-ui", "ui-monospace"], ["android", "normal", "monospace"]] as const) {
  test(`${os}: the app takes ${os}'s stacks; code draws in the system monospace at its regular weight`, async () => {
    const app = await open("../gallery/entry.tsx", { platform: os, width: 1194, height: 834 });
    await app.waitFor("id:page-typography");
    await app.waitFor(`text:UI: ${stack}`);
    const code = app.spanStyle(`text:Code: ${mono}`);
    expect(code.fontFamily).toBe("monospace");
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

test("macos: the Mac keeps the web file's stacks", async () => {
  const app = await open("../gallery/entry.tsx", { platform: "macos", width: 1200, height: 800 });
  await app.waitFor("id:page-typography");
  await app.waitFor("text:UI: -apple-system");
  await app.waitFor("text:Code: SFMono-Regular");
});
