// The host's OpenCode Go usage (GET /api/experimental/usage/limits at the control folder):
// the card (gap 8) with the header (gap 8: the 14 pt opencode mark, "OpenCode" base) and each
// window's row (UsageWindowRow: share used, reset in local time; gap 3). Each window's row pins
// like OpenDesign's (pinUsageWindow, sourceId "opencode"); the strip's default is the weekly
// window. "Showing last known quota" after a failed read keeps an earlier reading.
// A host without a workspace or without Go shows nothing, never an empty card or an error.
import { effect, untracked, type JSX, View } from "nsh";
import { retainWhileAppDataActive } from "../../app";
import {
  openCodeMeterUsed,
  openCodeUsage,
  openCodeWindowLabel,
  pinUsageWindow,
  pinnedOpenCodeWindow,
  type OpenCodeGoUsage,
  type OpenCodeMeter,
  type OpenCodeUsage,
  type OpenCodeWindowId,
  type ReadState,
  type UsagePreferences,
} from "../../core/ext";
import type { HostStore } from "../../core";
import { SettingsCard, UiText } from "../../ui";
import { readFailure } from "../../core/ext/resource";
import { cardRefresh, CardRefreshButton, CardRefreshError, REFRESH_OFFLINE_REASON, UsageSourceIcon, usageTextStyle, UsageWindowRow } from "./parts";
import { updateUsagePreferences, usagePreferences } from "./state";

const WINDOWS: readonly { id: OpenCodeWindowId; label: string }[] = [
  { id: "5h", label: "5-hour" },
  { id: "7d", label: "Weekly" },
];

function meterOf(go: OpenCodeGoUsage, id: OpenCodeWindowId): OpenCodeMeter {
  return id === "7d" ? go.weekly : go.rolling;
}

/**
 * The host's OpenCode Go usage: each window's share used and its reset time in local time.
 * retained is the last good reading after a failed read; refreshing and refreshError are the card's own Refresh.
 */
export function OpenCodeQuotaCard(props: {
  go: OpenCodeGoUsage;
  retained?: boolean;
  refreshing?: boolean;
  refreshError?: string | null;
  refreshDisabled?: boolean;
  onRefresh: () => void;
}) {
  const displayAs = (): UsagePreferences["displayAs"] => usagePreferences().displayAs;
  const pinnedId = (): OpenCodeWindowId => pinnedOpenCodeWindow(props.go, usagePreferences()).id;
  return (
    <View class="gap-2" testID="usage-opencode">
      <View class="flex-row items-center gap-2">
        <UsageSourceIcon sourceId="opencode" size={14} />
        <UiText size="base" style={usageTextStyle()} numberOfLines={1} class="shrink">
          OpenCode
        </UiText>
        <View class="flex-1" />
        <CardRefreshButton
          label="Refresh OpenCode"
          pending={props.refreshing === true}
          disabled={props.refreshDisabled === true}
          tooltip={props.refreshDisabled ? REFRESH_OFFLINE_REASON : "Refresh OpenCode"}
          testID="usage-opencode-refresh"
          onPress={props.onRefresh}
        />
      </View>
      <CardRefreshError message={props.refreshError ?? null} testID="usage-opencode-refresh-error" />
      <Each of={WINDOWS} key={(window) => window.id}>
        {(entry) => {
          const windowId = entry().id;
          return (
            <UsageWindowRow
              label={openCodeWindowLabel(windowId)}
              used={openCodeMeterUsed(meterOf(props.go, windowId))}
              resetsAt={meterOf(props.go, windowId).resetsAt}
              displayAs={displayAs()}
              pinned={pinnedId() === windowId}
              pinnable={true}
              onPin={() => updateUsagePreferences((current) => pinUsageWindow({ preferences: current, pin: { sourceId: "opencode", windowId } }))}
              pinLabel={`Pin OpenCode ${openCodeWindowLabel(windowId)}`}
              pinTestID={`usage-pin-opencode-${windowId}`}
              resetTestID={`usage-opencode-${windowId}-reset`}
            />
          );
        }}
      </Each>
      <If when={props.retained === true}>
        <UiText size="sm" color="foreground-muted" style={usageTextStyle()} testID="usage-opencode-retained">
          Showing last known quota
        </UiText>
      </If>
    </View>
  );
}

/**
 * This host's OpenCode Go usage, read at the control folder. Like the Claude pool, it reads while
 * its card is shown and once ahead of a card that has never been shown; a host without a workspace
 * or Go answers hidden and shows nothing. Mounting refreshes the source (as OpenDesign's hook):
 * the strip retains it permanently, so a mounted card must refresh it instead of keeping the
 * strip's reading; a read already in flight is shared, not duplicated.
 */
export function useOpenCodeUsage(host: HostStore, when?: () => boolean) {
  const source = retainWhileAppDataActive(openCodeUsage(host), { when });
  effect(() => {
    untracked(() => {
      if (source.state().phase !== "loading") void source.refresh();
    });
  });
  return { state: source.state, refresh: () => source.refresh(true) };
}

/**
 * The host's OpenCode Go usage, beside its Claude section, from the read state its caller holds; `refresh`
 * re-reads it for the card's own Refresh.
 * A host without a workspace or without Go shows nothing here. So does a host whose reads have all
 * failed (the last reading is kept through a failed read; until one has succeeded there is none):
 * there is never an empty card or an error where the card would be.
 */
export function OpenCodeSection(props: { state: () => ReadState<OpenCodeUsage>; refresh: () => Promise<unknown> }) {
  const refresh = cardRefresh({
    refresh: props.refresh,
    failure: () => readFailure(props.state()),
    reading: () => props.state().phase === "loading",
    disconnected: () => props.state().phase === "disconnected",
    message: "Unable to refresh OpenCode usage",
  });
  const content = (): JSX.Element | null => {
    const current = props.state().data;
    if (current?.kind !== "go") return null;
    const retained = props.state().phase === "error";
    return (
      <SettingsCard>
        <View class="p-4">
          <OpenCodeQuotaCard
            go={current.go}
            retained={retained}
            refreshing={refresh.pending()}
            refreshDisabled={refresh.disabled()}
            refreshError={refresh.error()}
            onRefresh={() => void refresh.run()}
          />
        </View>
      </SettingsCard>
    );
  };
  return <>{content()}</>;
}
