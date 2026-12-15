import { split } from "nsh";
import { Button as BaseButton, type ButtonProps as BaseButtonProps } from "nsh/base";
import { cx, FOCUS_RING } from "./shared";

/**
 * The fill a pressable takes while hovered, pressed (`active:`) or `selected`.
 */
export type PressableHighlight = "none" | "sidebar" | "surface1" | "surface2" | "surface3" | "interaction";

export const PRESSABLE_HIGHLIGHT: Record<PressableHighlight, string> = {
  none: "",
  sidebar: "hover:bg-surface-sidebar-hover active:bg-surface-sidebar-hover selected:bg-surface-sidebar-hover",
  surface1: "hover:bg-surface1 active:bg-surface1 selected:bg-surface1",
  surface2: "hover:bg-surface2 active:bg-surface2 selected:bg-surface2",
  surface3: "hover:bg-surface3 active:bg-surface3 selected:bg-surface3",
  interaction: "hover:bg-interaction-highlight active:bg-interaction-highlight selected:bg-interaction-highlight",
};

/**
 * Where the keyboard ring goes: `outside` the app's global ring (`focus-ring`, 2 pt, offset 2), `inside`
 * the icon button's (`accent-bright`, drawn inside the frame: rows in a clipped list), or `none` (the
 * caller draws its own).
 */
export type PressableFocusRing = "outside" | "inside" | "none";

export const PRESSABLE_FOCUS_RING: Record<PressableFocusRing, string> = {
  outside: FOCUS_RING,
  inside: "focus-visible:outline-2 focus-visible:outline-accent-bright focus-visible:-outline-offset-2",
  none: "",
};

export interface PressableProps extends Omit<BaseButtonProps, "class"> {
  /** The caller's look and layout; `hover:`, `active:`, `selected:`, `aria-expanded:`, `disabled:` and `focus-visible:` classes follow the states. */
  class?: string;
  /** A state fill preset (default `none`). */
  highlight?: PressableHighlight;
  /** The keyboard ring (default `outside`). */
  focusRing?: PressableFocusRing;
}

/**
 * A pressable surface with the caller's content (tree rows,
 * sort triggers, filter results, tool rows, permission and question options). `nsh/base`'s Button gives
 * the role, focus, keys and the `hover:` / `active:` / `selected:` / `aria-expanded:` states; this adds the
 * app's focus ring and an optional state fill, and no look of its own. Every `nsh/base` Button prop passes
 * through (`selected`, `expanded`, `busy`, `role`, `tooltip`, `onPressDown`, `onContextMenu`, `hitSlop`, ...).
 * Add `group` to `class` for `group-hover:` content (the tree's name brightening on hover).
 */
export function Pressable(props: PressableProps) {
  const [own, rest] = split(props, ["class", "highlight", "focusRing"]);
  return (
    <BaseButton
      {...rest}
      class={cx(PRESSABLE_FOCUS_RING[own.focusRing ?? "outside"], PRESSABLE_HIGHLIGHT[own.highlight ?? "none"], own.class)}
    />
  );
}