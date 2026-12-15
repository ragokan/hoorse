import { Image, type StyleProp, type ViewStyle } from "nsh";
import type { ColorToken } from "../text";
import { FILLED_VARIANTS, ICON_ASSETS, type IconName, type IconStrokeWidth, STROKE_VARIANTS } from "./registry";

export { CUSTOM_ICON_NAMES, FILLED_VARIANTS, type IconName, type IconStrokeWidth, LUCIDE_ICON_NAMES } from "./registry";

/** Glyph sizes (`ICON_SIZE` in styles/theme.ts, pointer values). */
export const ICON_SIZE = { xs: 12, sm: 14, md: 16, lg: 20 } as const;
export type IconSizeName = keyof typeof ICON_SIZE;

export interface IconProps {
  name: IconName;
  /** A step (`xs` 12, `sm` 14, `md` 16, `lg` 20) or points (default `md`). */
  size?: IconSizeName | number;
  /** The color token the glyph is drawn in (default `foreground`). */
  color?: ColorToken;
  /** The color while the nearest `group` ancestor is hovered (`group-hover:`), e.g. `foreground` for muted toolbar glyphs. */
  hoverColor?: ColorToken;
  /**
   * A color from data, drawn in place of `color`: an Agent's own (model-picker-panes.tsx `AgentIcon` draws its star in
   * `agent.color`). A CSS color string (`#4f8cff`, `rgb(…)`, a named color); empty or unset leaves `color`, and so
   * does a value NSH can't read (it logs it). Never a literal in code: the app's own colors are tokens (`color`).
   */
  runtimeColor?: string | null;
  /**
   * Stroke width: 1.7 (the app's and the mockup's, default) or one of the widths some icons are drawn with
   * (`2.4` plus; `2.2` folder-plus, keyboard, folder, check, x; `2` chevron-right).
   * Other combinations fall back to 1.7.
   */
  strokeWidth?: IconStrokeWidth;
  /**
   * The glyph filled with its color too (`fill: theme.colors.foreground`): the
   * pinned usage pin, Stop's square. Icons without a filled variant (`FILLED_VARIANTS`: `pin`, `square`) draw
   * their outline.
   */
  filled?: boolean;
  /** What screen readers say; without it the icon is decorative and hidden from them. */
  accessibilityLabel?: string;
  class?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** The glyph's color without `color`. */
export const ICON_DEFAULT_COLOR: ColorToken = "foreground";

/**
 * The tint classes an icon emits: `tint-<color>` and `group-hover:tint-<hoverColor>`. Each color is a theme
 * token (`ColorToken`), so the runtime resolves the class (icons/dev/icon-tints.test.tsx checks each one with `token()`).
 */
export function iconTintClasses(color?: ColorToken, hoverColor?: ColorToken): string[] {
  const parts = [`tint-${color ?? ICON_DEFAULT_COLOR}`];
  if (hoverColor) parts.push(`group-hover:tint-${hoverColor}`);
  return parts;
}

/** `runtimeColor` as the image's style: its tint over the `tint-<color>` class (a style wins over classes). */
export function runtimeTintStyle(color: string | null | undefined): { tintColor: string } | undefined {
  const value = color?.trim();
  return value ? { tintColor: value } : undefined;
}

export function iconPixelSize(size: IconSizeName | number | undefined): number {
  return typeof size === "number" ? size : ICON_SIZE[size ?? "md"];
}

/**
 * A Lucide 1.83.0 glyph (or one of Hoorse's marks), a template image tinted with a theme color.
 * `<Icon name="git-branch" size="sm" color="foreground-muted" />`
 */
export function Icon(props: IconProps) {
  const src = () => {
    if (props.filled && FILLED_VARIANTS[props.name]) return FILLED_VARIANTS[props.name]!;
    const width = props.strokeWidth;
    return (width && width !== 1.7 ? STROKE_VARIANTS[width]?.[props.name] : undefined) ?? ICON_ASSETS[props.name];
  };
  const classes = () => {
    const parts = iconTintClasses(props.color, props.hoverColor);
    if (props.class) parts.push(props.class);
    return parts.join(" ");
  };
  return (
    <Image
      src={src()}
      class={classes()}
      style={[{ width: iconPixelSize(props.size), height: iconPixelSize(props.size) }, runtimeTintStyle(props.runtimeColor), props.style]}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityElementsHidden={!props.accessibilityLabel}
      testID={props.testID}
    />
  );
}