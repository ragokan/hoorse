// Resolves every color an Icon can be given (`ColorToken`: the theme's string tokens that are not a font or a
// length) with `token()` under the app's applied theme, and draws an icon in each: icon-tints.test.tsx reads the result.
import { mount, type Tokens, token, View } from "nsh";
import { AppearanceProvider } from "../../appearance/provider";
import { DEFAULT_APPEARANCE_SETTINGS } from "../../appearance/settings";
import { buildThemeTokens } from "../../appearance/theme";
import { UiText, type ColorToken } from "../../text";
import { Icon, iconTintClasses } from "../Icon";
import { iconColorNames } from "./tint-names";

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

function unresolved(names: readonly ColorToken[]): string[] {
  const bad: string[] = [];
  for (const name of names) {
    const value = token(name as keyof Tokens);
    const classes = iconTintClasses(name, name);
    const classesOk = classes[0] === `tint-${name}` && classes[1] === `group-hover:tint-${name}`;
    if (typeof value !== "string" || !HEX.test(value) || !classesOk) bad.push(`${name}=${String(value)}`);
  }
  return bad;
}

const NAMES = iconColorNames(buildThemeTokens({ settings: DEFAULT_APPEARANCE_SETTINGS.pointer, uiFamily: "system-ui", monoFamily: "Menlo" }));

mount(() => (
  <AppearanceProvider>
    <View class="flex-1 gap-2 p-4">
      <UiText testID="icon-tints-count">{`colors ${NAMES.length}`}</UiText>
      <UiText testID="icon-tints-unresolved">{`unresolved: ${unresolved(NAMES).join(", ") || "none"}`}</UiText>
      <View class="flex-row flex-wrap gap-1">
        {NAMES.map((name) => (
          <Icon name="circle" size={12} color={name} hoverColor={name} />
        ))}
      </View>
    </View>
  </AppearanceProvider>
));