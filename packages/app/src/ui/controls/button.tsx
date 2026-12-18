import type { Edges, JSX, StyleProp, ViewStyle } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Icon, type IconName } from "../icons/Icon";
import { isNative } from "../../app/platform/form-factor";
import { type ColorToken, type TextSize, type TextWeight, UiText } from "../text";
import { controlSizing, type ControlSizing } from "../mobile/sizing";
import { verticalHitSlop } from "./hit-slop";
import { CONTROL_HEIGHTS, cx, FOCUS_RING } from "./shared";
import { Spinner } from "./spinner";

/**
 * The source Button's five variants, plus two ports of plain Pressables that set their own geometry
 * (`size` does not apply to them): `tile-primary` the welcome screen's action buttons and `bare`
 * BackHeader's back button.
 */
export type ButtonVariant = "default" | "secondary" | "outline" | "ghost" | "destructive" | "tile-primary" | "bare";
export type ButtonSize = "xs" | "sm" | "md";

/** Button heights (`buttonControlHeight`): 30 / 32 / 44. */
export const BUTTON_HEIGHT: Record<ButtonSize, number> = {
  xs: CONTROL_HEIGHTS.tight,
  sm: CONTROL_HEIGHTS.compact,
  md: CONTROL_HEIGHTS.field,
};

/** Glyph size per button size (`buttonIconSize`): 14 / 14 / 16 (the mockup's `.btn .i` 14). */
export const BUTTON_ICON_SIZE: Record<ButtonSize, number> = { xs: 14, sm: 14, md: 16 };

/**
 * A Button's press slop: a touch sm or xs lifts its vertical sides to the 44 pt floor (6 a side on the 32 pt sm, 7 on
 * the 30 pt xs). md is 44 already, and the pointer's 30 / 32 frames clear its 28 pt floor, so no slop there.
 */
export function buttonHitSlop(size: ButtonSize, sizing: ControlSizing = controlSizing()): Partial<Edges> | undefined {
  if (size === "md" || sizing !== "touch") return undefined;
  return verticalHitSlop(BUTTON_HEIGHT[size], sizing);
}

// Ink & Signal (the mockup's `.btn`): radius 9 on the pointer sizes, 8 on the 44 pt ones; the glyph 6 from the label.
// The sides are 12 on the pointer sizes, the primary's 14 (`.btn.pri`).
const SIZE_CLASS: Record<ButtonSize, string> = {
  xs: "min-h-[30px] rounded-(--radius-legacy-9)",
  sm: "min-h-8 rounded-(--radius-legacy-9)",
  md: "min-h-11 px-4 rounded-(--radius-control)",
};

function sizeClass(size: ButtonSize, variant: ButtonVariant): string {
  if (size === "md") return SIZE_CLASS[size];
  return cx(SIZE_CLASS[size], variant === "default" ? "px-3.5" : "px-3");
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  default: "bg-accent border-accent",
  secondary: "bg-surface3 border-surface3",
  // The quiet outline (Deny, Allow always, Dismiss): no fill, the stronger hairline, `surface2` under the pointer.
  outline: "bg-transparent border-border-accent hover:bg-surface2",
  ghost: "bg-transparent border-transparent",
  destructive: "bg-destructive border-destructive",
  "tile-primary": "bg-accent border-accent",
  bare: "bg-transparent border-0",
};

/**
 * Geometry of the variants that set their own (action button: row, gap 12, padding-y 16, radius lg,
 * 1 px border; back button: padding 8, radius lg). Plain Pressables: no press feedback.
 */
const OWN_GEOMETRY: Partial<Record<ButtonVariant, string>> = {
  "tile-primary": "gap-3 py-4 rounded-(--radius-control)",
  bare: "p-2 rounded-(--radius-control)",
};

/** Glyph size of the variants with their own geometry: the welcome actions' 18, the back arrow's `iconSize.lg`. */
const OWN_ICON_SIZE: Partial<Record<ButtonVariant, number>> = { "tile-primary": 18, bare: 20 };

const LABEL_COLOR: Record<ButtonVariant, ColorToken> = {
  default: "accent-foreground",
  secondary: "foreground",
  outline: "foreground",
  ghost: "foreground-secondary",
  destructive: "destructive-foreground",
  "tile-primary": "accent-foreground",
  bare: "foreground-muted",
};

/** Ink & Signal's label weights: the one primary bold (the mockup's 650, drawn 550), the other text buttons medium (the mockup's 550, drawn 450). */
const LABEL_WEIGHT: Partial<Record<ButtonVariant, TextWeight>> = {
  default: "bold",
  secondary: "medium",
  outline: "medium",
  ghost: "medium",
  destructive: "medium",
  "tile-primary": "medium",
};

/** The 44 pt (`md`) buttons, a dialog's and a sheet's actions: each label 50 lighter (the user, Beta 39: "too bold"). */
const MD_LABEL_WEIGHT: Partial<Record<ButtonVariant, TextWeight>> = {
  default: "semibold",
  secondary: "book",
  outline: "book",
  ghost: "book",
  destructive: "book",
};

/**
 * The label's size: the Mac's buttons are `compact` (13), a touch screen's `base` (the phone's 15), its tight ones
 * `compact`; the variants with their own geometry keep `base`.
 */
function defaultLabelSize(size: ButtonSize, ownGeometry: boolean): TextSize {
  if (ownGeometry) return "base";
  if (!isNative) return "compact";
  return size === "xs" ? "compact" : "base";
}

export interface ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A glyph before the label, in the label's color at the size's icon size. */
  leftIcon?: IconName;
  /** Anything after the label (a `Kbd`, a chevron). */
  trailing?: JSX.Element;
  /** The label's weight in place of the variant's (`LABEL_WEIGHT`): the question and permission cards' primary at medium (500). */
  labelWeight?: TextWeight;
  /** The label's size in place of the size's own (`defaultLabelSize`): the question and permission cards' `compact`. */
  labelSize?: TextSize;
  /** Shows a spinner in place of `leftIcon` and refuses presses. */
  loading?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  /** What pressing it does, for screen readers (the queue button's "Puts this follow-up ahead of …"). */
  accessibilityHint?: string;
  class?: string;
  style?: StyleProp<ViewStyle>;
  /**
   * Press area outside the frame: a small button on touch (the host page's 32 pt actions reach 44), the Show more preview
   * toggle's vertical floor.
   */
  hitSlop?: number | Partial<Edges>;
  testID?: string;
  onPress?: () => void;
  /** The label (text). */
  children?: JSX.Element;
}

/**
 * `Button`: five variants, three sizes, pressed opacity 0.85,
 * disabled 0.5; the ghost label brightens to `foreground` on hover, the outline fills `surface2`.
 */
export function Button(props: ButtonProps) {
  const variant = () => props.variant ?? "secondary";
  const size = () => props.size ?? "md";
  const busy = () => props.loading === true;
  const iconColor = () => LABEL_COLOR[variant()];
  const ownGeometry = () => OWN_GEOMETRY[variant()];
  const iconSize = () => OWN_ICON_SIZE[variant()] ?? BUTTON_ICON_SIZE[size()];
  return (
    <BaseButton
      class={cx(
        "group flex-row items-center justify-center border disabled:opacity-50",
        ownGeometry() ?? cx("gap-1.5 active:opacity-85", sizeClass(size(), variant())),
        VARIANT_CLASS[variant()],
        FOCUS_RING,
        props.class,
      )}
      style={props.style}
      disabled={props.disabled || busy()}
      busy={busy()}
      accessibilityLabel={props.accessibilityLabel ?? (typeof props.children === "string" ? props.children : undefined)}
      accessibilityHint={props.accessibilityHint}
      hitSlop={props.hitSlop ?? buttonHitSlop(ownGeometry() === undefined ? size() : "md")}
      testID={props.testID}
      onPress={props.onPress}
    >
      <If when={busy()}>
        <Spinner size={20} color={iconColor()} />
      </If>
      <If when={!busy() && props.leftIcon}>
        <Icon
          name={props.leftIcon!}
          size={iconSize()}
          color={iconColor()}
          hoverColor={variant() === "ghost" ? "foreground" : undefined}
        />
      </If>
      <If when={props.children != null}>
        <UiText
          control
          size={props.labelSize ?? defaultLabelSize(size(), ownGeometry() !== undefined)}
          weight={props.labelWeight ?? (size() === "md" && !ownGeometry() ? MD_LABEL_WEIGHT : LABEL_WEIGHT)[variant()]}
          color={LABEL_COLOR[variant()]}
          class={variant() === "ghost" ? "group-hover:text-foreground" : undefined}
        >
          {props.children}
        </UiText>
      </If>
      {props.trailing}
    </BaseButton>
  );
}
