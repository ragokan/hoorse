// Every color an Icon can emit as `tint-<color>` / `group-hover:tint-<color>` is a theme token that resolves to a
// color, in the theme.json fallback, under every preset `setTheme` applies, and with `token()` in a running app.
// (NSH logs an unknown run-time class as `unknown classes: …` on stderr, which a test cannot read: this checks
// the names instead.)
import { expect, open, test } from "nsh/test";
import { DEFAULT_APPEARANCE_SETTINGS } from "../../appearance/settings";
import { buildThemeTokens } from "../../appearance/theme";
import { THEME_OPTIONS } from "../../tokens";
import { ICON_DEFAULT_COLOR, iconTintClasses, runtimeTintStyle } from "../Icon";
import { iconColorNames } from "./tint-names";

/** A preset's color as `tokens.ts` writes it: hex or `rgb(a)(…)` (`token()` gives `#rrggbbaa` for both). */
const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([^)]*\))$/i;
const tokensFor = (theme = DEFAULT_APPEARANCE_SETTINGS.pointer.theme) =>
  buildThemeTokens({ settings: { ...DEFAULT_APPEARANCE_SETTINGS.pointer, theme }, uiFamily: "system-ui", monoFamily: "Menlo" });
const NAMES = iconColorNames(tokensFor());

test("Icon's classes: tint-<color>, foreground by default, group-hover:tint-<hover>", () => {
  expect(iconTintClasses()).toEqual([`tint-${ICON_DEFAULT_COLOR}`]);
  expect(iconTintClasses("foreground-muted", "foreground")).toEqual(["tint-foreground-muted", "group-hover:tint-foreground"]);
  expect(NAMES).toContain(ICON_DEFAULT_COLOR);
  expect(NAMES).toContain("foreground-muted");
  expect(NAMES.length).toBeGreaterThanOrEqual(99);
});

test("runtimeColor: a color from data tints over the token; empty or unset leaves the token", () => {
  expect(runtimeTintStyle("#4f8cff")).toEqual({ tintColor: "#4f8cff" });
  expect(runtimeTintStyle(" rgb(230, 162, 60) ")).toEqual({ tintColor: "rgb(230, 162, 60)" });
  expect(runtimeTintStyle("")).toBeUndefined();
  expect(runtimeTintStyle("  ")).toBeUndefined();
  expect(runtimeTintStyle(null)).toBeUndefined();
  expect(runtimeTintStyle(undefined)).toBeUndefined();
});

test("every preset setTheme applies has every icon color, as a color", () => {
  for (const option of THEME_OPTIONS) {
    const tokens = tokensFor(option.name);
    const bad = NAMES.filter((name) => typeof tokens[name] !== "string" || !COLOR.test(String(tokens[name])));
    expect(`${option.name}: ${bad.join(", ") || "all colors"}`).toBe(`${option.name}: all colors`);
  }
});

test("token() resolves every icon color in the running app (the applied theme)", async () => {
  const app = await open("./TintEntry.tsx", { platform: "macos", width: 600, height: 400 });
  await app.waitFor("id:icon-tints-unresolved");
  expect(app.texts()).toContain(`colors ${NAMES.length}`);
  expect(app.texts()).toContain("unresolved: none");
  app.dispose();
});