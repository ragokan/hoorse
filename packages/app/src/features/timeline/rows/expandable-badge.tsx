// Hover is the nearest `group` (the row and its details): the label brightens, the icon slot shows the
// chevron, the open-file button appears.
// In the timeline the stream's gaps space the rows, so the badge has no margins of its own here.
import { cleanup, computed, createAnimatedValue, createMotion, type Edges, effect, lifecycle, type JSX, signal, Text, type TextStyle, untracked, type ViewRef, View } from "nsh";
import { isNative } from "../../../app";
import { fontSizes, lineHeightOf } from "../../../ui/appearance";
import { Icon, type IconName } from "../../../ui/icons/Icon";
import { cx } from "../../../ui/controls/shared";
import { controlSizing, type ControlSizing, POINTER_TARGET, sizedValue, sizingClass, TOUCH_TARGET } from "../../../ui/mobile/sizing";
import { rowIconHitSlop } from "../../../ui/controls/hit-slop";
import { indicatorSteps, playShimmerSweep, shimmerDurationMs, shimmerTrack } from "../../../ui/motion";
import { weightClass } from "../../../ui/design/weights";
import { heavierText, textSize, UiText } from "../../../ui/text";
import { Pressable } from "../../../ui/controls/pressable";
import { useOptionalTimeline } from "../view-state";
import { formatDiffCount } from "../../composer/tracks/diff-stat";
import type { EditLineCounts } from "../logic/diff";

/** The row's hover pill reaches past the column by this much on each side (the mockup's 4). */
export const TOOL_ROW_BLEED = 4;
/** The mask of the shimmer's band (SHIMMER_GRADIENT's alpha). */
const SHIMMER_MASK =
  "linear-gradient(90deg, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.45) 24%, rgba(0, 0, 0, 1) 40%, rgba(0, 0, 0, 1) 60%, rgba(0, 0, 0, 0.45) 76%, rgba(0, 0, 0, 0) 100%)";

/**
 * A row's text: the `compact` step, regular; in the stream (`heavierText`) one step heavier. A group's summary and a
 * tool call's verb and target all take it (the user: a tool row reads like the summary, no bold verb, no code face).
 */
const label = () => `${textSize.compact} ${weightClass("normal")}`;
const labelHeavy = () => `${textSize.compact} ${weightClass("book")}`;
/** Row glyphs keep the summary row's sizes: the glyph 14 and the chevron 12. */
const GLYPH_SIZE = 14;
const CHEVRON_SIZE = 12;
const ELLIPSIS: TextStyle = { numberOfLines: 1, textOverflow: "ellipsis" };
/** A row's content height inside the header's 1 pt border: a summary is 26 pt on a pointer, a tool call 27 (the mockup's), both 32 on touch. */
const SUMMARY_HEIGHT = { touch: 30, pointer: 24 };
const TOOL_HEIGHT = sizingClass("min-h", { touch: 30, pointer: 25 });
/** The header's frame: the row's min height plus its 1 pt border top and bottom (touch 32, pointer 27). */
const TOOL_ROW_FRAME: Record<ControlSizing, number> = { touch: 32, pointer: 27 };

/**
 * The tool-call header's press slop: no top side, because the message actions above (Copy, Rewind) sit 1 pt over it and keep
 * their own 44 pt reach into it. Below, the header takes its whole floor (touch 12, pointer 1), so it reaches the floor by its bottom.
 */
export function toolRowHitSlop(sizing: ControlSizing = controlSizing()): Partial<Edges> {
  const floor = sizing === "touch" ? TOUCH_TARGET : POINTER_TARGET;
  return { top: 0, bottom: Math.max(0, floor - TOOL_ROW_FRAME[sizing]) };
}

/** The "Open file" glyph button: a 22 pt frame (14 pt glyph, 4 pt padding) lifts to 28 on the pointer by 3 a side. */
export function openFileHitSlop(sizing: ControlSizing = controlSizing()): Partial<Edges> {
  return rowIconHitSlop(22, undefined, sizing);
}
/** A summary wraps to a second line and cuts with an ellipsis only past it: its counts run long, and one line hard-clips them on a phone. */
const SUMMARY_LINES: TextStyle = { numberOfLines: 2, textOverflow: "ellipsis" };

/** A wrapped label (a summary's): its text style, and the padding that centres its first line in the row's height. */
interface LabelLines {
  style: TextStyle[];
  pad: number;
}

export interface ExpandableBadgeProps {
  label: string;
  secondaryLabel?: string;
  /** An edit's added and removed lines, after the secondary label. */
  diffCounts?: EditLineCounts;
  icon?: IconName | null;
  /** The glyph's status colour (a task's ✓ or ring), in place of the muted one. */
  iconColor?: "status-success" | "status-running";
  isExpanded: boolean;
  onToggle?: () => void;
  /** A peer message's target session: the row opens it, an info button toggles the details. */
  onOpenTarget?: () => void;
  onOpenFile?: () => void;
  renderDetails?: () => JSX.Element;
  isLoading?: boolean;
  /** A group still live between its calls: its shimmer stays mounted, hidden, until the next call runs. */
  isLive?: boolean;
  /** The call failed: its glyph is the theme's red (a group's summary shows a warning in orange). */
  isError?: boolean;
  /** The row's mark at its end: a ✓, or a short text (`exit`: a command's exit code, in the code face). */
  result?: "ok" | { text: string; exit?: boolean };
  /** A group's summary row: a chevron and the glyph, muted, and details that do not sit in a card. */
  summary?: boolean;
  /** A tool call's row: a medium verb in foreground and its target in the code face. */
  tool?: boolean;
  /** Content under the header, such as a group's tool images, on the chat text's rails. */
  afterHeader?: JSX.Element;
  testID?: string;
}

function measure(set: (value: { x: number; width: number }) => void) {
  return (event: { bounds: { origin: { x: number }; size: { width: number } } }) =>
    set({ x: event.bounds.origin.x, width: event.bounds.size.width });
}

/** An edit's counts in the session pill's colours, pinned after the file name. */
function DiffCounts(props: { counts: EditLineCounts; onLayout?: (box: { x: number; width: number }) => void }) {
  return (
    <View class="ml-2 shrink-0 flex-row items-center gap-[5px]" onLayout={props.onLayout ? measure(props.onLayout) : undefined}>
      <UiText size="meta" mono color="status-success">{`+${formatDiffCount(props.counts.additions)}`}</UiText>
      <UiText size="meta" mono color="status-danger-text">{`−${formatDiffCount(props.counts.deletions)}`}</UiText>
    </View>
  );
}

/** The mark at a row's end: a ✓ (the call went through), `exit 1` in red, or a failed call's error line, muted. */
function ResultMark(props: { result: NonNullable<ExpandableBadgeProps["result"]> }) {
  const text = () => (props.result === "ok" ? undefined : props.result);
  return (
    <>
      <If when={props.result === "ok"}>
        <View class="ml-auto shrink-0 pl-3">
          <Icon name="check" size={14} color="status-success" />
        </View>
      </If>
      <If when={text()}>
        {(result) => (
          <UiText
            size="meta"
            mono={result().exit}
            color={result().exit ? "status-danger-text" : "foreground-muted"}
            class="ml-auto max-w-[45%] min-w-0 shrink pl-3"
            numberOfLines={1}
          >
            {result().text}
          </UiText>
        )}
      </If>
    </>
  );
}

function countsLabel(counts: EditLineCounts): string {
  return `+${formatDiffCount(counts.additions)} -${formatDiffCount(counts.deletions)}`;
}

/**
 * The running shimmer: a white copy of the labels shows through a band of
 * gradient alpha that sweeps from before the label to the end of the secondary label. The sweep is
 * stepped on the shared indicator clock (a whole number of 1/30 s steps per pass, `getShimmerCycle`),
 * so it turns over with the status ring beside it. The band moves; its copy of the labels moves back
 * by as much, so the copy stays on the labels.
 *
 * The animation runs in phase (0 to 1 along the track), and the track's start and length are values
 * the labels' geometry sets: a label that grows, or a secondary label measured after the first frame,
 * moves the band's ends without restarting the sweep. It plays only while `visible`, so a group's summary
 * keeps one shimmer mounted between its calls instead of building one per call.
 */
function Shimmer(props: {
  label: string;
  secondaryLabel?: string;
  /** The labels' faces, which the copy needs to match for the band to sit on the text. */
  labelFont: string;
  secondaryFont: string;
  secondaryStyle: TextStyle[];
  label0: { x: number; width: number };
  secondary0: { x: number; width: number } | null;
  rowWidth: number;
  /** A wrapped label (a summary): the copy sets on the same lines. */
  lines?: LabelLines;
  /** A call is running: the band shows and sweeps. */
  visible: boolean;
}) {
  const motion = createMotion();
  const trackStart = createAnimatedValue(0);
  const trackLength = createAnimatedValue(1);
  const x = motion.translateX.mul(trackLength).add(trackStart);
  const back = x.mul(-1);
  const track = computed(() => shimmerTrack(props.label0, props.secondaryLabel ? props.secondary0 : null));
  effect(() => {
    trackStart.set(track().from);
    trackLength.set(track().length);
  });
  const steps = computed(() => indicatorSteps(shimmerDurationMs(props.label.trim().length + (props.secondaryLabel?.trim().length ?? 0))));
  // A value read through the parent's props is written again by every streamed chunk that hands the row a new group
  // object; as a computed, an unchanged "visible" does not stop and restart the sweep.
  const visible = computed(() => props.visible);
  effect(() => {
    // Also stops in the background (minimized or hidden), as whileIndicatorShown does: no window shows its frames.
    if (!visible() || lifecycle() === "background") return;
    cleanup(playShimmerSweep(motion, 0, 1, steps(), Date.now()));
  });
  return (
    <View class="pointer-events-none absolute inset-0 overflow-hidden" style={{ opacity: visible() ? 1 : 0 }} accessibilityElementsHidden testID="tool-shimmer">
      <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: track().band, translate: [x, 0], maskImage: SHIMMER_MASK, overflow: "hidden" }}>
        <View class="absolute bottom-0 left-0 top-0 flex-row items-center" style={{ width: props.rowWidth, translate: [back, 0], paddingVertical: props.lines?.pad }}>
          <Text class={`${props.labelFont} ${props.lines ? "min-w-0 shrink" : "shrink-0"} text-palette-white`} style={props.lines?.style ?? { numberOfLines: 1 }}>
            {props.label}
          </Text>
          {props.secondaryLabel ? (
            <Text class={`${props.secondaryFont} ml-2 min-w-0 shrink text-palette-white`} style={props.secondaryStyle}>
              {props.secondaryLabel}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function ExpandableBadge(props: ExpandableBadgeProps) {
  const env = useOptionalTimeline();
  // The row's conditions are computeds: each reads a prop the row's presentation rebuilds (a new object or closure) whenever
  // anything under it changes, and a condition that is a plain function builds its branch again with every change.
  const discloses = computed(() => Boolean(props.onToggle && !props.onOpenTarget));
  const hasSecondary = computed(() => !!props.secondaryLabel);
  const hasDiff = computed(() => !!props.diffCounts);
  const hasOpenFile = computed(() => !!props.onOpenFile);
  const onPrimary = () => props.onOpenTarget ?? props.onToggle;
  // A disclosure toggle holds its header in place through the change (agent-stream-disclosure.md);
  // outside a timeline it applies directly.
  let headerNode: ViewRef | undefined;
  const toggle = () => {
    const apply = () => props.onToggle?.();
    if (env && headerNode) env.view.requestDisclosureHold({ trigger: headerNode, edge: "top", apply });
    else apply();
  };
  const expanded = () => props.isExpanded;
  // As computeds too: every row's toggle hands `isExpanded` over again, and each read of an element prop builds it.
  const showsDetails = computed(() => expanded() && !!props.renderDetails);
  const afterHeader = computed(() => props.afterHeader);
  // A summary's label sets on its own line height (`lineHeightOf`), so the glyphs can sit level with its first line: they take a
  // frame of one row's height (or of the line, if that is taller), and the label's padding centres the first line in the same frame.
  const line = () => lineHeightOf(fontSizes().compact, "ui");
  const frame = () => Math.max(sizedValue(SUMMARY_HEIGHT), line());
  const lines = (): LabelLines | undefined => (props.summary ? { style: [{ lineHeight: line() }, SUMMARY_LINES], pad: (frame() - line()) / 2 } : undefined);
  const labelBox = signal({ x: 0, width: 0 });
  const secondaryBox = signal<{ x: number; width: number } | null>(null);
  const diffBox = signal({ x: 0, width: 0 });
  const rowWidth = signal(0);
  /** Where the open-file control sits over the header: after the last label part, else clamped to the row's end. */
  const openFileLeft = () => {
    const row = rowWidth();
    if (row <= 0) return 0;
    let right = 0;
    for (const box of [labelBox(), secondaryBox(), props.diffCounts ? diffBox() : null]) {
      if (box && box.width > 0) right = Math.max(right, box.x + box.width);
    }
    return Math.max(0, Math.min(right + 4, row - 22));
  };

  // A group's summary and a tool call (verb then target) read alike: muted, the row's face and weight; a task's row is
  // a muted verb then its text in foreground.
  const heavier = heavierText();
  const labelFont = () => (heavier ? labelHeavy() : label());
  const secondaryFont = labelFont;
  const secondaryStyle = () => [ELLIPSIS];
  const summaryLike = () => props.summary || props.tool;
  const labelClass = () =>
    cx(
      labelFont(),
      props.summary ? "min-w-0 shrink" : "shrink-0",
      props.isLoading
        ? "text-foreground opacity-[0.72]"
        : summaryLike()
          ? "text-foreground-muted group-hover:text-foreground-secondary"
          : expanded()
            ? "text-foreground"
            : "text-foreground-muted group-hover:text-foreground",
    );
  const secondaryClass = () =>
    cx(
      secondaryFont(),
      "ml-2 min-w-0 shrink",
      props.tool ? (props.isLoading ? "text-foreground opacity-[0.72]" : "text-foreground-muted group-hover:text-foreground-secondary") : "text-foreground",
    );

  // A failed call keeps its own glyph, in red; a group's summary with a failure shows a warning triangle in orange.
  // The glyph is built when its name changes, not when anything it reads is written again: a row whose call or
  // group is handed over as a new object with the same icon keeps its Image (a streamed chunk rebuilt every one).
  const iconName = computed(() => (props.isError && props.summary ? "triangle-alert" : (props.icon ?? (props.isError ? "triangle-alert" : null))));
  const iconNode = (extra?: string) => {
    const name = iconName();
    if (!name) return null;
    return (
      <Icon
        name={name}
        size={GLYPH_SIZE}
        color={props.isError ? (props.summary ? "status-warning" : "status-danger") : (props.iconColor ?? "foreground-muted")}
        hoverColor={props.isError || props.iconColor ? undefined : "foreground"}
        class={extra}
        testID={props.summary ? "tool-summary-glyph" : "tool-row-glyph"}
      />
    );
  };

  const header = (
    <Pressable
      class={cx(
        // Every row is a hover pill, radius 7, open or not: mockup 01 draws no card around an open row; its details draw
        // their own frames (tool-call-details.tsx).
        "overflow-hidden rounded-(--radius-legacy-7) border border-transparent pl-0 pr-2.5",
        onPrimary() && "hover:bg-surface1 active:opacity-90",
        props.onOpenTarget && "min-w-0 flex-1",
      )}
      disabled={!onPrimary()}
      expanded={discloses() ? expanded() : null}
      accessibilityLabel={[props.label, props.secondaryLabel, props.diffCounts && countsLabel(props.diffCounts)].filter(Boolean).join(" ")}
      testID="tool-call-badge-header"
      hitSlop={toolRowHitSlop()}
      onPress={() => (props.onOpenTarget ? props.onOpenTarget() : toggle())}
    >
      <View
        class={cx("flex-row", props.summary ? "items-start" : cx("items-center", TOOL_HEIGHT))}
        ref={(node) => {
          headerNode = node;
        }}
      >
        {props.summary ? (
          <View class="flex-row items-center" style={{ height: frame() }}>
            <Icon name={expanded() ? "chevron-down" : "chevron-right"} size={CHEVRON_SIZE} color="foreground-muted" class="ml-1 mr-[7px]" style={{ opacity: 0.8 }} testID="tool-summary-chevron" />
            {iconNode("mr-[7px]")}
          </View>
        ) : (
          <View class="mr-1 w-[22px] items-center justify-center">
            {discloses() ? (
              <>
                <View class={expanded() ? "opacity-0" : "group-hover:opacity-0"}>{iconNode()}</View>
                <View
                  class={cx("absolute", expanded() ? "opacity-100" : "opacity-0 group-hover:opacity-100")}
                  style={{ marginLeft: -4, transform: expanded() ? [{ rotate: "90deg" }] : undefined }}
                >
                  <Icon name="chevron-right" size={CHEVRON_SIZE} color="foreground" testID="tool-row-chevron" />
                </View>
              </>
            ) : (
              iconNode()
            )}
          </View>
        )}
        <View
          class="relative flex-1 flex-row items-center overflow-hidden"
          style={lines() ? { minHeight: frame(), paddingVertical: lines()!.pad } : undefined}
          onLayout={(event) => rowWidth.set(event.bounds.size.width)}
        >
          <Text class={labelClass()} style={lines()?.style ?? { numberOfLines: 1 }} onLayout={measure((box) => labelBox.set(box))}>
            {props.label}
          </Text>
          {hasSecondary() ? (
            <Text class={secondaryClass()} style={secondaryStyle()} onLayout={measure((box) => secondaryBox.set(box))}>
              {props.secondaryLabel}
            </Text>
          ) : null}
          {hasDiff() ? <DiffCounts counts={props.diffCounts!} onLayout={(box) => diffBox.set(box)} /> : null}
          {hasOpenFile() ? <View class="w-0 shrink-0 group-hover:w-[26px]" style={{ height: 1 }} /> : null}
          {props.result ? <ResultMark result={props.result} /> : null}
          <If when={(props.isLoading || props.isLive) && rowWidth() > 0 && labelBox().width > 0}>
            <Shimmer
              label={props.label}
              secondaryLabel={props.secondaryLabel}
              labelFont={labelFont()}
              secondaryFont={secondaryFont()}
              secondaryStyle={secondaryStyle()}
              label0={labelBox()}
              secondary0={secondaryBox()}
              rowWidth={rowWidth()}
              lines={lines()}
              visible={!!props.isLoading}
            />
          </If>
        </View>
      </View>
    </Pressable>
  );

  return (
    <View class="group" style={{ marginHorizontal: -TOOL_ROW_BLEED }} testID={props.testID}>
      {props.onOpenTarget ? (
        <View class="flex-row items-center">
          {header}
          {props.onToggle ? (
            <Pressable
              class="h-8 w-8 items-center justify-center rounded-(--radius-control) hover:bg-interaction-highlight"
              expanded={expanded()}
              accessibilityLabel="Peer message details"
              onPress={toggle}
            >
              <Icon name="info" size={14} color="foreground" />
            </Pressable>
          ) : null}
        </View>
      ) : (
        header
      )}
      {hasOpenFile() ? (
        // Laid over the header with its border and padding; the button sits after the measured labels.
        <View class="pointer-events-none absolute left-0 right-0 top-0 rounded-(--radius-legacy-7) border border-transparent pl-0 pr-2.5">
          <View class={cx("flex-row items-center", TOOL_HEIGHT)}>
            <View class="mr-1 w-[22px]" />
            <View class="relative flex-1 self-stretch overflow-hidden">
              <View class="absolute bottom-0 top-0 flex-row items-center" style={{ left: openFileLeft() }}>
                <Pressable
                  class="group pointer-events-none shrink-0 rounded-(--radius-small) p-1 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
                  accessibilityLabel="Open file"
                  accessibilityElementsHidden={isNative}
                  testID="tool-call-open-file"
                  hitSlop={openFileHitSlop()}
                  onPress={() => props.onOpenFile?.()}
                >
                  {/* The button is the glyph's group: it brightens while the button is hovered. */}
                  <View class="h-[14px] w-[14px]">
                    <Icon name="file-symlink" size={14} color="foreground-muted" hoverColor="foreground" />
                  </View>
                </Pressable>
              </View>
            </View>
          </View>
        </View>
      ) : null}
      {/* `afterHeader`: the bleed is for the header's hover fill; content below it starts where the chat text does. */}
      {afterHeader() ? <View style={{ marginHorizontal: TOOL_ROW_BLEED }}>{afterHeader()}</View> : null}
      {showsDetails() ? (
        // A call's details sit 4 under its header at the chat text's edge (as `afterHeader` does); a group's rows keep the row's
        // bleed for their own hover pills.
        <View
          class={cx("min-w-0 shrink overflow-hidden select-text", !props.summary && "pt-1")}
          style={props.summary ? undefined : { marginHorizontal: TOOL_ROW_BLEED }}
          testID="tool-call-badge-details"
        >
          {untracked(() => props.renderDetails)?.()}
        </View>
      ) : null}
    </View>
  );
}