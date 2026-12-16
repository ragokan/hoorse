// The pill rail over the transcript's bottom edge, its pills and their panels (the mockup's `.chips`). Pointer
// sizing (wide): the bar floats over the transcript with no background, between the composer box's edges (its side
// padding: 8 on a phone, 16 wide), 8 above the composer;
// the track is the content column, a row 6 apart; a pill is 29.4 tall in both sizings (5% over the earlier 28),
// px 10.5, radius 8, a 1 px
// border on surface1 (surface2 hovered, pressed or open), its label sm secondary (foreground
// open); segments 16 apart, a mark 6 from its text; the panel opens above, start-aligned, 12 off,
// 280 to 620 wide, at most 440 tall, scrolling; a row is min 32, inset 4, px 8, py 4, radius md,
// surface2 hovered or pressed.
import { cleanup, context, type JSX, Scroll, signal, View, windowSize } from "nsh";
import { blockMobilePanelOpen, chatColumnSidePadding, isCompact, isNative } from "../../../app";
import type { ActivityState } from "../../../core";
import {
  controlSizing,
  type ControlSizing,
  cx,
  floorSlop,
  Icon,
  type IconName,
  Popover,
  sizedValue,
  type SizingValue,
  sizingClass,
  STATUS_GEOMETRY,
  StatusDot,
  StatusRing,
  TOUCH_TARGET,
  UiText,
} from "../../../ui";
import { ComposerMenuSheet } from "../ui/composer-sheet";

/** Gap between the pill row and the composer: 8 (`.chips` margin-bottom), on every width. */
const COMPOSER_PILL_CLEARANCE = 8;
/** How far the pill rail's fade runs past the pills' top, dissolving the transcript text behind it. */
export const COMPOSER_PILL_FADE_OVERHANG = 24;
/** A pill's height: 29.4 pt in both sizings (`PILL_CLASS`), 5% over 28. */
const PILL_HEIGHT: SizingValue = { touch: 29.4, pointer: 29.4 };
const pillHeight = () => sizedValue(PILL_HEIGHT);
/** Above and below a pill, up to its press target: 28 pt with a pointer (the pill is taller, so none), 44 pt on touch. */
export const PILL_HIT_SLOP = (sizing: ControlSizing = controlSizing()) => floorSlop(PILL_HEIGHT[sizing], sizing);

/** The rail's own height over the composer, its pills and their gap: pending cards end 10 above it (the stream's dock gap). */
export const composerTrackRailHeight = () => pillHeight() + COMPOSER_PILL_CLEARANCE;
/** resolveComposerTrackTailClearance: the transcript's bottom inset while the bar shows. */
export const composerTrackTailClearance = () => (isCompact() ? 24 : 20) + composerTrackRailHeight();
/** resolveComposerTrackControlClearance: where the transcript's bottom controls sit, the pills' gap over the rail. */
export const composerTrackControlClearance = () => COMPOSER_PILL_CLEARANCE + composerTrackRailHeight();

/** A chip's label: `sm` pointer-sized, its phone chips' `note` touch-sized — both 13 pt, so the label stays put
 * while the pill around it grew 5%. */
export const chipLabelSize = (): "sm" | "note" => (controlSizing() === "touch" ? "note" : "sm");

/** A pill's leading glyph: 14.7 pt pointer-sized beside the sm label, 12.6 pt touch-sized beside note (5% over 14/12). */
export const pillGlyphSize = (): number => (controlSizing() === "touch" ? 12.6 : 14.7);

/**
 * composerPillStyles.body (Ink & Signal's chip, the mockup's `.chip`): its 10.5 side padding less the 1 pt
 * hairline; `bodyActive` is surface2.
 */
export const PILL_CLASS = `flex-row items-center border border-border-over-page bg-surface1 ${sizingClass("px", { touch: 10.5, pointer: 10.5 })} ${sizingClass("min-h", PILL_HEIGHT)} rounded-lg`;
export const PILL_HOVER_CLASS = "hover:bg-surface2 active:bg-surface2";

const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 620;
const PANEL_MAX_HEIGHT = 440;
const PANEL_OFFSET = 12;

/** The pill rail: absolutely over the transcript's bottom edge, passing presses through around the pills.
 * The row runs between the composer box's edges (`chatColumnSidePadding` on both sides), so the first and the last
 * pill line up with them. `trailing` is pinned at the right end of the row, outside the compact scroll. */
export function ComposerTrackBar(props: { children: JSX.Element; trailing?: JSX.Element }) {
  return (
    <View
      class="absolute bottom-full left-0 right-0 z-10 items-center"
      style={{ paddingBottom: COMPOSER_PILL_CLEARANCE, paddingHorizontal: chatColumnSidePadding(isCompact()), pointerEvents: "box-none" }}
      testID="composer-track-bar"
    >
      {/* The fade behind the pills (`EdgeFade` at the transcript's bottom edge): transparent over the pills'
          top, solid page colour at the composer's edge, so text scrolling under the pills dissolves instead of
          running through them. It takes no presses or scrolls. */}
      <View
        class="pointer-events-none absolute bottom-0 left-0 right-0 bg-linear-to-b from-transparent to-surface0"
        style={{ height: composerTrackRailHeight() + COMPOSER_PILL_FADE_OVERHANG, pointerEvents: "none" }}
        accessibilityElementsHidden
        testID="composer-track-fade"
      />
      <If when={isCompact()} else={
        <View class="w-full max-w-(--dock-max-width) flex-row items-center gap-1.5" style={{ pointerEvents: "box-none" }}>
          {props.children}
          {props.trailing}
        </View>
      }>
        <View class="w-full flex-row items-center gap-1.5" style={{ pointerEvents: "box-none" }}>
          <View class="min-w-0 flex-1">
            <CompactTrackScroll>{props.children}</CompactTrackScroll>
          </View>
          {props.trailing}
        </View>
      </If>
    </View>
  );
}

function CompactTrackScroll(props: { children: JSX.Element }) {
  let unblock: (() => void) | undefined;
  const release = () => {
    unblock?.();
    unblock = undefined;
  };
  cleanup(release);
  return (
    <Scroll
      horizontal
      scrollbar={false}
      class="w-full"
      style={{ flexGrow: 0 }}
      contentClass="grow flex-row items-center gap-1.5 pr-px"
      keyboardShouldPersistTaps="handled"
      onTouchStart={() => { unblock ??= blockMobilePanelOpen(); }}
      onTouchEnd={release}
      onTouchCancel={release}
      testID="composer-track-scroll"
    >
      {props.children}
    </Scroll>
  );
}

export interface ComposerTrackPillSegment {
  /** Leading mark: a dot, or the running ring. `null` draws the text on its own, or after `icon`. */
  bucket: TrackBucket | null;
  /** A glyph before the text (the Tasks chip's `tasks`): `pillGlyphSize()`, `foreground-muted`, the mockup's `.chip .i`. */
  icon?: IconName;
  text: string;
}



/** ActivityState with "done" (the inactive dot). */
export type TrackBucket = ActivityState | "done";

/** What a row reaches to close the panel it sits in (the menu context's selectItem). */
export const TrackPanel = context<{ close: () => void } | null>(null);

export function ComposerTrackPill(props: {
  segments: readonly ComposerTrackPillSegment[];
  testID: string;
  panelTitle: string;
  accessibilityLabel?: string;
  onOpenChange?: (open: boolean) => void;
  children: JSX.Element;
}) {
  const open = signal(false);
  const setOpen = (next: boolean) => {
    open.set(next);
    props.onOpenChange?.(next);
  };
  const panelWidth = () => Math.min(PANEL_MAX_WIDTH, Math.max(0, windowSize().width - 16 * 2));
  const trigger = () => (
    <View
      role="button"
      class={cx(PILL_CLASS, PILL_HOVER_CLASS, "min-w-0 gap-4 md:shrink", open() && "bg-surface2")}
      accessibilityLabel={props.accessibilityLabel ?? props.segments.map((segment) => segment.text).join(" ")}
      accessibilityState={{ expanded: open() }}
      hitSlop={{ top: PILL_HIT_SLOP(), bottom: PILL_HIT_SLOP() }}
      testID={props.testID}
      onPress={isCompact() ? () => setOpen(true) : undefined}
    >
      <Each of={[...props.segments]} key={(segment) => `${segment.bucket ?? "none"}:${segment.text}`}>
        {(segment, index) => (
          <View class="min-w-0 shrink flex-row items-center gap-1.5" testID={`${props.testID}-segment-${index()}`}>
            <ComposerTrackMark bucket={segment().bucket} />
            <If when={segment().icon}>{(icon) => <Icon name={icon()} size={pillGlyphSize()} color="foreground-muted" />}</If>
            <UiText size={chipLabelSize()} color={open() ? "foreground" : "foreground-secondary"} numberOfLines={1}>
              {segment().text}
            </UiText>
          </View>
        )}
      </Each>
    </View>
  );
  const rows = () => <TrackPanel.Provider value={{ close: () => setOpen(false) }}>{props.children}</TrackPanel.Provider>;
  return (
    <If when={isCompact()} else={<Popover
      open={open()}
      onOpenChange={setOpen}
      placement="top"
      align="start"
      offset={PANEL_OFFSET}
      class="py-1"
      testID={`${props.testID}-panel`}
      trigger={trigger()}
    >
      <Scroll
        class="shrink"
        style={{ minWidth: Math.min(PANEL_MIN_WIDTH, panelWidth()), maxWidth: panelWidth(), maxHeight: PANEL_MAX_HEIGHT - 10 }}
        testID={`${props.testID}-panel-scroll`}
      >
        {rows()}
      </Scroll>
    </Popover>}>
      {trigger()}
      <ComposerMenuSheet
        title={props.panelTitle}
        open={open()}
        onClose={() => setOpen(false)}
        testID={`${props.testID}-panel`}
        scrollTestID={`${props.testID}-panel-scroll`}
      >
        {rows()}
      </ComposerMenuSheet>
    </If>
  );
}

/** Actions for the whole panel (bulk archive), above the rows, then a divider when rows follow. */
export function ComposerTrackActions(props: { children: JSX.Element; divided?: boolean }) {
  return (
    <>
      {props.children}
      <If when={props.divided !== false}>
        <View class="my-1 h-px bg-border" />
      </If>
    </>
  );
}

const ROW_CLASS = "flex-row items-center gap-2 mx-1 px-2 rounded-md";
const rowGeometry = () => ({ minHeight: sizedValue({ touch: TOUCH_TARGET, pointer: 32 }), paddingVertical: sizedValue({ touch: 8, pointer: 4 }) });

/**
 * One line of a panel. A row that opens something fills on hover or press and, chosen, closes the
 * panel (`closeOnSelect`, default true); a read-only row does neither. A function child gets the
 * row's hovered/pressed state, for hover-revealed actions.
 */
export function ComposerTrackRow(props: {
  children: JSX.Element | ((active: () => boolean) => JSX.Element);
  onPress?: () => void;
  closeOnSelect?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}) {
  const panel = TrackPanel();
  const hovered = signal(false);
  const content = (active: () => boolean) => {
    const children = props.children;
    return typeof children === "function" ? children(active) : children;
  };
  return (
    <If
      when={props.onPress}
      else={
        <View class={ROW_CLASS} style={rowGeometry()} accessibilityLabel={props.accessibilityLabel} testID={props.testID}>
          {content(() => false)}
        </View>
      }
    >
      <View
        role="menuitem"
        class={cx(ROW_CLASS, "active:bg-surface2", hovered() && "bg-surface2", props.disabled && "opacity-50")}
        style={rowGeometry()}
        disabled={props.disabled}
        accessibilityState={{ disabled: !!props.disabled }}
        accessibilityLabel={props.accessibilityLabel}
        testID={props.testID}
        onMouseEnter={isNative ? undefined : () => hovered.set(true)}
        onMouseLeave={isNative ? undefined : () => hovered.set(false)}
        onPress={() => {
          if (props.closeOnSelect !== false) panel?.close();
          props.onPress?.();
        }}
      >
        {content(() => hovered())}
      </View>
    </If>
  );
}

/** getStatusDotColor with showDoneAsInactive. */
function dotColor(bucket: Exclude<TrackBucket, "running">) {
  switch (bucket) {
    case "needs_input":
    case "usage_limited":
      return "status-dot-warning" as const;
    case "failed":
      return "status-dot-danger" as const;
    case "attention":
      return "status-dot-success" as const;
    case "done":
      return "border" as const;
  }
}

/** A segment's mark: the running ring (its halo trimmed) or the 6 pt dot it grows from. */
export function ComposerTrackMark(props: { bucket: TrackBucket | null }) {
  return (
    <If when={props.bucket}>
      {(bucket) => (
        <If
          when={bucket() === "running"}
          else={<StatusDot color={dotColor(bucket() as Exclude<TrackBucket, "running">)} />}
        >
          <View style={{ margin: -STATUS_GEOMETRY.haloInset }}>
            <StatusRing />
          </View>
        </If>
      )}
    </If>
  );
}
