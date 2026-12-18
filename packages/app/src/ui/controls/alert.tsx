import { computed, type JSX, View } from "nsh";
import { Icon, type IconName } from "../icons/Icon";
import { type ColorToken, UiText } from "../text";
import { cx } from "./shared";

export type AlertVariant = "default" | "info" | "success" | "warning" | "error";

const VARIANT_ICON: Record<Exclude<AlertVariant, "default">, IconName> = {
  info: "info",
  success: "circle-check",
  warning: "triangle-alert",
  error: "circle-x",
};

/** `resolveAccentColor`: blue 300, status success, amber 500, destructive. */
const ACCENT: Record<Exclude<AlertVariant, "default">, ColorToken> = {
  info: "palette-blue-300",
  success: "status-success",
  warning: "palette-amber-500",
  error: "destructive-text",
};

/** Border: the accent at 22 % (the mockup's `.errbox` ring); `border` for default and success. Toasts share it. */
export const VARIANT_BORDER: Record<AlertVariant, string> = {
  default: "border-border",
  info: "border-palette-blue-300/22",
  success: "border-border",
  warning: "border-palette-amber-500/22",
  error: "border-destructive/22",
};

/** The sizes an alert takes: `sm` (the compact one) and the default `md`. */
type AlertSize = "sm" | "md";

/** `createAlertGeometry`: padding, radius, gaps, text size; icon = the button icon size. */
const GEOMETRY: Record<AlertSize, { container: string; lead: string; icon: number; indent: number; text: "sm" | "base" }> = {
  sm: { container: "py-3 px-4 rounded-(--radius-container) gap-0.5", lead: "gap-3", icon: 14, indent: 14 + 12, text: "base" },
  md: { container: "py-4 px-6 rounded-(--radius-container) gap-0.5", lead: "gap-3", icon: 16, indent: 16 + 12, text: "base" },
};

export interface AlertProps {
  title?: string;
  /** A string (muted text) or any content. */
  description?: string | JSX.Element;
  variant?: AlertVariant;
  size?: AlertSize;
  testID?: string;
  /** Actions (buttons) under the text, 8 apart. */
  children?: JSX.Element;
}

/**
 * `Alert`, also the callout: a transparent box with a 1 px border; the icon
 * and the first text share a centered lead row, the rest is indented to the lead text.
 */
export function Alert(props: AlertProps) {
  const variant = () => props.variant ?? "default";
  const g = () => GEOMETRY[props.size ?? "md"];
  const accent = () => (variant() === "default" ? undefined : ACCENT[variant() as Exclude<AlertVariant, "default">]);
  const icon = () => (variant() === "default" ? undefined : VARIANT_ICON[variant() as Exclude<AlertVariant, "default">]);
  // Read once: each read of a JSX prop builds it again.
  const children = computed(() => props.children);
  const description = () =>
    typeof props.description === "string" ? (
      props.description === "" ? null : (
        <UiText size={g().text} color="foreground-muted">
          {props.description}
        </UiText>
      )
    ) : props.description != null ? (
      <View class="min-w-0 shrink gap-2">{props.description}</View>
    ) : null;
  return (
    <View class={cx("border bg-transparent", VARIANT_BORDER[variant()], g().container)} role="alert" testID={props.testID}>
      <View class={cx("flex-row items-center", g().lead)}>
        <If when={icon()}>
          {(name) => (
            <View class="items-center" style={{ width: g().icon }}>
              <Icon name={name()} size={g().icon} color={accent() ?? "foreground"} />
            </View>
          )}
        </If>
        <View class="min-w-0 flex-1">
          <If when={props.title} else={description()}>
            <UiText size={g().text} weight="medium" color={accent() ?? "foreground"}>
              {props.title}
            </UiText>
          </If>
        </View>
      </View>
      <If when={(props.title && description()) || children()}>
        <View style={{ marginLeft: icon() ? g().indent : 0 }}>
          <If when={props.title}>{description()}</If>
          <If when={children()}>
            <View class="mt-2 flex-row gap-2">{children()}</View>
          </If>
        </View>
      </If>
    </View>
  );
}