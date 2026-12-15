// The host's OpenDesign quota: the card (gap 8) with the header (gap 8: the 14 pt mark, "OpenDesign"
// `base`, the plan badge muted xs) and each window's row (`UsageWindowRow`: share used, reset in local time;
// gap 3) with its credits line (`sm` muted, wrapping) under it. Each known window's row pins like Claude's
// (`pinUsageWindow`, sourceId "opendesign"); the strip's default is the weekly window. "Showing last known quota" after a failed read or
// when the daemon marks the reading `stale`. The section wraps the card in a settings card (surface1,
// radius lg, 1 pt border) with 16 padding, beside the host's Claude section. A host without an
// OpenDesign account, or whose reads have all failed (the daemon answers null until one has succeeded; a
// refused request throws from the client (unknown_schema) and takes the same failed-read path) shows nothing here,
// never an empty card or an error. The quota comes from the daemon
// (`usage.opendesign.get`): the app never reads the account key. The read follows whether the surface is shown, so reopening Usage reads again.
import { effect, untracked, type JSX, View } from "nsh";
import { retainWhileAppDataActive } from "../../app";
import type { OpenDesignQuota, OpenDesignWindow } from "@hoorse/protocol/opendesign";
import {
  formatAmount,
  openDesignUsage,
  openDesignWindowId,
  pinUsageWindow,
  pinnedOpenDesignWindow,
  type OpenDesignUsage,
  type ReadState,
  type UsagePreferences,
} from "../../core/ext";
import type { HostStore } from "../../core";
import { SettingsCard, StatusBadge, UiText } from "../../ui";
import { readFailure } from "../../core/ext/resource";
import { cardRefresh, CardRefreshButton, CardRefreshError, REFRESH_OFFLINE_REASON, UsageSourceIcon, UsageWindowRow, useMinuteClock } from "./parts";
import { updateUsagePreferences, usagePreferences } from "./state";

const WINDOW_NAMES: Record<number, string> = { 18000: "5-hour", 604800: "Weekly" };

/** "3,379 used · 46,621 left · 50,000 limit", in the API's own credit units. */
export function creditsLine(window: OpenDesignWindow): string {
  const count = (value: number) => formatAmount(value);
  return `${count(window.used)} used · ${count(window.remaining)} left · ${count(window.limit)} limit`;
}

/** Percent used. A window without a limit has no percentage to show. */
export function windowPercent(window: OpenDesignWindow): number | null {
  return window.limit > 0 ? (window.used / window.limit) * 100 : null;
}

/** The plan's name as a word: the API sends `go`, and a badge reads "Go". */
export function planLabel(plan: string): string {
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

export function windowLabel(window: OpenDesignWindow): string {
  return WINDOW_NAMES[window.durationSeconds] ?? `${window.durationSeconds / 3600}-hour`;
}

/**
 * The host's OpenDesign quota: the plan, then each window's share used and its reset time in local
 * time, with the credits under it. `retained` is the last good reading after a failed read.
 */
export function OpenDesignQuotaCard(props: {
  quota: OpenDesignQuota;
  retained?: boolean;
  refreshing?: boolean;
  refreshError?: string | null;
  refreshDisabled?: boolean;
  onRefresh: () => void;
}) {
  const displayAs = (): UsagePreferences["displayAs"] => usagePreferences().displayAs;
  return (
    <View class="gap-2" testID="usage-opendesign">
      <View class="flex-row items-center gap-2">
        <UsageSourceIcon sourceId="opendesign" size={14} />
        <UiText size="base" numberOfLines={1} class="shrink">
          OpenDesign
        </UiText>
        <StatusBadge label={planLabel(props.quota.plan)} variant="muted" />
        <View class="flex-1" />
        <CardRefreshButton
          label="Refresh OpenDesign"
          pending={props.refreshing === true}
          disabled={props.refreshDisabled === true}
          tooltip={props.refreshDisabled ? REFRESH_OFFLINE_REASON : "Refresh OpenDesign"}
          testID="usage-opendesign-refresh"
          onPress={props.onRefresh}
        />
      </View>
      <CardRefreshError message={props.refreshError ?? null} testID="usage-opendesign-refresh-error" />
      <Each of={props.quota.windows} key={(window) => window.durationSeconds}>
        {(window) => {
          const id = openDesignWindowId(window().durationSeconds);
          return (
            <OpenDesignWindowRow
              window={window()}
              displayAs={displayAs()}
              pinnable={id !== null}
              pinned={pinnedOpenDesignWindow(props.quota, usagePreferences())?.window === window()}
              onPin={() => {
                if (id) updateUsagePreferences((current) => pinUsageWindow({ preferences: current, pin: { sourceId: "opendesign", windowId: id } }));
              }}
              pinLabel={`Pin OpenDesign ${windowLabel(window())}`}
              pinTestID={id ? `usage-pin-opendesign-${id}` : ""}
            />
          );
        }}
      </Each>
      <If when={props.retained === true}>
        <UiText size="sm" color="foreground-muted" testID="usage-opendesign-retained">
          Showing last known quota
        </UiText>
      </If>
    </View>
  );
}

function OpenDesignWindowRow(props: {
  window: OpenDesignWindow;
  displayAs: UsagePreferences["displayAs"];
  pinned: boolean;
  pinnable: boolean;
  onPin: () => void;
  pinLabel: string;
  pinTestID: string;
}) {
  return (
    <View class="gap-[3px]">
      <UsageWindowRow
        label={windowLabel(props.window)}
        used={windowPercent(props.window)}
        resetsAt={props.window.resetsAt}
        displayAs={props.displayAs}
        pinned={props.pinned}
        pinnable={props.pinnable}
        onPin={props.onPin}
        pinLabel={props.pinLabel}
        pinTestID={props.pinTestID}
        resetTestID={`usage-opendesign-${props.window.durationSeconds}-reset`}
      />
      <UiText size="sm" color="foreground-muted" testID={`usage-opendesign-${props.window.durationSeconds}-credits`}>
        {creditsLine(props.window)}
      </UiText>
    </View>
  );
}

/**
 * This host's OpenDesign quota, read by the daemon with the account key that stays there. Like the
 * Claude pool, it reads while its card is shown and once ahead of a card that has never been shown; a
 * host without an account answers `hidden` and shows nothing. `when` is false while the surface
 * holding the card is closed, so reopening it reads again. Mounting refreshes the source: the strip
 * retains it permanently, so a mounted card must refresh it instead of keeping the strip's reading; a
 * read already in flight is shared, not duplicated (`ExtResource.refresh` would bump the revision and
 * read again after it, so it is skipped while loading).
 */
export function useOpenDesignUsage(host: HostStore, when?: () => boolean) {
  const source = retainWhileAppDataActive(openDesignUsage(host), { when });
  effect(() => {
    untracked(() => {
      if (source.state().phase !== "loading") void source.refresh();
    });
  });
  // `refresh` is a method of the source: call it on the source, not on this object.
  return { state: source.state, refresh: () => source.refresh(true) };
}

/**
 * The host's OpenDesign quota, beside its Claude section, from the read state its caller holds.
 * A host without an OpenDesign account shows nothing here. So does a host whose reads have all failed
 * (a refused request included: it throws from the client (unknown_schema) and keeps the last reading,
 * of which there is none yet): the daemon answers null until one reading has succeeded, so there is
 * never an empty card or an error where the card would be.
 */
export function OpenDesignSection(props: { state: () => ReadState<OpenDesignUsage>; refresh: () => Promise<unknown> }) {
  const refresh = cardRefresh({
    refresh: props.refresh,
    failure: () => readFailure(props.state()),
    reading: () => props.state().phase === "loading",
    disconnected: () => props.state().phase === "disconnected",
    message: "Unable to refresh OpenDesign usage",
  });
  const content = (): JSX.Element | null => {
    const current = props.state().data;
    if (current?.kind !== "quota") return null;
    // The daemon marks a reading it served after a failed read; a failed RPC keeps the last one too.
    const retained = current.quota.stale || props.state().phase === "error";
    return (
      <SettingsCard>
        <View class="p-4">
          <OpenDesignQuotaCard
            quota={current.quota}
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
