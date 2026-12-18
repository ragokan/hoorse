// Trustme's themes (src/trustme/index.ts). Hoorse's test runs resolve `#trustme` to the stub, so this test imports the
// module itself and mixes its palettes as a Trustme build does (ui/tokens.ts THEME_OPTIONS).
import { expect, test } from "nsh/test";
import { contrastRatio } from "../ui/color";
import { identityFill } from "../ui/appearance/theme";
import { IDENTITY_COLOR_NAMES, buildInkColors } from "../ui/tokens";
import { trustme } from "./index";

const THEMES = [
  ["Trustme Dark", () => buildInkColors(trustme!.ink)],
  ["Trustme Light", () => buildInkColors(trustme!.lightInk)],
] as const;

for (const [name, build] of THEMES) {
  test(`${name} holds WCAG AA: labels on the accent, text and syntax colours on the page and code wells`, () => {
    const colors = build();
    expect(contrastRatio(colors.accentForeground, colors.accent) >= 4.5).toBe(true);
    expect(contrastRatio(colors.foreground, colors.surface0) >= 7).toBe(true);
    // The accent as a mark (a ring, a check, the selected row's edge) is a non-text element: 3 : 1.
    expect(contrastRatio(colors.accentBright, colors.surface0) >= 3).toBe(true);
    expect(contrastRatio(colors.accentBright, colors.surfaceSidebar) >= 3).toBe(true);
    // The bolder usage orange: a fill that clears 3 : 1 on the meter track, and text at least as legible as the warning.
    expect(contrastRatio(colors.statusWarningStrong, colors.surface3) >= 3).toBe(true);
    for (const background of ["surface0", "surface1", "surface2", "surface3", "surfaceSidebar", "surfaceWell"] as const) {
      expect([background, contrastRatio(colors.statusWarningStrongText, colors[background]) >= contrastRatio(colors.statusWarning, colors[background])]).toEqual([background, true]);
    }
    for (const background of ["surfaceWell", "surface0"] as const) {
      for (const [kind, style] of Object.entries(colors.syntax)) {
        expect([kind, background, contrastRatio(style.color, colors[background] as string) >= 4.5]).toEqual([kind, background, true]);
      }
    }
    // The muted tone, and error text on the lightest surface it sits on.
    for (const background of ["surface0", "surface2"] as const) {
      expect([background, contrastRatio(colors.foregroundMuted, colors[background]) >= 4.5]).toEqual([background, true]);
    }
    expect(contrastRatio(colors.destructiveText, colors.surface3) >= 4.5).toBe(true);
    expect(contrastRatio(colors.statusDangerText, colors.surface2) >= 4.5).toBe(true);
  });
}

test("Trustme Dark keeps the one Trustme theme's accent and signal colours, so a saved `trustme` still names it", () => {
  const colors = buildInkColors(trustme!.ink);
  expect(trustme!.ink.accent).toBe("#1a73e8");
  // The page is the old sidebar colour: every theme's chat takes its sidebar's (packages/app/src/ui/tokens.ts).
  expect(trustme!.ink.background).toBe("#151618");
  expect(colors.statusWarningStrong).toBe("#fa7c20");
  expect(colors.statusWarningStrongText).toBe("#fda30b");
  expect(colors.terminal.selectionBackground).toBe("rgba(255, 255, 255, 0.2)");
  expect(trustme!.desktopProfile.channel).toBe("trustme");
});

test("Trustme Light is a light page in the same blue as Trustme Dark's", () => {
  const { lightInk, ink } = trustme!;
  expect(lightInk.scheme).toBe("light");
  expect(ink.scheme).toBeUndefined();
  expect(lightInk.accent).toBe(ink.accent);
  const light = buildInkColors(lightInk);
  expect(contrastRatio(light.surface0, "#ffffff") < 1.1).toBe(true);
  expect(light.terminal.selectionBackground).not.toBe("rgba(255, 255, 255, 0.2)");
  // The destructive button's white label.
  expect(contrastRatio(light.destructiveForeground, light.destructive) >= 4.5).toBe(true);
});

test("in Trustme Light a project tile's fill is deepened until its initial, in the sidebar's colour, reads", () => {
  const light = buildInkColors(trustme!.lightInk);
  const dark = buildInkColors(trustme!.ink);
  for (const name of IDENTITY_COLOR_NAMES) {
    expect([name, contrastRatio(light.surfaceSidebar, identityFill(name, light, true)) >= 4.5]).toEqual([name, true]);
    expect([name, contrastRatio(dark.surfaceSidebar, identityFill(name, dark, false)) >= 4.5]).toEqual([name, true]);
  }
});
