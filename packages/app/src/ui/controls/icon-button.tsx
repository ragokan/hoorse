import { context, type Edges, type JSX, type StyleProp, type ViewStyle } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Icon, type IconName, type IconStrokeWidth } from "../icons/Icon";
import type { ColorToken } from "../text";
import { cx } from "./shared";
import { floorSlop, rowIconHitSlop } from "./hit-slop";
import {
  bySizing,
  controlSizingForLayout,
  type ControlSizing,
  ICON_BUTTON_SIZING,
  layoutValue,
  type SizingValue,
  sizingClass,
  TOUCH_ICON_SIZE,
} from "../mobile/sizing";
import { TooltipContent } from "./tooltip";

export type IconButtonSize = "large" | "small" | "overlay";

/** A `large` frame's corners: 8 on the Mac, 12 touch-sized (the mockup's `.ibtn` and drawer `.ibtn`). */
const LARGE_RADIUS_CLASS = sizingClass("rounded", { touch: 12, pointer: 8 });

/** An `overlay` frame's corners: 12 on a pointer for the larger 40 pt frame; touch keeps the small frame's 6. */
const OVERLAY_RADIUS_CLASS = sizingClass("rounded", { touch: 6, pointer: 12 });

/**
 * The chrome the icon buttons under it take (`IconButtonChromeContext`): `header-island`
 * makes every one `large` and round, whatever it asks for, with a `foreground-secondary` glyph at rest (the compact
 * header's islands and the drawer's close: the mockup's phone `.tbtn`, t2).
 */
export type IconButtonChrome = "default" | "header-island";

const IconButtonChromeContext = context<IconButtonChrome>("default");

/** Gives the icon buttons made inside it a chrome (`IconButtonChromeProvider`): `value="header-island"`. */
export function IconButtonChromeProvider(props: { value: IconButtonChrome; children?: JSX.Element }) {
  return <IconButtonChromeContext.Provider value={props.value}>{props.children}</IconButtonChromeContext.Provider>;
}

/** Glyph size per frame (`iconButtonChromeGlyphSize`, pointer): large 16, small 14, overlay 22. */
export const ICON_BUTTON_GLYPH_SIZE: Record<IconButtonSize, number> = { large: 16, small: 14, overlay: 22 };

/** Glyph sizes per frame in both sizings: touch-sized every frame is `TOUCH_ICON_SIZE.md`. */
export const ICON_BUTTON_GLYPH_SIZING: Record<IconButtonSize, SizingValue> = {
  large: { touch: TOUCH_ICON_SIZE.md, pointer: ICON_BUTTON_GLYPH_SIZE.large },
  small: { touch: TOUCH_ICON_SIZE.md, pointer: ICON_BUTTON_GLYPH_SIZE.small },
  overlay: { touch: TOUCH_ICON_SIZE.md, pointer: ICON_BUTTON_GLYPH_SIZE.overlay },
};

/**
 * The frame's side: `large` by breakpoint (`bySizing`: 44 in the
 * compact layout and on touch devices, 28 on the Mac), `small` by the caller's `compact` and the device (44 on iOS
 * and Android, 20 on the Mac), `overlay` 40 on a pointer (44 touch-sized). Reactive.
 */
export function iconButtonFrameSize(size: IconButtonSize, compact = false): number {
  if (size === "large") return layoutValue(bySizing(ICON_BUTTON_SIZING.large));
  return ICON_BUTTON_SIZING[size][controlSizingForLayout(compact)];
}

/** The glyph's size (`iconButtonChromeGlyphSize`): by the caller's `compact` and the device. */
export function iconButtonGlyphSize(size: IconButtonSize, compact = false): number {
  return ICON_BUTTON_GLYPH_SIZING[size][controlSizingForLayout(compact)];
}

/**
 * The `hitSlop` an `IconButton` resolves for its sizing: the caller's own value wins; a `small` pointer
 * frame gets 4 pt on every side (20 + 8 = 28); a `large` frame and touch (44 pt) keep none.
 */
export function resolveIconButtonHitSlop(
  sizing: ControlSizing,
  size: IconButtonSize,
  hitSlop?: number | Partial<Edges>,
): number | Partial<Edges> | undefined {
  if (hitSlop !== undefined) return hitSlop;
  return floorSlop(ICON_BUTTON_SIZING[size][sizing], sizing) || undefined;
}

/**
 * The `hitSlop` for a `small` icon button with `gap` points to its neighbour: horizontal slop is capped
 * at half the gap so their press areas meet but never overlap, and the vertical 4 pt keeps the 28 pt
 * floor. Touch keeps its own (44 pt) sizing and gets none.
 */
export function resolveIconButtonGapHitSlop(gap: number, sizing: ControlSizing): Partial<Edges> | undefined {
  const slop = rowIconHitSlop(ICON_BUTTON_SIZING.small[sizing], gap, sizing);
  return slop.top ? slop : undefined;
}

export interface IconButtonProps {
  icon: IconName;
  /** What screen readers say (required: the button has no text). */
  accessibilityLabel: string;
  /** `large` 28 (headers, default), `small` 20 (rows, toolbars) or `overlay` 40 with a 22 pt glyph (the image viewer over a full-window image); touch-sized all are 44 (`iconButtonFrameSize`). */
  size?: IconButtonSize;
  /** The caller's compact layout: sizes a `small` frame and the glyph for touch. */
  compact?: boolean;
  /** A circle, for buttons inside a pill-shaped container (`round`). */
  round?: boolean;
  /** Held highlighted: a toggled panel, an open menu (`active`). */
  active?: boolean;
  disabled?: boolean;
  /** Glyph color at rest (default `foreground-muted`, the mockup's `.ibtn`; `foreground-secondary` in a `header-island`); it brightens to `hoverColor` on hover. */
  color?: ColorToken;
  /** Glyph color on hover, pressed and active (default `foreground`). */
  hoverColor?: ColorToken;
  /** Glyph size override (points). */
  glyphSize?: number;
  strokeWidth?: IconStrokeWidth;
  /** Tooltip label, with `shortcut` keys after it (e.g. `["mod", "b"]`). */
  tooltip?: string;
  shortcut?: string[];
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  /**
   * Rest before the tooltip shows, ms (default 0).
   * The sidebar header row and pane toolbars pass `TOOLTIP_DELAY.toolbar` (300).
   */
  tooltipDelay?: number;
  /**
   * The tooltip label's size: `sm` for a `small` button, `base` for a `large` one. Pass it for a button that is neither (a settings
   * info tip is a `small` frame with a `base` tooltip).
   */
  tooltipSize?: "sm" | "base";
  /**
   * Open or closed, for a button that shows something (ARIA's `aria-expanded`: a panel toggle, a menu trigger); `null` /
   * unset says nothing. With `hasPopup` it also styles as `active` while true (the `open` state,
   * which only a menu trigger gives); a panel toggle (the sidebar's) is only announced.
   */
  expanded?: boolean | null;
  /** Opens a popup the app shows itself (ARIA's `aria-haspopup`). */
  hasPopup?: boolean;
  class?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  onPress?: () => void;
  /**
   * How far outside its frame presses still count: a small pointer button defaults to 4 pt a side
   * (to the 28 pt Mac floor) unless the caller passes its own (the Files pane's toolbar button: 8),
   * with no change to its layout or look.
   */
  hitSlop?: number | Partial<Edges>;
  /** Replaces the glyph (a custom mark). */
  children?: JSX.Element;
}

/**
 * Icon-only header and toolbar control: a 40 (`overlay`), 28 (`large`) or 20 (`small`) pt frame (44 touch-sized),
 * radius 12 for `overlay` on a pointer (6 touch-sized), 8 for `large` (12 touch-sized, the mockup's `.ibtn`) and 6 for `small`, the
 * `interaction-highlight` fill (the surface's next step) while hovered, pressed or active, the glyph `foreground`
 * then, half opacity disabled, and the keyboard ring (`accent-bright`) drawn inside the frame. The glyph carries the
 * `<testID>-icon` test id.
 */
export function IconButton(props: IconButtonProps) {
  const island = IconButtonChromeContext() === "header-island";
  const size = (): IconButtonSize => (island ? "large" : (props.size ?? "large"));
  const frame = () => iconButtonFrameSize(size(), props.compact);
  return (
    <BaseButton
      class={cx(
        "group shrink-0 items-center justify-center p-0 hover:bg-interaction-highlight active:bg-interaction-highlight disabled:opacity-50",
        props.hasPopup && "aria-expanded:bg-interaction-highlight",
        "focus-visible:outline-2 focus-visible:outline-accent-bright focus-visible:-outline-offset-2",
        island || props.round
          ? "rounded-full"
          : size() === "large"
            ? LARGE_RADIUS_CLASS
            : size() === "overlay"
              ? OVERLAY_RADIUS_CLASS
              : "rounded-md",
        props.active && "bg-interaction-highlight",
        props.class,
      )}
      style={[{ width: frame(), height: frame() }, props.style]}
      disabled={props.disabled}
      selected={props.active}
      expanded={props.expanded}
      hasPopup={props.hasPopup}
      accessibilityLabel={props.accessibilityLabel}
      tooltip={
        props.tooltip ? (
          <TooltipContent
            label={props.tooltip}
            keys={props.shortcut}
            placement={props.tooltipPlacement ?? "bottom"}
            offset={8}
            delay={props.tooltipDelay ?? 0}
            labelSize={props.tooltipSize ?? (props.size === "small" ? "sm" : "base")}
          />
        ) : undefined
      }
      testID={props.testID}
      hitSlop={resolveIconButtonHitSlop(controlSizingForLayout(!!props.compact), size(), props.hitSlop)}
      onPress={props.onPress}
    >
      {props.children ?? (
        <Icon
          name={props.icon}
          size={props.glyphSize ?? iconButtonGlyphSize(size(), props.compact)}
          strokeWidth={props.strokeWidth}
          color={props.active || props.expanded === true ? (props.hoverColor ?? "foreground") : (props.color ?? (island ? "foreground-secondary" : "foreground-muted"))}
          hoverColor={props.hoverColor ?? "foreground"}
          testID={props.testID ? `${props.testID}-icon` : undefined}
        />
      )}
    </BaseButton>
  );
}