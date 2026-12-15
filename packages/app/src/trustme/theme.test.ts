// Trustme's theme (src/trustme/index.ts). Hoorse's test runs resolve `#trustme` to the stub, so this test imports the
// module itself and mixes its palette as a Trustme build does (ui/tokens.ts THEME_OPTIONS).
import { expect, test } from "nsh/test";
import { contrastRatio } from "../ui/color";
import { buildInkColors } from "../ui/tokens";
import { trustme } from "./index";

test("Trustme's theme holds WCAG AA: labels on the accent, text and syntax colours on the page and code wells", () => {
  const colors = buildInkColors(trustme!.ink);
  expect(contrastRatio(colors.accentForeground, colors.accent) >= 4.5).toBe(true);
  expect(contrastRatio(colors.foreground, colors.surface0) >= 7).toBe(true);
  // The accent as a mark (a ring, a check, the selected row's edge) is a non-text element: 3 : 1.
  expect(contrastRatio(colors.accentBright, colors.surface0) >= 3).toBe(true);
  // The bolder usage orange: a fill that clears 3 : 1 on the meter track, and text at least as legible as the warning.
  expect(colors.statusWarningStrong).toBe("#fa7c20");
  expect(colors.statusWarningStrongText).toBe("#fda30b");
  expect(contrastRatio(colors.statusWarningStrong, colors.surface3) >= 3).toBe(true);
  for (const background of ["surface0", "surface1", "surface2", "surface3", "surfaceSidebar", "surfaceWell"] as const) {
    expect([background, contrastRatio(colors.statusWarningStrongText, colors[background]) >= contrastRatio(colors.statusWarning, colors[background])]).toEqual([background, true]);
  }
  for (const background of ["surfaceWell", "surface0"] as const) {
    for (const [kind, style] of Object.entries(colors.syntax)) {
      expect([kind, background, contrastRatio(style.color, colors[background] as string) >= 4.5]).toEqual([kind, background, true]);
    }
  }
});

test("a Trustme build starts in its own theme, and only a Trustme build has it", () => {
  expect(trustme!.ink.accent).toBe("#1a73e8");
  expect(trustme!.desktopProfile.channel).toBe("trustme");
});