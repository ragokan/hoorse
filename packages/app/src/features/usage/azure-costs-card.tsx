// The settings card (padding 16, gap 8), the header (gap 8): the 14 pt Azure mark, "Azure" (`base`), and
// "Estimated cost" (`sm` muted) at the end; each window a radio row (gap 3, padding 6 above and below): the
// label and the figure (`sm`, medium, tabular), the 12 pt pin glyph, then the caption (`sm` muted).
// The mark takes the muted grey foregroundMuted of its neighbours.
import { View } from "nsh";
import { AzureCostReport, type AzureCostWindow } from "@hoorse/protocol/azure-costs";
import { Icon, Pressable, UiText } from "../../ui";
import { AZURE_COST_WINDOWS, type AzureCostsState, formatAzureCostExact, reportsFrom, showsAzureCosts } from "./azure-costs";
import { readFailure } from "../../core/ext/resource";
import { cardRefresh, CardRefreshButton, CardRefreshError, REFRESH_OFFLINE_REASON } from "./parts";

/**
 * Azure costs for the three windows, as the host's usage proxy estimates them. Each row is a radio:
 * pressing it makes that window the one the sidebar's footer shows. Refresh re-reads every window.
 */
export function AzureCostsCard(props: {
  /** Each window's latest report; a window without one shows no figure. */
  reports: Partial<Record<AzureCostWindow, AzureCostReport>>;
  pinned: AzureCostWindow;
  onPin: (window: AzureCostWindow) => void;
  refreshing?: boolean;
  refreshError?: string | null;
  refreshDisabled?: boolean;
  onRefresh: () => void;
}) {
  return (
    <View class="gap-2 overflow-hidden rounded-lg border border-border-over-page bg-surface1 p-4" testID="usage-azure-costs">
      <View class="flex-row items-center gap-2">
        <Icon name="azure" size={14} color="foreground-muted" />
        <UiText size="base" numberOfLines={1} class="shrink">
          Azure
        </UiText>
        <View class="flex-1" />
        <UiText size="sm" color="foreground-muted" numberOfLines={1}>
          Estimated cost
        </UiText>
        <CardRefreshButton
          label="Refresh Azure"
          pending={props.refreshing === true}
          disabled={props.refreshDisabled === true}
          tooltip={props.refreshDisabled ? REFRESH_OFFLINE_REASON : "Refresh Azure"}
          testID="usage-azure-refresh"
          onPress={props.onRefresh}
        />
      </View>
      <CardRefreshError message={props.refreshError ?? null} testID="usage-azure-refresh-error" />
      <Each of={AZURE_COST_WINDOWS as unknown as { id: AzureCostWindow; label: string }[]} key={(window) => window.id}>
        {(window) => (
          <AzureCostsRow
            window={window().id}
            label={window().label}
            report={props.reports[window().id]}
            pinned={props.pinned === window().id}
            onPin={props.onPin}
          />
        )}
      </Each>
    </View>
  );
}

/**
 * The Azure card from the host's read states, with its own Refresh: a failed re-read is the card's line, and the
 * modal's other cards and states are unaffected. Shows nothing until a window has a report (showsAzureCosts).
 */
export function AzureCostsSection(props: {
  states: () => AzureCostsState[];
  refresh: () => Promise<unknown>;
  pinned: AzureCostWindow;
  onPin: (window: AzureCostWindow) => void;
}) {
  const refresh = cardRefresh({
    refresh: props.refresh,
    failure: () => props.states().map((state) => readFailure(state)).find((cause) => cause !== null) ?? null,
    reading: () => props.states().some((state) => state.phase === "loading"),
    disconnected: () => props.states().every((state) => state.phase === "disconnected"),
    message: "Unable to refresh Azure costs",
  });
  return (
    <If when={showsAzureCosts(props.states())}>
      <AzureCostsCard
        reports={reportsFrom(props.states())}
        pinned={props.pinned}
        onPin={props.onPin}
        refreshing={refresh.pending()}
        refreshDisabled={refresh.disabled()}
        refreshError={refresh.error()}
        onRefresh={() => void refresh.run()}
      />
    </If>
  );
}

function AzureCostsRow(props: {
  window: AzureCostWindow;
  label: string;
  report: AzureCostReport | undefined;
  pinned: boolean;
  onPin: (window: AzureCostWindow) => void;
}) {
  const figure = () => (props.report ? formatAzureCostExact(props.report.totals.cost_usd) : "—");
  const detail = () => {
    const report = props.report;
    if (!report) return "No reading";
    const requests = report.totals.requests.toLocaleString("en-US");
    return report.totals.errors ? `${requests} requests, ${report.totals.errors} errors` : `${requests} requests`;
  };
  return (
    <Pressable
      role="radio"
      selected={props.pinned}
      accessibilityLabel={`${props.label}: ${figure()}, ${detail()}${props.pinned ? ", shown in the sidebar" : ""}`}
      focusRing="inside"
      class="gap-[3px] py-1.5"
      testID={`usage-azure-costs-${props.window}`}
      onPress={() => props.onPin(props.window)}
    >
      <View class="flex-row items-center gap-2">
        <UiText size="sm" numberOfLines={1} class="flex-1">
          {props.label}
        </UiText>
        <UiText size="sm" weight="medium" numberOfLines={1} class="shrink-0" style={{ fontVariant: ["tabular-nums"] }} testID={`usage-azure-costs-${props.window}-value`}>
          {figure()}
        </UiText>
        <View class="w-3 items-center" testID={props.pinned ? "usage-pin-glyph-pinned" : "usage-pin-glyph-unpinned"}>
          <Icon name="pin" size={12} color={props.pinned ? "foreground" : "foreground-muted"} filled={props.pinned} />
        </View>
      </View>
      <UiText size="sm" color="foreground-muted" numberOfLines={1}>
        {detail()}
      </UiText>
    </Pressable>
  );
}
