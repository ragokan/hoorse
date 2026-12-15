import { context, type JSX, signal, View } from "nsh";
import { Tooltip } from "nsh/base";
import { MOTION } from "../motion";
import { UiText } from "../text";
import { Kbd } from "./kbd";

/**
 * The rests (ms): `instant` the Tooltip default (header toggles,
 * composer controls), `row` menu rows and the composer's attachments (250), `toolbar` the sidebar header
 * row, pane toolbars and the usage bar (300), `tab` the side panel's tabs (400).
 */
export const TOOLTIP_DELAY = { instant: 0, row: 250, toolbar: 300, tab: 400 } as const;

/**
 * Whether the tooltips under it stay hidden (read by `TooltipContent`). A trigger's tooltip closes
 * while the menu, popover or select it opens is open; without it the tooltip comes back over the open
 * popup when the pointer rests on the trigger, and the first Escape closes the tooltip instead of the popup.
 * `Menu`, `Popover` and `Select` set it on their trigger; `HideTooltipsWhile` sets it for any other.
 */
export const TooltipsHidden = context<() => boolean>(() => false);

/**
 * Hides every `TooltipContent` made inside it while `when` is true (or an outer one hides them): wrap the trigger
 * of a popup src/ui doesn't draw. The tooltips must be made inside it (JSX passed in as `children` is).
 */
export function HideTooltipsWhile(props: { when: boolean; children?: JSX.Element }) {
  const outer = TooltipsHidden();
  return <TooltipsHidden.Provider value={() => props.when || outer()}>{props.children}</TooltipsHidden.Provider>;
}

/**
 * A popup's open state for its trigger's tooltips: the controlled `open` when given, else what the popup last
 * reported (`onOpenChange`, and `onClose` once it is gone).
 */
export function popupOpenState(controlled: () => boolean | undefined) {
  const heard = signal(false);
  return {
    open: (): boolean => controlled() ?? heard(),
    heard: (open: boolean) => heard.set(open),
  };
}

export interface TooltipContentProps {
  /** The text (`fontSize.base`, `foreground`). */
  label?: string;
  /** Shortcut keys after the label (`Shortcut` keys: `["mod", "shift", "k"]`). */
  keys?: string[];
  /** A multi-step chord (`[["mod","k"],["mod","s"]]`). */
  chord?: string[][];
  /** Side of the trigger (default `top`). */
  placement?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** Gap to the trigger (default 6; header buttons use 8). */
  offset?: number;
  /** Rest before it shows, ms (default 0; many rows pass 250). */
  delay?: number;
  /** Never shows (also while a `TooltipsHidden` around it says so: its trigger's popup is open). */
  disabled?: boolean;
  /** Max width (default 280). */
  maxWidth?: number;
  /**
   * The label's size (default `base`, `fontSize.base`: HeaderToggleButton's, MenuItem's and the tab's tooltips).
   * A toolbar button's is `sm` (pane-content-toolbar.tsx `ToolbarButton` `tooltipText`).
   */
  labelSize?: "sm" | "base";
  /**
   * Shown, controlled by the caller, with `onOpenChange`. Phones and tablets show a tooltip only so (opened on a
   * press of its trigger: set it in the trigger's `onPress`).
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Custom content in place of `label` / `keys`. */
  children?: JSX.Element;
}

/**
 * The tooltip bubble: `popover` fill, 1 px `border`, radius 12,
 * padding 4×8, shadow md, max width 280, an 80 ms fade; the label `base` (`labelSize`: a toolbar button's `sm`). Pass it to any element's `tooltip` prop:
 * `<View tooltip={<TooltipContent label="Copy" keys={["mod", "c"]} />} />`.
 */
export function TooltipContent(props: TooltipContentProps) {
  const hidden = TooltipsHidden();
  return (
    <Tooltip
      placement={props.placement ?? "top"}
      align={props.align ?? "center"}
      offset={props.offset ?? 6}
      delay={props.delay ?? 0}
      disabled={props.disabled || hidden()}
      open={props.open}
      onOpenChange={props.onOpenChange ? (e) => props.onOpenChange?.(e.open) : undefined}
      class="rounded-xl border border-border bg-surface2 px-2 py-1 shadow-md transition-opacity"
      style={{ maxWidth: props.maxWidth ?? 280, transitionDuration: MOTION.tooltipFade }}
      startingClass="opacity-0"
      endingClass="opacity-0"
    >
      {props.children ?? (
        <View class="flex-row items-center gap-2">
          <UiText size={props.labelSize ?? "base"} color="foreground">
            {props.label}
          </UiText>
          <Kbd keys={props.keys} chord={props.chord} />
        </View>
      )}
    </Tooltip>
  );
}