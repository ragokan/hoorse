import type { ThemeTokens } from "../../appearance/theme";
import type { ColorToken } from "../../text";

/**
 * `ColorToken` at run time, from a theme's tokens: NSH types a `font-*` token as a family and a `px` value as a
 * number, the rest (every color) as strings, which is what an Icon's `color` / `hoverColor` takes.
 */
export function iconColorNames(tokens: ThemeTokens): ColorToken[] {
  return Object.entries(tokens)
    .filter(([name, value]) => typeof value === "string" && !name.startsWith("font-") && !/^-?\d+(\.\d+)?px$/.test(value))
    .map(([name]) => name as ColorToken);
}
