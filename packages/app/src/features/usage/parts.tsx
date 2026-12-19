// Usage's small pieces: the source mark, the meter (a 6 pt `surface3` track, radius 3, filled by usage tone:
// `foreground-muted` / `status-warning` / `status-warning-strong` / `status-danger`), the reset line, the
// window row with its pin, the averages card, a card's Refresh button and the message card.
import { type JSX, signal, type TextStyle, View } from "nsh";
import { Progress } from "nsh/base";
import { isCompact, isDesktop, whileAppDataActive } from "../../app";
import {
  formatDisplayPct,
  formatResetLabel,
  formatResetTime,
  usageTone,
  type SourceUsageAverage,
  type UsagePreferences,
  type UsageTone,
} from "../../core/ext";
import {
  cx,
  Icon,
  IconButton,
  iconButtonFrameSize,
  iconButtonGlyphSize,
  Pressable,
  Spinner,
  TOOLTIP_DELAY,
  TooltipContent,
  UiText,
  weightValue,
  type ColorToken,
  type IconName,
} from "../../ui";
import { holdMinuteClock, minuteNow } from "./state";

/**
 * Keeps the minute clock running while the calling component is mounted and the app is seen
 * (useRelativeTimeTick: the ticker pauses while the app is hidden and catches up when it returns).
 */
export function useMinuteClock(): () => number {
  whileAppDataActive(() => holdMinuteClock());
  return minuteNow;
}

/**
 * The quota source's mark: the Claude pool in Claude's orange (as the composer's model picker draws it), OpenCode, the
 * OpenDesign account muted.
 */
export function UsageSourceIcon(props: { sourceId: UsageSourceId; size: number }) {
  return <Icon name={props.sourceId as IconName} size={props.size} color={props.sourceId === "claude" ? "status-warning" : "foreground-muted"} />;
}

export type UsageSourceId = "claude" | "opencode" | "opendesign" | "openkodo";

/**
 * The modal's reading text at regular (350), one step under the book weight (400) its `BookTextProvider` gives unweighted text,
 * which no `UiText` weight reaches (the figures use `weight="book"`, one under medium). A style so Font weight still applies on top.
 * Tracked: read it in JSX.
 */
export function usageTextStyle(): TextStyle {
  return { fontWeight: `${weightValue("regular")}` };
}

/** A window row's accessibility label: its pin label, value and trailing reset facts. */
export function usageWindowRowLabel(input: {
  pinLabel: string;
  value: string;
  trailing: string | null | undefined;
}): string {
  const summary = input.trailing ? `${input.value} · ${input.trailing}` : input.value;
  return `${input.pinLabel}, ${summary}`;
}

/** The meter's fill by tone: quiet grey, warning orange, the bolder orange over 85%, danger red. */
const FILL: Record<UsageTone, string> = {
  default: "bg-foreground-muted",
  warning: "bg-status-warning",
  strong: "bg-status-warning-strong",
  danger: "bg-status-danger",
};

/** The figure's colour by tone: grey is the ordinary foreground. Shared by the modal rows and the strip. */
export const TONE_TEXT: Record<UsageTone, ColorToken> = {
  default: "foreground",
  warning: "status-warning",
  strong: "status-warning-strong-text",
  danger: "status-danger-text",
};

export function UsageMeter(props: { percent: number; tone: UsageTone; label: string }) {
  return (
    <Progress
      value={props.percent}
      accessibilityLabel={props.label}
      trackClass="h-1.5 overflow-hidden rounded-(--radius-legacy-3) bg-surface3"
      indicatorClass={cx("h-full rounded-(--radius-round)", FILL[props.tone])}
    />
  );
}

/** The countdown, then the exact time, which truncates first when the line is narrow. */
export function UsageResetLine(props: { countdown: string | null; exactTime: string | null; testID?: string }) {
  return (
    <If when={props.countdown}>
      <View class="flex-row items-center" testID={props.testID}>
        <UiText size="sm" color="foreground-muted" style={usageTextStyle()} class="shrink-0">
          {props.countdown ?? ""}
        </UiText>
        <If when={props.exactTime}>
          <UiText size="sm" color="foreground-muted" style={usageTextStyle()} numberOfLines={1} class="shrink">
            {`\u00a0·\u00a0${props.exactTime}`}
          </UiText>
        </If>
      </View>
    </If>
  );
}

/** A window's label, figure, bar and reset (gap 3, padding 6 above and below); a pinnable row is a radio. */
export function UsageWindowRow(props: {
  label: string;
  used: number | null;
  resetsAt?: number;
  retained?: boolean;
  displayAs: UsagePreferences["displayAs"];
  pinned: boolean;
  pinnable?: boolean;
  onPin: () => void;
  pinLabel: string;
  pinTestID: string;
  resetTestID?: string;
}) {
  const now = useMinuteClock();
  const shownPct = () => (props.used === null ? null : Math.round(props.displayAs === "used" ? props.used : 100 - props.used));
  // The tone follows the percent used, whichever way the row displays it (used or left).
  const tone = (): UsageTone => usageTone(props.used);
  const countdown = () => formatResetLabel(props.resetsAt, props.retained ?? false, now());
  const exactTime = () => formatResetTime(props.resetsAt, now());
  const value = () => (shownPct() === null ? "—" : formatDisplayPct(shownPct()!, props.displayAs));
  const content = (pinnable: boolean) => (
    <>
      <View class="flex-row items-center gap-2">
        <UiText size="sm" style={usageTextStyle()} numberOfLines={1} class="flex-1">
          {props.label}
        </UiText>
        <UiText size="sm" weight="book" numberOfLines={1} class="shrink-0" color={TONE_TEXT[tone()]}>
          {value()}
        </UiText>
        <If when={pinnable}>
          <UsagePinGlyph pinned={props.pinned} />
        </If>
      </View>
      <UsageMeter percent={shownPct() ?? 0} tone={tone()} label={props.label} />
      <UsageResetLine countdown={countdown()} exactTime={exactTime()} testID={props.resetTestID} />
    </>
  );
  return (
    <If when={props.pinnable !== false} else={<View class="gap-[3px] py-1.5">{content(false)}</View>}>
      <Pressable
        role="radio"
        selected={props.pinned}
        accessibilityLabel={usageWindowRowLabel({
          pinLabel: props.pinLabel,
          value: value(),
          trailing: [countdown(), exactTime()].filter(Boolean).join(" · "),
        })}
        focusRing="inside"
        class="gap-[3px] py-1.5"
        testID={props.pinTestID}
        onPress={props.onPin}
      >
        {content(true)}
      </Pressable>
    </If>
  );
}

/** The 12 pt pin, filled `foreground` when pinned, a muted outline otherwise; the tooltip says "Pinned" / "Pin" (300 ms). */
function UsagePinGlyph(props: { pinned: boolean }) {
  return (
    <View
      class="w-3 items-center"
      testID={props.pinned ? "usage-pin-glyph-pinned" : "usage-pin-glyph-unpinned"}
      tooltip={isDesktop ? <TooltipContent label={props.pinned ? "Pinned" : "Pin"} labelSize="sm" placement="top" delay={300} /> : undefined}
    >
      <Icon name="pin" size={12} color={props.pinned ? "foreground" : "foreground-muted"} filled={props.pinned} />
    </View>
  );
}

function caption(average: SourceUsageAverage): string {
  if (average.windowLabel === null) return "No reading";
  return average.accountsNote ? `${average.windowLabel} · ${average.accountsNote}` : average.windowLabel;
}

/** Averages for sources with several accounts (padding 16, gap 16; a row's gap 8). */
export function UsageAveragesCard(props: { averages: readonly SourceUsageAverage[] }) {
  return (
    <View class="gap-4 overflow-hidden rounded-(--radius-legacy-8) border border-border-over-page bg-surface1 p-4" testID="usage-averages">
      <Each of={props.averages as SourceUsageAverage[]} key={(average) => average.sourceId}>
        {(average) => (
          <View class="gap-2" testID={`usage-average-${average().sourceId}`}>
            <View class="flex-row items-center gap-2">
              <UsageSourceIcon sourceId={average().sourceId} size={14} />
              <UiText size="base" style={usageTextStyle()} numberOfLines={1} class="shrink">
                {average().sourceLabel}
              </UiText>
              <View class="flex-1" />
              <UiText size="sm" weight="book" numberOfLines={1} color={TONE_TEXT[average().tone]}>
                {average().valueText}
              </UiText>
            </View>
            <If when={average().percent !== null}>
              <UsageMeter percent={average().percent ?? 0} tone={average().tone} label={`${average().sourceLabel} average`} />
            </If>
            <UiText size="sm" color="foreground-muted" style={usageTextStyle()} numberOfLines={1}>
              {caption(average())}
            </UiText>
          </View>
        )}
      </Each>
    </View>
  );
}

/** A centered muted message in a card (padding 16). */
export function UsageMessage(props: { text: string; testID?: string; children?: JSX.Element }) {
  return (
    <View class="items-center overflow-hidden rounded-(--radius-legacy-8) border border-border-over-page bg-surface1 p-4" testID={props.testID ?? "usage-message"}>
      <UiText size="base" color="foreground-muted" style={usageTextStyle()}>
        {props.text}
      </UiText>
      {props.children}
    </View>
  );
}

/** Muted `sm` text (the cards' notes). */
export function Muted(props: { children?: JSX.Element; color?: ColorToken; testID?: string; selectable?: boolean }) {
  return (
    <UiText size="sm" color={props.color ?? "foreground-muted"} style={usageTextStyle()} selectable={props.selectable} testID={props.testID}>
      {props.children}
    </UiText>
  );
}

/** The reason a card's Refresh is unavailable while its host is offline (the Claude card's tooltip pattern). */
export const REFRESH_OFFLINE_REASON = "Connect to this host to refresh";

/**
 * A card's own Refresh: the button spins while the card's source reads, and
 * a failed read becomes the card's message for as long as the source keeps that failure (`failure`: the source's
 * readFailure, so a read the source runs again on its own clears it, and a timed-out read shows). `refresh` re-reads the
 * source and never rejects. The value stays through a failure. `reading` is true while any read of the source runs (Refresh
 * all's included), so the spinner covers those too. `disconnected` makes the button unavailable: a refresh on an offline
 * host reads nothing.
 */
export function cardRefresh(options: {
  refresh: () => Promise<unknown>;
  failure: () => unknown;
  reading: () => boolean;
  disconnected: () => boolean;
  message: string;
}) {
  const own = signal(false);
  return {
    pending: () => own() || options.reading(),
    disabled: () => options.disconnected(),
    error: (): string | null => {
      const cause = options.failure();
      if (cause === null || cause === undefined) return null;
      return cause instanceof Error && cause.message ? cause.message : options.message;
    },
    async run() {
      if (own()) return;
      own.set(true);
      try {
        await options.refresh();
      } finally {
        own.set(false);
      }
    },
  };
}

/** A card's failed refresh, as its own `sm` danger line under the header. */
export function CardRefreshError(props: { message: string | null; testID: string }) {
  return (
    <If when={props.message}>
      <UiText size="sm" color="status-danger-text" style={usageTextStyle()} testID={props.testID}>
        {props.message ?? ""}
      </UiText>
    </If>
  );
}

/**
 * A card's Refresh (ToolbarButton: the small icon chrome, a 300 ms tooltip on top): `rotate-cw` or a
 * spinner, `foreground-muted` (`foreground` hovered). The 28 pt frame overhangs the card's right rail and the header's
 * text height by (28 − 16) / 2 = 6 pt instead of pushing them.
 */
export function CardRefreshButton(props: {
  label: string;
  pending: boolean;
  disabled?: boolean;
  tooltip: string;
  testID: string;
  onPress: () => void;
}) {
  // iconHitboxOverhang(compact): overhang = (frame - glyph) / 2 so the glyph aligns with the card edge.
  const glyph = () => iconButtonGlyphSize("large", isCompact());
  const overhang = () => (iconButtonFrameSize("large", isCompact()) - glyph()) / 2;
  return (
    <View
      style={{ marginRight: -overhang(), marginVertical: -overhang() }}
      tooltip={isDesktop ? <TooltipContent label={props.tooltip} labelSize="sm" placement="top" offset={8} delay={TOOLTIP_DELAY.toolbar} /> : undefined}
    >
      <IconButton
        icon="rotate-cw"
        size="large"
        compact={isCompact()}
        accessibilityLabel={props.label}
        disabled={props.pending || props.disabled}
        testID={props.testID}
        onPress={props.onPress}
      >
        {props.pending ? <Spinner size={glyph()} color="foreground-muted" /> : undefined}
      </IconButton>
    </View>
  );
}
