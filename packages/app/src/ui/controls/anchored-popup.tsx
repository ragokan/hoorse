// A popup placed against an anchor that is not its trigger: an existing view (a ref), a point or a box in the
// root view (NSH's `Overlay` anchor). `Popover` and `ComboboxPopover` use it when given `anchor`. It follows
// these floating rules: `placement` / `align` with `offset`, slid along its side to stay `margin` inside the safe
// area (`shift`); with `flip` (default) it goes to the other side when only that one has room
// (`flip({ crossAxis: false })`); without it, it stays on its side and its size is capped to the room there (`size`).
import {
  type Bounds,
  createMotion,
  effect,
  type JSX,
  type MotionSpec,
  Overlay,
  type Point,
  safeAreaInsets,
  signal,
  type StyleProp,
  untracked,
  type ViewRef,
  type ViewStyle,
  View,
  windowSize,
} from "nsh";
import { isNative } from "../../app/platform/form-factor";
import { MOTION, type PopupAnimation } from "../motion";

/** What an anchored popup is placed against: a view (its ref), a point or a box in the root view. */
export type PopoverAnchor = ViewRef | Point | Bounds;

export type PopupPlacement = "top" | "bottom" | "left" | "right";

/** An anchor's box in the root view. */
export interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function isBounds(anchor: PopoverAnchor): anchor is Bounds {
  return typeof anchor === "object" && anchor !== null && "origin" in anchor && "size" in anchor;
}

function isViewRef(anchor: PopoverAnchor): anchor is ViewRef {
  return typeof (anchor as ViewRef).measure === "function";
}

/** A point or a box as a rect; `undefined` for a view (measure it). */
export function staticAnchorRect(anchor: PopoverAnchor): AnchorRect | undefined {
  if (isViewRef(anchor)) return undefined;
  if (isBounds(anchor)) return { x: anchor.origin.x, y: anchor.origin.y, width: anchor.size.width, height: anchor.size.height };
  return { x: anchor.x, y: anchor.y, width: 0, height: 0 };
}

/**
 * The room a popup has on `placement`'s side of `anchor` without flipping (floating-ui's `size` `available*`):
 * from the anchor's edge, less `offset`, to `margin` inside the safe area of a `window`-sized root view. A height
 * above or below, a width beside. Never negative.
 */
export function roomOnSide(
  anchor: AnchorRect,
  placement: PopupPlacement,
  offset: number,
  margin: number,
  window: { width: number; height: number },
  insets: { top: number; right: number; bottom: number; left: number },
): number {
  const room = {
    top: anchor.y - offset - margin - insets.top,
    bottom: window.height - insets.bottom - margin - (anchor.y + anchor.height) - offset,
    left: anchor.x - offset - margin - insets.left,
    right: window.width - insets.right - margin - (anchor.x + anchor.width) - offset,
  }[placement];
  return Math.max(0, Math.floor(room));
}

export interface AnchoredPopupProps {
  anchor: PopoverAnchor;
  open: boolean;
  /** It asks to close: a press outside (not on the anchor view), or Escape unless `closeOnEscape` is false. */
  onOpenChange?: (open: boolean) => void;
  placement: PopupPlacement;
  align: "start" | "center" | "end";
  offset: number;
  margin: number;
  /** The other side when only that one has room (default true); false caps its size to the room on its side. */
  flip?: boolean;
  /** Escape closes it (default true); either way `onCancel` hears it. */
  closeOnEscape?: boolean;
  /** A press outside closes it (default true); either way `onCancel` hears it. */
  closeOnPressOutside?: boolean;
  onCancel?: () => void;
  /** It is gone, after its exit. */
  onClose?: () => void;
  /** How it comes and goes (default `"menu"`); see `PopupAnimation`. */
  animation?: PopupAnimation;
  /** The popup's look (the popover's or the combobox surface's classes). */
  popupClass: string;
  popupStyle?: StyleProp<ViewStyle>;
  /** The most it may be tall (or wide, beside) with `flip={false}`, before the room caps it. */
  maxSize?: number;
  testID?: string;
  /** Made again on each opening. */
  children?: JSX.Element;
}

/**
 * The anchored popup: shown while `open`, entering and leaving as `animation` says (default the menu's: opacity
 * 0 → 1 and scale 0.97 → 1 over 150 ms, linear, gone at once on close), in front of everything in its root view.
 */
export function AnchoredPopup(props: AnchoredPopupProps) {
  // Mounted while open and while its exit plays.
  const shown = signal(false);
  const closing = signal(false);
  effect(() => {
    const open = props.open;
    untracked(() => {
      if (open) {
        closing.set(false);
        shown.set(true);
      } else if (shown()) closing.set(true);
    });
  });
  return (
    <If when={shown()}>
      <AnchoredSurface
        {...props}
        closing={closing()}
        gone={() => {
          if (!closing()) return;
          closing.set(false);
          shown.set(false);
          props.onClose?.();
        }}
      />
    </If>
  );
}

/** The enter and exit keyframes of each `PopupAnimation` (`none`: no motion). */
const MOTIONS: Record<Exclude<PopupAnimation, "none">, { enter: MotionSpec; exit?: MotionSpec }> = {
  // Menus enter on desktop and leave at once.
  menu: {
    enter: { keyframes: { opacity: [0, 1], scale: [MOTION.menuOpenScale, 1] }, duration: MOTION.menuOpen, easing: "linear" },
  },
  fade: {
    enter: { keyframes: { opacity: [0, 1] }, duration: MOTION.hoverCardFade, easing: "ease" },
    exit: { keyframes: { opacity: [1, 0] }, duration: MOTION.hoverCardFade, easing: "ease" },
  },
};

function AnchoredSurface(props: AnchoredPopupProps & { closing: boolean; gone: () => void }) {
  const kind = untracked(() => props.animation ?? "menu");
  const spec = kind === "none" ? undefined : MOTIONS[kind];
  const motion = spec ? createMotion({ enter: spec.enter }) : undefined;
  effect(() => {
    if (!props.closing) return;
    if (!motion || !spec?.exit) return props.gone();
    void motion.play(spec.exit).then(() => props.gone());
  });

  // With `flip={false}`, its size is capped to the room on its side before NSH places it, so it fits there and stays.
  const keepSide = () => props.flip === false;
  const rect = signal<AnchorRect | null | undefined>(untracked(() => staticAnchorRect(props.anchor)));
  const insets = safeAreaInsets();
  const measure = () => {
    const anchor = props.anchor;
    if (!keepSide() || !isViewRef(anchor)) return;
    void anchor.measure().then((m) => {
      rect.set(m ? { x: m.pagePosition.x, y: m.pagePosition.y, width: m.bounds.size.width, height: m.bounds.size.height } : null);
    });
  };
  measure();
  // Left to flip, it is capped to the room on the side NSH put it on (`onPosition`'s `available`), so a
  // popup that fits on neither side shrinks there instead of sliding over its anchor.
  const placedRoom = signal<number | undefined>(undefined);
  const placed = signal(false);
  const vertical = () => props.placement === "top" || props.placement === "bottom";
  const room = () => {
    if (!keepSide()) return placedRoom();
    const anchor = rect();
    return anchor ? roomOnSide(anchor, props.placement, props.offset, props.margin, windowSize(), insets()) : undefined;
  };
  const capStyle = (): ViewStyle | undefined => {
    const available = room();
    if (available === undefined) return undefined;
    const size = props.maxSize === undefined ? available : Math.min(available, props.maxSize);
    return vertical() ? { maxHeight: size } : { maxWidth: size };
  };
  // A view anchor is measured first, so it never shows on the other side for a frame.
  const ready = () => !keepSide() || rect() !== undefined;

  const pressOutside = () => {
    props.onCancel?.();
    if (props.closeOnPressOutside !== false) props.onOpenChange?.(false);
  };
  // On a touch screen the press outside is the popup's alone, as nsh/base Popover's is. A popup at a point (the code
  // view's copy menu) leaves it to what is below: a selection handle there takes a drag at once.
  const takesPressOutside = untracked(() => {
    const anchor = props.anchor;
    return isNative && (isViewRef(anchor) || isBounds(anchor));
  });

  return (
    <If when={ready()}>
      {/* Before the popup: overlays stack in the order they are made. */}
      {takesPressOutside ? (
        <Overlay
          class="inset-0"
          focusable={false}
          accessibilityElementsHidden
          style={{ pointerEvents: !props.closing && props.closeOnPressOutside !== false ? "auto" : "none" }}
          onPress={pressOutside}
          testID={props.testID ? `${props.testID}-backdrop` : undefined}
        />
      ) : null}
      <Overlay
        anchor={props.anchor}
        closing={props.closing}
        placement={props.placement}
        align={props.align}
        offset={props.offset}
        margin={props.margin}
        onPosition={(e) => {
          measure();
          if (!keepSide()) placedRoom.set(Math.floor(vertical() ? e.available.height : e.available.width));
          placed.set(true);
        }}
        // Unseen until placed (and capped).
        style={{ opacity: placed() ? 1 : 0 }}
        onPressOutside={() => {
          // The backdrop took it.
          if (takesPressOutside && props.closeOnPressOutside !== false) return;
          pressOutside();
        }}
        onCancel={() => {
          props.onCancel?.();
          if (props.closeOnEscape !== false) props.onOpenChange?.(false);
        }}
      >
        <View class={props.popupClass} style={[props.popupStyle, capStyle(), props.closing ? { pointerEvents: "none" } : undefined, motion?.style]}
          testID={props.testID}>
          {props.children}
        </View>
      </Overlay>
    </If>
  );
}