// The faces the theme names (`font-sans`, `font-mono`) and the settings every text takes with them.

import { isMobilePlatform } from "../../app/platform/form-factor";
import { DEFAULT_FONT_ID, type FontChoice } from "./settings";

/** The UI face unless a bundled Interface font is chosen: the platform's system face. */
export const DEFAULT_UI_FONT = "system-ui";

/**
 * The code face unless a bundled Code font is chosen: the system monospace, SF Mono on Apple. `monospace` is for
 * Chrome, which has no `ui-monospace` and would draw code in the proportional system font.
 */
export const DEFAULT_MONO_FONT = "ui-monospace, monospace";

/** The Default entry of the Interface font menu: the platform's system face, named on the desktop and "System" on phones and tablets. */
export const DEFAULT_UI_FONT_LABEL = isMobilePlatform ? "System" : "Default (SF Pro)";

/** The Default entry of the Code font menu: the platform's system monospace, named on the desktop and "System" on phones and tablets. */
export const DEFAULT_CODE_FONT_LABEL = isMobilePlatform ? "System" : "Default (SF Mono)";

/**
 * OpenType features that keep every glyph plain: no standard or contextual ligatures (`liga`, `clig`),
 * contextual alternates (`calt`) or discretionary ligatures (`dlig`). The one static setting is inherited
 * from the appearance provider's root and carried by the shared text and code styles.
 */
export const NO_LIGATURES = '"liga" 0, "clig" 0, "calt" 0, "dlig" 0';
/** NSH's `fontFeatureSettings` style (inherited through the tree; one static object, no per-row work). */
export const NO_LIGATURES_STYLE = { fontFeatureSettings: NO_LIGATURES };
/** The same setting as a Tailwind class, for a view's root whose text inherits it. */
export const NO_LIGATURES_CLASS = "font-features-['liga'_0,'clig'_0,'calt'_0,'dlig'_0]";

/** A Settings font menu: Default (labelled), then every listed bundled font, in list order. */
export function fontMenuOptions(choices: readonly FontChoice[], defaultLabel: string): { id: string; label: string }[] {
  return [{ id: DEFAULT_FONT_ID, label: defaultLabel }, ...choices.map((c) => ({ id: c.id, label: c.label }))];
}
