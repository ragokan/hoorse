import { cleanup, type JSX, signal, untracked, View, type ViewStyle } from "nsh";
import { HoverCard as BaseHoverCard, Popover as BasePopover } from "nsh/base";
import { MOTION, type PopupAnimation } from "../motion";
import { AnchoredPopup, type PopoverAnchor } from "./anchored-popup";
import { cx } from "./shared";
import { isCompact, isNative } from "../../app/platform/form-factor";
import { BottomSheet, BottomSheetScroll, SHEET_BACKDROP_OPACITY } from "../mobile/bottom-sheet";
import { MenuSheetHeader } from "./menu";
import { HideTooltipsWhile, popupOpenState } from "./tooltip";

/**
 * The `nsh/base` popup props that play `animation` (see `PopupAnimation`): its transition classes and timing,
 * and the starting / ending looks it runs from and to (none: it goes at once).
 */
export function popupAnimationProps(animation: PopupAnimation): {
  class: string;
  style: ViewStyle | undefined;
  starting: string | undefined;
  ending: string | undefined;
} {
  if (animation === "none") return { class: "", style: undefined, starting: undefined, ending: undefined };
  if (animation === "fade") {
    return {
      class: "transition-opacity",
      style: { transitionDuration: MOTION.hoverCardFade, transitionTimingFunction: "ease" },
      starting: "opacity-0",
      ending: "opacity-0",
    };
  }
  return {
    class: "transition duration-150 ease-linear",
    style: { transitionDuration: MOTION.menuOpen },
    starting: "opacity-0 scale-[0.97]",
    ending: undefined,
  };
}

/** Floating surface (hover cards, menus): `surface1`, 1 px `border` (the faint line), radius 8, shadow md. */
export const POPOVER_CLASS = "bg-surface1 border border-border rounded-(--radius-legacy-8) shadow-md overflow-hidden";
/** POPOVER_CLASS in two parts, for a card whose own view takes the border (HoverCard `watchesPresses={false}`). */
const POPOVER_FRAME_CLASS = "bg-surface1 rounded-(--radius-legacy-8) shadow-md overflow-hidden";
const POPOVER_BORDER_CLASS = "border border-border rounded-(--radius-legacy-8)";

export interface PopoverProps {
  /** What opens it, which it is placed against. With `anchor` it is drawn as it is and opens nothing (optional). */
  trigger?: JSX.Element;
  /**
   * Placed against this instead of the trigger: an existing view (its ref), a point or a box in the root view
   * (NSH's `Overlay` anchor). Open it with `open` and close it in `onOpenChange`; a press on the anchor view is not
   * a press outside. Read when it is made.
   */
  anchor?: PopoverAnchor;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  placement?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  offset?: number;
  /** Extra classes for the surface (padding, width). */
  class?: string;
  /** Escape closes it (default true). Either way `onCancel` hears it. */
  closeOnEscape?: boolean;
  /** The user tried to close it (Escape, a press outside), whether or not it closes. */
  onCancel?: () => void;
  /**
   * In the compact layout (`compactMode`): `"popover"` (default) stays a popover; `"sheet"` shows
   * the content in a bottom sheet instead (`MenuSheetSurface`: as tall as its content up to 80 %
   * of the window, the 0.52 backdrop, gorhom's handle, `sheetTitle` above, the safe area's inset plus 4 below). The
   * trigger keeps opening it. Read when it is made.
   */
  compactMode?: "popover" | "sheet";
  /** The sheet's title (`sheetTitle`, `MenuSheetHeader`); its row's test id is `<testID>-title`. */
  sheetTitle?: string;
  testID?: string;
  children?: JSX.Element;
}

/** A click-opened floating panel in the menu surface, with the menu's open motion. */
export function Popover(props: PopoverProps) {
  if (untracked(() => props.anchor) !== undefined) return <AnchoredPopover {...props} />;
  if (untracked(() => props.compactMode) === "sheet") {
    return (
      <If when={isCompact()} else={<TriggeredPopover {...props} />}>
        <SheetPopover {...props} />
      </If>
    );
  }
  return <TriggeredPopover {...props} />;
}

/** `Popover` at its trigger. */
function TriggeredPopover(props: PopoverProps) {
  const state = popupOpenState(() => props.open);
  const motion = popupAnimationProps("menu");
  return (
    <BasePopover
      trigger={<HideTooltipsWhile when={state.open()}>{props.trigger}</HideTooltipsWhile>}
      open={props.open}
      onOpenChange={(e) => {
        state.heard(e.open);
        props.onOpenChange?.(e.open);
      }}
      onClose={() => state.heard(false)}
      closeOnEscape={props.closeOnEscape}
      onCancel={props.onCancel}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={props.offset ?? 4}
      margin={8}
      popupClass={cx(POPOVER_CLASS, motion.class, props.class)}
      popupStyle={motion.style}
      popupStartingClass={motion.starting}
      popupEndingClass={motion.ending}
      testID={props.testID}
    >
      {props.children}
    </BasePopover>
  );
}

/**
 * `Popover` with `compactMode="sheet"` in the compact layout (`MenuSheetSurface`): the trigger
 * opens a content-sized `BottomSheet`; the content is a menu page (4 pt above and below) under `sheetTitle`, in a
 * scroller that clears the safe area's bottom inset by 4 (`MenuSheetScrollView`). The sheet lifts over the
 * keyboard (gorhom's `keyboardBehavior="interactive"`, what a content-sized sheet does).
 */
function SheetPopover(props: PopoverProps) {
  const ownOpen = signal(untracked(() => props.open) ?? false);
  const open = () => props.open ?? ownOpen();
  const setOpen = (next: boolean) => {
    ownOpen.set(next);
    props.onOpenChange?.(next);
  };
  return (
    <>
      {/* The trigger keeps its popover's press, keys and state for screen readers; its opening opens the sheet. */}
      <BasePopover
        trigger={<HideTooltipsWhile when={open()}>{props.trigger}</HideTooltipsWhile>}
        open={false}
        onOpenChange={(e) => {
          if (e.open) setOpen(true);
        }}
      >
        <View />
      </BasePopover>
      <BottomSheet
        open={open()}
        onClose={() => {
          props.onCancel?.();
          setOpen(false);
        }}
        backdropOpacity={SHEET_BACKDROP_OPACITY}
        accessibilityLabel={props.sheetTitle}
        testID={props.testID}
      >
        <BottomSheetScroll extraBottom={4} testID={props.testID ? `${props.testID}-content` : undefined}>
          <If when={props.sheetTitle}>
            {(title) => <MenuSheetHeader title={title()} testID={props.testID ? `${props.testID}-title` : undefined} />}
          </If>
          <View class="py-1">{props.children}</View>
        </BottomSheetScroll>
      </BottomSheet>
    </>
  );
}

/** `Popover` against `anchor`: the same surface and motion, the trigger (if any) drawn in place. */
function AnchoredPopover(props: PopoverProps) {
  return (
    <>
      {props.trigger}
      <AnchoredPopup
        anchor={props.anchor!}
        open={props.open ?? false}
        onOpenChange={(open) => props.onOpenChange?.(open)}
        placement={props.placement ?? "bottom"}
        align={props.align ?? "start"}
        offset={props.offset ?? 4}
        margin={8}
        closeOnEscape={props.closeOnEscape}
        onCancel={props.onCancel}
        popupClass={cx(POPOVER_CLASS, props.class)}
        testID={props.testID}
      >
        {props.children}
      </AnchoredPopup>
    </>
  );
}

export interface HoverCardProps {
  trigger: JSX.Element;
  placement?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  offset?: number;
  /**
   * Stays closed, and closes, while true: the turn stats' card while its
   * press popover is open.
   */
  disabled?: boolean;
  /** Open (controlled), with `onOpenChange`; without it the card keeps its own state. */
  open?: boolean;
  /** It asks to open (the pointer rests on the trigger) or close; not to open while `disabled`. */
  onOpenChange?: (open: boolean) => void;
  /**
   * Whether the card is an overlay that watches presses (default true: nsh's `HoverCard`). On a desktop window nsh
   * turns a secondary click outside such an overlay into a dismissal: the click only closes it, opens no menu, and
   * is spent (nsh-core input.rs `ContextMenuTarget::Dismiss`); the platform finds "outside" from the root view alone,
   * so the card's own trigger counts as outside. `false` draws the card as a `Popover` that stays open on a press
   * outside, which a secondary click leaves alone, and does the hover here: the pointer on the trigger or the card
   * holds it, Escape closes it. The trigger is wrapped in a view that hears the pointer, so give it one that is a
   * block of its own (a list row), and `class` goes on a view inside the card, which is what the pointer is on; it
   * takes the border too, so a width in `class` is the card's, border included, as with nsh's HoverCard.
   */
  watchesPresses?: boolean;
  class?: string;
  testID?: string;
  children?: JSX.Element;
}

/**
 * The open hover card's close: one card at a time. A card that opens
 * closes it at once, with no close grace and no fade, instead of leaving it beside the new one for those 180 ms,
 * which stacked a card per row the pointer crossed. One close is kept per overlay layer, so a card in a card
 * opens over it; no card here holds another.
 */
let openCardClose: (() => void) | null = null;

/**
 * A hover-opened card: the popover surface, 100 ms close grace, 80 ms fade in and out, one
 * open at a time. On iOS and Android it never shows (the card is web-only: its trigger is drawn alone).
 */
export function HoverCard(props: HoverCardProps) {
  if (isNative) return props.trigger;
  // Controlled always, so another card's opening can close it.
  const ownOpen = signal(false);
  // A card another trigger's card replaced goes at once: no ending look, no fade.
  const fadesOut = signal(true);
  const open = () => !props.disabled && (props.open ?? ownOpen());
  const closeNow = () => {
    fadesOut.set(false);
    // v0.10 runs an event handler's writes in one batch and applies the props from `fadesOut` and `ownOpen` in
    // separate effects: closing in the same batch read the old ending look and left the replaced card fading.
    // Clear the ending look in this batch and close in the next microtask, before the next frame.
    queueMicrotask(() => {
      if (fadesOut()) return;
      ownOpen.set(false);
      props.onOpenChange?.(false);
    });
  };
  const setOpen = (next: boolean) => {
    if (next) {
      if (openCardClose && openCardClose !== closeNow) openCardClose();
      openCardClose = closeNow;
      fadesOut.set(true);
    } else if (openCardClose === closeNow) {
      openCardClose = null;
    }
    ownOpen.set(next);
    props.onOpenChange?.(next);
  };
  cleanup(() => {
    if (openCardClose === closeNow) openCardClose = null;
  });
  const fade = popupAnimationProps("fade");
  if (props.watchesPresses === false) {
    // The pointer: on the trigger and on the card. Moving from one to the other keeps the card for the close grace.
    const over = { trigger: false, card: false };
    let pending: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (pending !== undefined) clearTimeout(pending);
      pending = undefined;
    };
    cleanup(stop);
    const openNow = () => {
      stop();
      if (!props.disabled && !open()) setOpen(true);
    };
    const closeAfterGrace = () => {
      stop();
      if (!open() || over.trigger || over.card) return;
      pending = setTimeout(() => {
        pending = undefined;
        if (!over.trigger && !over.card) setOpen(false);
      }, MOTION.hoverCardCloseGrace);
    };
    return (
      <BasePopover
        open={open()}
        // Escape (and back) close it; a press on the trigger or outside never toggles it.
        onOpenChange={(e) => {
          if (!e.open && e.reason === "cancel") setOpen(false);
        }}
        closeOnPressOutside={false}
        trigger={
          <View
            // The popover makes its trigger pressable, so focusable: the trigger inside has the row's Tab stop.
            focusable={false}
            onMouseEnter={() => {
              over.trigger = true;
              openNow();
            }}
            onMouseLeave={() => {
              over.trigger = false;
              closeAfterGrace();
            }}
          >
            {props.trigger}
          </View>
        }
        placement={props.placement ?? "bottom"}
        align={props.align ?? "start"}
        offset={props.offset ?? 4}
        margin={8}
        popupClass={cx(POPOVER_FRAME_CLASS, fade.class)}
        popupStyle={fade.style}
        popupStartingClass={fade.starting}
        popupEndingClass={fadesOut() ? fade.ending : undefined}
        testID={props.testID}
      >
        {/* The border and `class` are on this view, which the pointer is on: with `class` (a width) on the popup, as
            nsh's HoverCard has it, the card would be the pointer's only in its content box. A width here includes the
            border, so the card is as wide as `class` says, as it is on nsh's. */}
        <View
          class={cx(POPOVER_BORDER_CLASS, props.class)}
          onMouseEnter={() => {
            over.card = true;
            if (open()) stop();
          }}
          onMouseLeave={() => {
            over.card = false;
            closeAfterGrace();
          }}
        >
          {props.children}
        </View>
      </BasePopover>
    );
  }
  return (
    <BaseHoverCard
      open={open()}
      onOpenChange={(e) => {
        if (e.open && props.disabled) return;
        setOpen(e.open);
      }}
      trigger={props.trigger}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={props.offset ?? 4}
      margin={8}
      openDelay={0}
      closeDelay={MOTION.hoverCardCloseGrace}
      popupClass={cx(POPOVER_CLASS, fade.class, props.class)}
      popupStyle={fade.style}
      popupStartingClass={fade.starting}
      popupEndingClass={fadesOut() ? fade.ending : undefined}
      testID={props.testID}
    >
      {props.children}
    </BaseHoverCard>
  );
}