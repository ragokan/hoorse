// The sidebar's Usage pin, a pressable line on the sidebar with a hairline ring (no fill at rest), one line at a constant 36 pt
// on every platform (44 pt press area on touch through vertical slop) whatever the sources: with one source, its 14 pt mark, the pinned window's name ("Weekly"), a thin
// bar and the figure; with two or more, the pre-Ink line --- each source's mark and figure side by side,
// 12 pt apart, no window names or bars, truncating instead of wrapping (`sm`, tabular, `status-warning` /
// `status-danger` when high), for the sidebar host. Only sources the host has show: the cc-proxy Claude pool once read, the OpenCode Go
// usage while the host has a workspace with Go, the OpenDesign quota while the host has an account, and
// the Azure costs while the host's daemon answers them; a host with none shows nothing. The owner's
// strip runs Claude, OpenCode, OpenDesign, Azure in that order — each figure is its
// pinned window's, at the weekly default (Azure 7 days) when no pin is stored — and there is no separate Azure footer item any more. Pressing it
// opens the Usage modal.
// The sidebar's footer mounts `<UsageSidebarItem />` among its rows (sidebar/components/Footer.tsx).
import { effect, untracked, View } from "nsh";
import { useRetainedRead } from "../../app";
import { useCore, type HostStore } from "../../core";
import {
  claudePool,
  extDaemon,
  openCodeMeterUsed,
  openCodeShownPercent,
  openCodeUsage,
  openCodeWindowLabel,
  openDesignUsage,
  pinnedOpenCodeWindow,
  pinnedOpenDesignWindow,
  readAnswered,
  usageTone,
  type UsageTone,
} from "../../core/ext";
import { sidebarUsageAverages } from "../../core/stores/usage";
import { Progress } from "nsh/base";
import { cx, Pressable, sizingClass, UiText, verticalHitSlop } from "../../ui";
import { UsageSourceIcon, useMinuteClock, type UsageSourceId } from "./parts";
import { openUsageModal, usageHostSelection, usagePreferences } from "./state";
import { windowLabel, windowPercent } from "./opendesign";
import { useAzureCostsWindow } from "./use-azure-costs";
import { azureCostsSource, azureCostWindow, formatAzureCost } from "./azure-costs";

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

/** One source in the pin: its mark, its window's name and fill (a single source shows them; azure has none), its figure and the words the pin's label gives it. */
interface StripEntry {
  sourceId: UsageSourceId;
  window: string | null;
  percent: number | null;
  text: string;
  tone: UsageTone;
  label: string;
}

/**
 * The pin's box (the mockup's `.usage`): 10 pt in from the sidebar's sides and 8 over the footer, 9 by 11 inside its
 * hairline around 18 pt lines, so 36 pt tall on touch too. On touch it is 12 in from the drawer's sides, with 4 pt
 * above and below it: the margins hold the 44 pt press area's vertical slop without reaching the session list above.
 */
const PIN_CLASS = cx(
  sizingClass("mx", { touch: 12, pointer: 10 }),
  sizingClass("mt", { touch: 4, pointer: 0 }),
  sizingClass("mb", { touch: 4, pointer: 8 }),
  "min-h-9 px-2.5 py-2",
);

/** The bar's fill by tone, as the figure's colour: high usage warns. */
const FILL: Record<UsageTone, string> = { default: "bg-foreground-secondary", warning: "bg-status-warning", danger: "bg-status-danger" };

/**
 * Retains one Azure window for the strip (`azureCostWindow(preferences)`).
 * Keyed by window at the call site, so pinning another window remounts it and releases the old window's
 * read; the strip itself reads the shared source's state. Renders nothing.
 */
function StripAzureWindow(props: { host: HostStore; window: ReturnType<typeof azureCostWindow> }) {
  useAzureCostsWindow(props.host, props.window);
  return null;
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
  // Mounting the strip refreshes the quota too: a read in flight is shared.
  effect(() => {
    untracked(() => {
      if (openCode.state().phase !== "loading") void openCode.refresh();
      if (openDesign.state().phase !== "loading") void openDesign.refresh();
    });
  });
  // The pinned window's state, over the shared source; entries() selects by pin.
  const azureState = (window: ReturnType<typeof azureCostWindow>) =>
    azureCostsSource(props.host, () => extDaemon(props.host), window).source.state();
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
    const go = openCode.state().data;
    if (go?.kind === "go") {
      const pinned = pinnedOpenCodeWindow(go.go, preferences);
      const used = openCodeMeterUsed(pinned.meter);
      const shown = openCodeShownPercent(pinned.meter, preferences.displayAs);
      const percentText = `${Math.round(shown)}%`;
      const window = openCodeWindowLabel(pinned.id);
      list.push({
        sourceId: "opencode",
        window,
        percent: shown,
        text: percentText,
        tone: usageTone(used),
        label: `OpenCode ${window}: ${percentText} ${preferences.displayAs === "used" ? "used" : "left"}`,
      });
    }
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
          tone: usageTone(percent),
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
    const azureWindow = azureCostWindow(preferences);
    const report = azureState(azureWindow).data;
    if (report) {
      const amount = formatAzureCost(report.totals.cost_usd);
      list.push({ sourceId: "azure", window: null, percent: null, text: amount, tone: "default", label: `Azure: about ${amount} over ${azureWindow}` });
    }
    return list;
  };
  return (
    <>
      <Each of={[azureCostWindow(usagePreferences())]} key={(window) => window}>
        {(window) => <StripAzureWindow host={props.host} window={window()} />}
      </Each>
      <If when={entries().length > 0}>
        <Pressable
          role="button"
          accessibilityLabel={`Usage: ${entries()
            .map((entry) => entry.label)
            .join(", ")}`}
          class={cx(
            "flex-row items-center justify-center gap-x-3 overflow-hidden rounded-[10px] border border-border-over-sidebar hover:bg-surface-sidebar-selected active:bg-surface2",
            PIN_CLASS,
          )}
          testID="sidebar-usage"
          hitSlop={verticalHitSlop(36)}
          onPress={openUsageModal}
        >
          <Each of={entries()} key={(entry) => entry.sourceId}>
            {(entry) => (
              // One source keeps the mockup line (mark, window, bar, figure, the bar taking the slack); two or
              // more draw only the mark and figure, the pin's 12 pt row gap between sources.
              <View class={cx("flex-row items-center", entries().length === 1 ? "min-w-0 flex-1 gap-[9px]" : "min-w-0 gap-1.5")} testID="sidebar-usage-source">
                <UsageSourceIcon sourceId={entry().sourceId} size={14} />
                <If when={entries().length === 1}>
                  <If when={entry().window}>
                    {(window) => (
                      <UiText size="sm" color="foreground-secondary" numberOfLines={1} class="shrink-0" leading="sm">
                        {window()}
                      </UiText>
                    )}
                  </If>
                </If>
                <If when={entries().length === 1}>
                  <If when={entry().percent !== null}>
                    <Progress
                      value={Math.min(entry().percent ?? 0, 100)}
                      accessibilityElementsHidden
                      class="min-w-0 flex-1"
                      trackClass="h-1 w-full overflow-hidden rounded-sm bg-foreground/9"
                      indicatorClass={cx("h-full rounded-sm", FILL[entry().tone])}
                    />
                  </If>
                </If>
                <UiText
                  size="sm"
                  weight="semibold"
                  color={entry().tone === "danger" ? "status-danger-text" : entry().tone === "warning" ? "status-warning" : "foreground"}
                  numberOfLines={1}
                  leading="sm"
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