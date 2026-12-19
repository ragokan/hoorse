// The sidebar's Usage pin, a pressable line on the sidebar with a hairline ring (no fill at rest), one line at a constant 32 pt
// on every platform (44 pt press area on touch through 6 pt vertical slop) whatever the sources: with one source, its 12 pt mark, the pinned window's name ("Weekly"), a thin
// bar resting on the line's bottom and the figure; with two or more, the pre-Ink line --- each source's mark and figure side by side,
// 12 pt apart, no window names or bars, truncating instead of wrapping (`xs`, tabular, coloured by the
// same usage tone as the modal), for the sidebar host. Only sources the host has show: the cc-proxy Claude pool once read, the OpenCode Go
// usage while the host has a workspace with Go, the OpenDesign quota while the host has an account, and the OpenKodo
// quota while the host has a key; a host with none shows nothing. The owner's strip runs Claude, OpenCode, OpenDesign,
// OpenKodo in that order — each figure is its
// pinned window's, at the weekly default when no pin is stored. Pressing it opens the Usage modal.
// The sidebar's footer mounts `<UsageSidebarItem />` among its rows (sidebar/components/Footer.tsx).
import { effect, untracked, View } from "nsh";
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

/** One source in the pin: its mark, its window's name and fill (a single source shows them; an OpenDesign quota with no reading has none), its figure and the words the pin's label gives it. */
interface StripEntry {
  sourceId: UsageSourceId;
  window: string | null;
  percent: number | null;
  text: string;
  tone: UsageTone;
  label: string;
}

/** A constant size from `USAGE_PIN` as a class on every layout. */
const pinSize = (utility: string, size: number) => layoutClass(utility, { xs: size, md: size });

/**
 * The pin's box (the mockup's `.usage`, about 10% smaller): 10 pt in from the sidebar's sides and 8 over the footer,
 * 10 by 6 inside its hairline around the line, 32 pt tall on every platform. On touch it is 12 in from the drawer's
 * sides, with 6 pt above and below it: the margins hold the 44 pt press area's 6 pt vertical slop without reaching
 * the session list above or the footer icons below.
 */
const PIN_CLASS = cx(
  sizingClass("mx", { touch: 12, pointer: 10 }),
  sizingClass("mt", { touch: 6, pointer: 0 }),
  sizingClass("mb", { touch: 6, pointer: 8 }),
  pinSize("min-h", USAGE_PIN.height),
  pinSize("px", USAGE_PIN.paddingX),
  pinSize("py", USAGE_PIN.paddingY),
  "rounded-(--radius-legacy-9)",
);

/** The bar's fill by tone, as the figure's colour: high usage warns, over 85% more strongly, at 100% danger. */
const FILL: Record<UsageTone, string> = {
  default: "bg-foreground-secondary",
  warning: "bg-status-warning",
  strong: "bg-status-warning-strong",
  danger: "bg-status-danger",
};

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
  return (
    <>
      <If when={entries().length > 0}>
        <Pressable
          role="button"
          accessibilityLabel={`Usage: ${entries()
            .map((entry) => entry.label)
            .join(", ")}`}
          class={cx(
            "flex-row items-center justify-center gap-x-3 overflow-hidden border border-border-over-sidebar hover:bg-surface-sidebar-selected active:bg-surface2",
            PIN_CLASS,
          )}
          testID="sidebar-usage"
          hitSlop={verticalHitSlop(USAGE_PIN.height)}
          onPress={openUsageModal}
        >
          <Each of={entries()} key={(entry) => entry.sourceId}>
            {(entry) => (
              // One source keeps the mockup line (mark, window, bar, figure, the bar taking the slack); two or
              // more draw only the mark and figure, the pin's 12 pt row gap between sources.
              <View
                class={cx("flex-row items-center", entries().length === 1 ? cx("min-w-0 flex-1", pinSize("gap", USAGE_PIN.gap)) : "min-w-0 gap-1.5")}
                testID="sidebar-usage-source"
              >
                <UsageSourceIcon sourceId={entry().sourceId} size={USAGE_PIN.mark} />
                <If when={entries().length === 1}>
                  <If when={entry().window}>
                    {(window) => (
                      <UiText size="xs" color="foreground-secondary" numberOfLines={1} class="shrink-0" leading="xs">
                        {window()}
                      </UiText>
                    )}
                  </If>
                </If>
                <If when={entries().length === 1}>
                  <If when={entry().percent !== null}>
                    <View class="min-w-0 flex-1 self-end" style={{ height: USAGE_PIN.barHeight }} testID="sidebar-usage-bar">
                      <Progress
                        value={Math.min(entry().percent ?? 0, 100)}
                        accessibilityElementsHidden
                        class="h-full w-full"
                        trackClass="h-full w-full overflow-hidden rounded-(--radius-legacy-2) bg-foreground/9"
                        indicatorClass={cx("h-full rounded-(--radius-legacy-2)", FILL[entry().tone])}
                      />
                    </View>
                  </If>
                </If>
                <UiText
                  size="xs"
                  weight="medium"
                  color={TONE_TEXT[entry().tone]}
                  numberOfLines={1}
                  leading="xs"
                  class={entries().length === 1 ? "shrink-0" : "min-w-0 shrink"}
                  style={{ fontVariant: ["tabular-nums"] }}
                  testID="sidebar-usage-average"
                >
                  {entry().text}
                </UiText>
              </View>
            )}
          </Each>
        </Pressable>
      </If>
    </>
  );
}