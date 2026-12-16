// History's small parts: the query-highlighted text (the palette's, typo-tolerant), the summary row
// and the host errors banner. The host filter pill is src/ui's `HostFilter`.
import { View } from "nsh";
import { Button, Icon, UiText } from "../../../ui";
import { HighlightedText as PaletteHighlightedText } from "../../palette/ui/rows";
import { setHistoryFilters, type ActiveHistoryFilter } from "../logic/filters";
import type { HistoryHostError } from "../model";

/** History's query marks: typo-tolerant, one line. */
export function HighlightedText(props: Omit<Parameters<typeof PaletteHighlightedText>[0], "typoTolerant" | "numberOfLines">) {
  return <PaletteHighlightedText {...props} typoTolerant numberOfLines={1} />;
}

/** "N of M sessions" and what narrows them, each narrowing one press from gone. */
export function HistorySummary(props: {
  count: number;
  total: number;
  filters: readonly ActiveHistoryFilter[];
  search: string;
  onClearSearch: () => void;
  loadingHosts: number;
  loadingArchive: boolean;
}) {
  const noun = () => (props.total === 1 ? "session" : "sessions");
  return (
    <View class="flex-row flex-wrap items-center gap-2 px-3 md:px-6 pt-2" testID="sessions-summary">
      <UiText size="base" testID="sessions-result-count">
        {props.count === props.total ? `${props.count} ${noun()}` : `${props.count} of ${props.total} ${noun()}`}
      </UiText>
      <If when={props.loadingHosts > 0}>
        <UiText size="base" color="foreground-muted" testID="sessions-loading-hosts">
          {props.loadingHosts === 1 ? "A host is still loading" : `${props.loadingHosts} hosts are still loading`}
        </UiText>
      </If>
      <If when={props.loadingArchive}>
        <UiText size="base" color="foreground-muted" testID="sessions-loading-archive">
          Archived sessions are loading
        </UiText>
      </If>
      <If when={props.search}>
        <Chip label={`Search: ${props.search}`} onClear={props.onClearSearch} testID="sessions-chip-search" />
      </If>
      <Each of={props.filters} key={(filter) => filter.kind}>
        {(filter) => (
          <Chip label={filter().label} onClear={() => setHistoryFilters(filter().clear)} testID={`sessions-chip-${filter().kind}`} />
        )}
      </Each>
    </View>
  );
}

function Chip(props: { label: string; onClear: () => void; testID: string }) {
  return (
    <View
      role="button"
      accessibilityLabel={`Remove filter: ${props.label}`}
      testID={props.testID}
      class="max-w-full flex-row items-center gap-1 rounded-(--radius-control) bg-surface2 px-2 py-[2px] active:opacity-70"
      onPress={props.onClear}
    >
      <UiText size="sm" color="foreground-muted" numberOfLines={1} class="shrink">
        {props.label}
      </UiText>
      <Icon name="x" size={12} color="foreground-muted" />
    </View>
  );
}

/**
 * A host that failed while others answered. Without this the list silently under-reports, and
 * under a query "No sessions match" becomes a claim the app has no basis for.
 */
export function SessionHostErrorsBanner(props: { errors: readonly HistoryHostError[]; onRetry: () => void }) {
  return (
    <View class="px-3 md:px-6 pt-3">
      <View class="gap-1 rounded-(--radius-legacy-8) border border-border p-3" testID="sessions-host-errors">
        <Each of={props.errors} key={(error) => error.serverId}>
          {(error) => (
            <UiText size="sm" color="palette-red-300">
              {`${error().serverName}: ${error().message}`}
            </UiText>
          )}
        </Each>
        <If when={props.errors.some((error) => error.retry)}>
          <Button variant="outline" size="sm" class="self-start" onPress={props.onRetry}>
            Retry
          </Button>
        </If>
      </View>
    </View>
  );
}
