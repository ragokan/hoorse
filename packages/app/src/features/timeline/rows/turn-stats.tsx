// The info button of a completed turn's footer and the stats it opens (this turn beside the session's average).
// Hover shows the stats in a card (src/ui `HoverCard`, off while the press popover is open: never two
// floating layers at once, and off on compact); a press opens them in a popover, 350 wide on compact with
// the two sections stacked.
import { type Edges, Scroll, signal, View, windowSize } from "nsh";
import { isCompact } from "../../../app";
import { cx } from "../../../ui/controls/shared";
import { HoverCard, Popover } from "../../../ui/controls/popover";
import { Icon } from "../../../ui/icons/Icon";
import { UiText } from "../../../ui/text";
import type { StatKey, StatValues, TurnStatsSource, TurnStatsSnapshot } from "../logic/turn-stats";
import { Pressable } from "../../../ui/controls/pressable";
import { rowIconHitSlop } from "../../../ui/controls/hit-slop";

const tokens = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 0 });
const seconds = (value: number) => `${value.toFixed(2)} s`;

const ROWS: readonly { key: StatKey; label: string; format: (value: number) => string }[] = [
  { key: "speed", label: "Output speed", format: (value) => `${value.toFixed(1)} tok/s` },
  { key: "cacheRate", label: "Cache hit rate", format: (value) => `${(value * 100).toFixed(1)}%` },
  { key: "cacheRead", label: "Cache read", format: tokens },
  { key: "cacheWrite", label: "Cache written", format: tokens },
  { key: "input", label: "Input", format: tokens },
  { key: "output", label: "Output", format: tokens },
  { key: "reasoning", label: "Reasoning", format: tokens },
  { key: "total", label: "Total tokens", format: tokens },
  { key: "duration", label: "Duration", format: seconds },
  { key: "firstToken", label: "Time to first token", format: seconds },
  { key: "cost", label: "Cost", format: (value) => `$${value.toFixed(4)}` },
];

/** `note`: sm, muted, line height 17. */
function Note(props: { children: string }) {
  return (
    <UiText size="sm" color="foreground-muted" style={{ lineHeight: 17 }}>
      {props.children}
    </UiText>
  );
}

function StatsSection(props: { title: string; values: StatValues; note: string; samples?: StatValues; sampleCount?: number; stacked: boolean }) {
  return (
    <View class={cx("min-w-0 gap-2", !props.stacked && "flex-1")}>
      <UiText size="base" weight="medium">
        {props.title}
      </UiText>
      <Note>{props.note}</Note>
      {ROWS.map(({ key, label, format }) => {
        const value = props.values[key];
        if (value === undefined || (key === "cost" && value === 0)) return null;
        const sample = props.samples?.[key];
        return (
          <View class="flex-row items-baseline justify-between gap-2">
            <UiText size="sm" color="foreground-muted" class="shrink">
              {label}
            </UiText>
            <UiText size="sm" selectable>
              {`${format(value)}${sample !== undefined && sample !== props.sampleCount ? ` · n=${sample}` : ""}`}
            </UiText>
          </View>
        );
      })}
    </View>
  );
}

/** The compact popover's width (`DropdownMenuContent width={350}`), inside the window's 8 pt margins. */
const COMPACT_WIDTH = 350;

function TurnStatsContent(props: { snapshot: TurnStatsSnapshot; compact: boolean }) {
  const s = () => props.snapshot;
  const timing = () =>
    s().turn?.timing === "generation" ? "native first token → response-body end" : "dispatch-time fallback for steps without first-token data";
  const turnNote = () => {
    const turn = s().turn;
    if (!turn) return "Native stats unavailable";
    return `${turn.steps} assistant ${turn.steps === 1 ? "step" : "steps"}${s().partial ? " · loaded steps only" : ""}${turn.complete || s().partial ? "" : " · in progress"}`;
  };
  return (
    <View class="gap-3 p-3" style={{ width: props.compact ? Math.min(COMPACT_WIDTH, windowSize().width - 16) : 520 }} testID="turn-stats-content">
      <View class={cx("gap-4", props.compact ? "flex-col" : "flex-row")}>
        <StatsSection title="This turn" values={s().turn?.values ?? {}} note={turnNote()} stacked={props.compact} />
        <StatsSection
          stacked={props.compact}
          title="Session average"
          values={s().average.values}
          samples={s().average.samples}
          sampleCount={s().average.count}
          note={`${s().average.count} completed loaded ${s().average.count === 1 ? "turn" : "turns"}${s().hasOlder ? " · older history not loaded" : ""}`}
        />
      </View>
      {(s().turn?.models ?? []).map((model) => (
        <UiText size="sm" selectable>
          {`Model / reasoning level: ${model}`}
        </UiText>
      ))}
      <Note>
        Step tokens and cost are summed. Duration starts at turn input. First-token wait uses the first token-producing step's native dispatch time.
      </Note>
      <Note>{`Speed includes output + reasoning; ${timing()}, summed across response-body intervals (not tool time).`}</Note>
      {s().average.elapsedSpeedCount > 0 ? <Note>Average speed includes dispatch-time fallback for steps without first-token data.</Note> : null}
      <Note>Cache rate = read / (input + read + written). Total includes cache. Session values are per-turn means; n marks metrics with fewer known turns.</Note>
    </View>
  );
}

/** `SPACING[4]`: the hover card keeps this far from the window's edge. */
const HOVER_EDGE = 16;

export function TurnStatsButton(props: { stats: TurnStatsSource; messageId: string; hitSlop?: () => Partial<Edges> }) {
  const open = signal(false);
  // Keep the tall details off their trigger (`measureHoverSpace`): the card is at most as tall as the
  // room above or below the pointer, so edge clamping never lays it over the trigger.
  const hoverMaxHeight = signal(0);
  const measureHoverSpace = (pageY: number) =>
    hoverMaxHeight.set(Math.max(0, Math.max(pageY, windowSize().height - pageY) - HOVER_EDGE));
  return (
    <View testID="turn-stats-control" onMouseEnter={(event) => measureHoverSpace(event.pagePosition.y)}>
      <HoverCard
        disabled={open() || isCompact()}
        placement="top"
        align="start"
        testID="turn-stats-hover"
        trigger={
          <Popover
            open={open()}
            onOpenChange={(next) => open.set(next)}
            placement="top"
            align="start"
            testID="turn-stats-popover"
            trigger={
              <Pressable
                class="group items-center justify-center p-[5px]"
                accessibilityLabel="Turn stats"
                expanded={open()}
                testID="turn-stats-trigger"
                hitSlop={props.hitSlop?.() ?? rowIconHitSlop(24, 2)}
              >
                <Icon name="info" size={14} color={open() ? "foreground" : "foreground-muted"} hoverColor="foreground" />
              </Pressable>
            }
          >
            <TurnStatsContent snapshot={props.stats.snapshot(props.messageId)} compact={isCompact()} />
          </Popover>
        }
      >
        <Scroll style={hoverMaxHeight() > 0 ? { maxHeight: hoverMaxHeight() } : undefined} accessibilityLabel="Turn stats">
          <TurnStatsContent snapshot={props.stats.snapshot(props.messageId)} compact={false} />
        </Scroll>
      </HoverCard>
    </View>
  );
}