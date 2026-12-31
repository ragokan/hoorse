// The sidebar's Usage pin, a pressable line on the sidebar with no box: each source is an equal column of its 12 pt mark
// and its figure (`xs`, tabular, coloured by the same usage tone as the modal) over a thin bar, so the bars read as one
// row lined up with the footer icons below. With one source the pinned window's name ("Weekly") stands after the mark.
// 36 pt tall on every platform (44 pt press area on touch through 4 pt vertical slop), for the sidebar host. Only
// sources the host has show: the cc-proxy Claude pool once read, the OpenCode Go
// usage while the host has a workspace with Go, the OpenDesign quota while the host has an account, and the OpenKodo
// quota while the host has a key; a host with none shows nothing. The owner's strip runs Claude, OpenCode, OpenDesign,
// OpenKodo in that order — each figure is its
// pinned window's, at the weekly default when no pin is stored. Pressing it opens the Usage modal.
// The sidebar's footer mounts `<UsageSidebarItem />` among its rows (sidebar/components/Footer.tsx).
import { effect, signal, untracked, View } from "nsh";
import { useRetainedRead } from "../../app";
import { useCore, type HostStore } from "../../core";
import {
  claudePool,
  openCodeMeterUsed,
  openCodeShownPercent,
  openCodeUsage,
  openCodeWindowLabel,
  openDesignUsage,
  openKodoUsage,
  pinnedOpenCodeWindow,
  pinnedOpenDesignWindow,
  readAnswered,
  usageTone,
  type OpenCodeUsage,
  type UsagePreferences,
  type UsageTone,
} from "../../core/ext";
import { sidebarUsageAverages } from "../../core/stores/usage";
import { Progress } from "nsh/base";
import { cx, layoutClass, Pressable, sizingClass, UiText, USAGE_PIN, verticalHitSlop } from "../../ui";
import { TONE_TEXT, UsageSourceIcon, useMinuteClock, type UsageSourceId } from "./parts";
import { openUsageModal, usageHostSelection, usagePreferences } from "./state";
import { windowLabel, windowPercent } from "./opendesign";
import { OPENCODE, OPENKODO, type MeterSource } from "./opencode";

export function UsageSidebarItem() {
  const core = useCore();
  const host = () => usageHostSelection(core).host;
  return (
    <If when={host()}>
      {(current) => (
        <Each of={[current()]} key={(entry) => entry.id}>
          {(entry) => <HostUsageItem host={entry()} />}
        </Each>
      )}
    </If>
  );
}

/** One source in the pin: its mark, its window's name (a single source shows it), its fill (an OpenDesign quota with no reading has none), its figure and the words the pin's label gives it. */
interface StripEntry {
  sourceId: UsageSourceId;
  window: string | null;
  percent: number | null;
  text: string;
  tone: UsageTone;
  label: string;
}

/**
 * The pin's box: its columns start and end on the footer icons' outer glyphs (`BOTTOM_LINE_CLASS` in the sidebar's
 * Footer.tsx: 10 pt in, then a 16 pt glyph centred in its 28 pt button, 44 on touch). On touch the 4 pt margins above
 * and below hold the 44 pt press area's vertical slop without reaching the session list or the footer icons.
 */
const PIN_CLASS = cx(
  "mx-2.5 rounded-(--radius-control)",
  sizingClass("px", { touch: 14, pointer: 6 }),
  sizingClass("mt", { touch: 4, pointer: 0 }),
  sizingClass("mb", { touch: 4, pointer: 6 }),
  layoutClass("min-h", { xs: USAGE_PIN.height, md: USAGE_PIN.height }),
);

/** The bar's fill by tone, as the figure's colour: high usage warns, over 85% more strongly, at 100% danger. */
const FILL: Record<UsageTone, string> = {
  default: "bg-foreground-secondary",
  warning: "bg-status-warning",
  strong: "bg-status-warning-strong",
  danger: "bg-status-danger",
};

/** A plan with nothing used recedes: its figure is muted, as one with no reading is. */
const unused = (entry: StripEntry) => entry.percent === null || (entry.tone === "default" && entry.text === "0%");

/** A Go-meter source's entry (OpenCode Go, OpenKodo): its pinned window's figure, the weekly one by default. */
function meterEntry(source: MeterSource, usage: OpenCodeUsage | undefined, preferences: UsagePreferences): StripEntry[] {
  if (usage?.kind !== "go") return [];
  const pinned = pinnedOpenCodeWindow(usage.go, preferences, source.id);
  const shown = openCodeShownPercent(pinned.meter, preferences.displayAs);
  const percentText = `${Math.round(shown)}%`;
  const window = openCodeWindowLabel(pinned.id);
  return [
    {
      sourceId: source.id,
      window,
      percent: shown,
      text: percentText,
      tone: usageTone(openCodeMeterUsed(pinned.meter)),
      label: `${source.label} ${window}: ${percentText} ${preferences.displayAs === "used" ? "used" : "left"}`,
    },
  ];
}

function HostUsageItem(props: { host: HostStore }) {
  const now = useMinuteClock();
  // useRetainedRead (useCcProxy): kept reading while the app is seen and the sidebar shows; hidden,
  // a source nothing has read reads once and keeps its last reading.
  const pool = claudePool(props.host);
  useRetainedRead(pool, () => readAnswered(pool.state()));
  const openCode = openCodeUsage(props.host);
  useRetainedRead(openCode, () => readAnswered(openCode.state()));
  const openDesign = openDesignUsage(props.host);
  useRetainedRead(openDesign, () => readAnswered(openDesign.state()));
  const openKodo = openKodoUsage(props.host);
  useRetainedRead(openKodo, () => readAnswered(openKodo.state()));
  // Mounting the strip refreshes the quota too: a read in flight is shared.
  effect(() => {
    untracked(() => {
      for (const source of [openCode, openDesign, openKodo]) if (source.state().phase !== "loading") void source.refresh();
    });
  });
  const entries = (): StripEntry[] => {
    const preferences = usagePreferences();
    const list: StripEntry[] = sidebarUsageAverages(props.host, preferences, now()).map((average) => ({
      sourceId: average.sourceId,
      window: average.windowLabel,
      percent: average.percent,
      text: average.percentText,
      tone: average.tone,
      label: average.label,
    }));
    list.push(...meterEntry(OPENCODE, openCode.state().data, preferences));
    const quota = openDesign.state().data;
    if (quota?.kind === "quota") {
      const pinned = pinnedOpenDesignWindow(quota.quota, preferences);
      const percent = pinned ? windowPercent(pinned.window) : null;
      if (pinned && percent === null) {
        // A quota whose pinned window has no reading still shows.
        list.push({
          sourceId: "opendesign",
          window: null,
          percent: null,
          text: "\u2013%",
          tone: usageTone(null),
          label: "OpenDesign: no usage reading",
        });
      } else if (pinned && percent !== null) {
        const shown = preferences.displayAs === "remaining" ? 100 - percent : percent;
        const percentText = `${Math.round(shown)}%`;
        const window = windowLabel(pinned.window);
        list.push({
          sourceId: "opendesign",
          window,
          percent: shown,
          text: percentText,
          tone: usageTone(percent),
          label: `OpenDesign ${window}: ${percentText} ${preferences.displayAs === "used" ? "used" : "left"}`,
        });
      }
    }
    list.push(...meterEntry(OPENKODO, openKodo.state().data, preferences));
    return list;
  };
  // The sidebar narrows to 200 pt: columns too small for a mark beside "100%" close up and drop the percent sign.
  const width = signal(0);
  const narrow = () => width() > 0 && (width() - USAGE_PIN.gap * (entries().length - 1)) / entries().length < USAGE_PIN.minColumn;
  return (
    <>
      <If when={entries().length > 0}>
        <Pressable
          role="button"
          accessibilityLabel={`Usage: ${entries()
            .map((entry) => entry.label)
            .join(", ")}`}
          class={cx("justify-center hover:bg-surface-sidebar-selected active:bg-surface2", PIN_CLASS)}
          testID="sidebar-usage"
          hitSlop={verticalHitSlop(USAGE_PIN.height)}
          onPress={openUsageModal}
        >
          <View
            class="w-full flex-row"
            style={{ gap: narrow() ? USAGE_PIN.narrowGap : USAGE_PIN.gap }}
            onLayout={(event) => width.set(event.bounds.size.width)}
          >
            <Each of={entries()} key={(entry) => entry.sourceId}>
              {(entry) => (
                <View class="min-w-0 flex-1 gap-1" testID="sidebar-usage-source">
                  <View class="flex-row items-center">
                    <UsageSourceIcon sourceId={entry().sourceId} size={USAGE_PIN.mark} />
                    <If when={entries().length === 1 ? entry().window : null}>
                      {(window) => (
                        <UiText size="xs" color="foreground-secondary" numberOfLines={1} class="ml-2 min-w-0 shrink" leading="xs">
                          {window()}
                        </UiText>
                      )}
                    </If>
                    <View class="flex-1" />
                    <UiText
                      size="xs"
                      weight="medium"
                      color={unused(entry()) ? "foreground-muted" : TONE_TEXT[entry().tone]}
                      numberOfLines={1}
                      leading="xs"
                      class="shrink-0"
                      style={{ fontVariant: ["tabular-nums"] }}
                      testID="sidebar-usage-average"
                    >
                      {narrow() ? entry().text.replace("%", "") : entry().text}
                    </UiText>
                  </View>
                  <View style={{ height: USAGE_PIN.barHeight }} testID="sidebar-usage-bar">
                    <Progress
                      value={Math.min(entry().percent ?? 0, 100)}
                      accessibilityElementsHidden
                      class="h-full w-full"
                      trackClass="h-full w-full overflow-hidden rounded-(--radius-legacy-2) bg-foreground/9"
                      indicatorClass={cx("h-full rounded-(--radius-legacy-2)", (entry().percent ?? 0) > 0 && "min-w-[3px]", FILL[entry().tone])}
                    />
                  </View>
                </View>
              )}
            </Each>
          </View>
        </Pressable>
      </If>
    </>
  );
}
