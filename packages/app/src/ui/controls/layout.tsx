import { type JSX, type ScrollRef, Scroll } from "nsh";
import { cursorClass } from "./cursor";
import { isNative } from "../../app/platform/form-factor";

/**
 * The thin overlay scrollbar (overlay-scrollbar.tsx, web-scrollbar.ts): an 8 pt track, a 4 pt round thumb in
 * `border-accent` (the mockup's `scrollbar-color`), `foreground-muted` while hovered or dragged, the open hand over it
 * and the closed one while it is dragged (overlay-scrollbar.tsx `cursor: isDragging ? "grabbing" : "grab"`).
 */
const THUMB_CURSOR = `${cursorClass("grab")} ${cursorClass("grabbing").replace("cursor-", "active:cursor-")}`.trim();

export const SCROLLBAR_THEME = {
  /** Shown while the content overflows, as the source's overlay bar (`geometry.isVisible`). */
  mode: "always" as const,
  vertical: {
    class: "absolute inset-y-0 right-0 w-2 items-center",
    thumbClass: `w-1 rounded-full bg-border-accent hover:bg-foreground-muted active:bg-foreground-muted ${THUMB_CURSOR}`,
  },
  horizontal: {
    class: "absolute inset-x-0 bottom-0 h-2 justify-center",
    thumbClass: `h-1 rounded-full bg-border-accent hover:bg-foreground-muted active:bg-foreground-muted ${THUMB_CURSOR}`,
  },
};

/**
 * How far a mouse wheel's line scrolls (`wheelLineHeight`, set with `smoothWheel`), matching Chromium's scrolling:
 * its Mac builds move `[event deltaY] * kScrollbarPixelsPerCocoaTick` (40 px) for a wheel
 * without precise deltas (components/input/web_input_event_builders_mac.mm, ui/events/cocoa/cocoa_event_utils.h).
 * NSH scales AppKit's `scrollingDeltaY`, which for such a wheel equals `deltaY` (both the system's accelerated
 * line count), so a notch or a fast spin goes as far as Chromium's. NSH's own line is AppKit's 10 pt. Trackpads
 * report points and are unaffected.
 */
export const CHROMIUM_WHEEL_LINE = 40;
export interface ScrollAreaProps {
  horizontal?: boolean;
  /** `false` hides the bar (the source's `showsVerticalScrollIndicator={false}`: the sidebar list); default shown. */
  scrollbar?: boolean;
  class?: string;
  contentClass?: string;
  testID?: string;
  ref?: (node: ScrollRef) => void;
  /** The reader starts dragging it (the source's `onScrollBeginDrag`). */
  onScrollDragStart?: () => void;
  children?: JSX.Element;
}

/** A scroll view with the app's thin overlay bar in place of the system indicator. */
export function ScrollArea(props: ScrollAreaProps) {
  return (
    <Scroll
      // A function, not `props.ref`: see TextField (a member-expression ref is assigned to when not a function).
      ref={(node) => props.ref?.(node)}
      horizontal={props.horizontal}
      class={props.class}
      contentClass={props.contentClass}
      testID={props.testID}
      onScrollDragStart={props.onScrollDragStart ? () => props.onScrollDragStart?.() : undefined}
      // The overlay bar is the source's web build's; iOS and Android show the system's indicator.
      scrollbar={props.scrollbar === false ? false : isNative ? true : SCROLLBAR_THEME}
    >
      {props.children}
    </Scroll>
  );
}
