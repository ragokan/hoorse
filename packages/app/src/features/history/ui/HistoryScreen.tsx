// The History screen: the search field and
// host filter, the filter menus, the summary, the selection bar and report, host errors, and the
// list or its loading / empty state. Cmd+A selects everything the filters match and Escape clears the
// selection, both while History owns the focus (`watchHistoryFocus`): the focus is
// anywhere in the screen (a text field keeps its own Cmd+A), and a click on its empty space gives it back.
import { cleanup, computed, effect, keymap, signal, untracked, View } from "nsh";
import {
  createFocusRegion,
  FocusRegionView,
  type FocusRegion,
  isCompact,
  MenuHeader,
  mobilePanel,
  navigate,
  overlayOwnsKey,
  registerAction,
} from "../../../app";
import { useCore } from "../../../core";
import { ALL_HOSTS, BookTextProvider, Button, HostFilter, SearchField, Spinner, UiText } from "../../../ui";
import { hostLabel } from "../../hosts";
import { coreBulkHost, createHistoryBulk } from "../bulk";
import { activeHistoryFilters, DEFAULT_HISTORY_FILTERS, historyFilters, setHistoryFilters } from "../logic/filters";
import { keepFocus } from "../logic/keep-focus";
import { sessionRowKey } from "../../sidebar/logic";
import { createHistorySelection } from "../logic/selection";
import { createHistoryModel } from "../model";
import { createHistoryRowScope } from "../row-actions";
import { HistoryBulkBar, HistoryBulkReport } from "./bulk-bar";
import { HistoryAgeFilter, HistoryFolderFilter, HistorySubagentsFilter } from "./filters";
import { HistorySummary, SessionHostErrorsBanner } from "./parts";
import { AgentList } from "./rows";

/** An empty list means something different once a query is narrowing it. */
export function resolveEmptyText(input: { isSearching: boolean; isAllHosts: boolean; concealed: boolean }): string {
  if (input.isSearching) return "No sessions match";
  if (input.concealed) return "Only subagents. Show them with the Subagents filter.";
  if (input.isAllHosts) return "No archived sessions";
  return "No archived sessions for this host";
}

export function HistoryScreen() {
  const core = useCore();
  const selectedHost = signal(ALL_HOSTS);
  const searchInput = signal("");
  const hostId = () => (core.hosts().some((host) => host.id === selectedHost()) ? selectedHost() : ALL_HOSTS);
  const search = () => searchInput().trim();
  const model = createHistoryModel({ core, hostId, search, filters: historyFilters });
  const agents = () => model.nodes();
  const activeFilters = () => activeHistoryFilters(historyFilters(), (key) => model.folders().find((folder) => folder.value === key)?.label);
  const isFiltered = () => activeFilters().length > 0;
  const isSearching = () => search().length > 0;
  const orderedKeys = computed(() => agents().map(sessionRowKey));
  const selection = createHistorySelection(orderedKeys);
  const selectedNodes = computed(() => agents().filter((node) => selection.selected().has(sessionRowKey(node))));
  const bulk = createHistoryBulk({ selectedNodes, selection, host: coreBulkHost(core) });
  // Select all reaches the sessions the filters match, painted or not, so it waits for a host that
  // has not yet read its catalog and for an archive that has not arrived.
  const canSelectAll = () => model.loadingHosts() === 0 && !model.loadingArchive() && agents().length > 0;

  // History's focus (`watchHistoryFocus` over the screen): the region is the whole screen. It takes the focus
  // on mount when nothing holds it (`focusHistoryList`); a row's press and a click on empty space focus it
  // (macOS clicks leave the focus where it was; on the web they blur a field), and a bulk action or a row's
  // Delete hands it to the region before the buttons swap out for a confirmation (`HistoryFocus.keep`).
  const list = createFocusRegion();
  // A compact sidebar drawer covers History without taking its focus: its keys stand down meanwhile.
  const drawerCovers = () => isCompact() && mobilePanel().target === "agent-list";
  // `keep`: hand the focus to the list only when a pressed control holds it
  // (a bulk button, a row's Delete, the error alert's Retry); focus moved to search meanwhile stays.
  // Called without controls (a row press, empty space), it focuses the list outright.
  // A row's Delete that has not reached its confirmation stops with the screen; the rows' open menu is this screen's.
  const rowScope = createHistoryRowScope();
  cleanup(rowScope.end);
  const keepListFocus = (controls?: readonly FocusRegion[]) => keepFocus(list, controls);
  effect(() =>
    untracked(() =>
      registerAction({
        id: "history.select-all",
        when: () => !drawerCovers() && list.owns() && canSelectAll() && bulk.phase() === null,
        run: () => selection.selectAll(),
      }),
    ),
  );
  // history.clear-selection: the list's too, and it stands down under an overlay that owns Escape
  // (the bulk confirm, a menu).
  effect(() => {
    if (drawerCovers() || !list.owns() || !selection.active() || bulk.phase() || overlayOwnsKey("escape")) return;
    return keymap.bind("escape", () => selection.clear(), { when: "notEditing" });
  });

  const showHostFilter = () => core.hosts().length > 1;
  const showLoadError = () => model.errors().length > 0 && agents().length === 0;
  const emptyText = () =>
    resolveEmptyText({ isSearching: isSearching() || isFiltered(), isAllHosts: hostId() === ALL_HOSTS, concealed: model.concealed() });
  const clearSearch = () => searchInput.set("");
  const back = () => navigate(hostId() === ALL_HOSTS ? { kind: "open-project" } : { kind: "new", hostId: hostId() });

  return (
    <BookTextProvider>
    <View class="flex-1 bg-surface0" testID="history-screen">
      <FocusRegionView region={list} focusOnMount class="min-h-0 flex-1" testID="history-focus-scope">
      <MenuHeader title="History" titleTestID="page-title" />
      {/* A click on the screen's empty space (no control under it) gives History the focus. */}
      <View class="min-h-0 flex-1" focusable={false} onPress={() => keepListFocus()}>
      {/* Filter container horizontal padding: 12 at xs, 24 at md. */}
      <View class="flex-row items-center gap-2 px-3 md:px-6 pt-4">
        <SearchField
          value={searchInput()}
          onChange={(value) => searchInput.set(value)}
          placeholder="Search history"
          clearAccessibilityLabel="Clear search"
          testID="sessions-search-input"
          clearTestID="sessions-search-clear"
        />
        <If when={showHostFilter()}>
          <HostFilter
            hosts={core.hosts()}
            label={hostLabel}
            selectedHost={hostId()}
            onSelectHost={(id) => selectedHost.set(id)}
            testID="sessions-host-filter"
            triggerTestID="sessions-host-filter-trigger"
            // The host picker retries offline hosts as it opens (retryOfflineHosts("hosts_view")).
            retryOnOpen
          />
        </If>
      </View>
      <View class="flex-row flex-wrap items-center gap-2 px-3 md:px-6 pt-2">
        <HistoryAgeFilter />
        <HistoryFolderFilter folders={model.folders()} />
        <HistorySubagentsFilter />
        <If when={isFiltered()}>
          <Button variant="ghost" size="sm" testID="sessions-clear-filters" onPress={() => setHistoryFilters(DEFAULT_HISTORY_FILTERS)}>
            Clear filters
          </Button>
        </If>
      </View>
      {/* Takes focus as History opens, so Select all works without a click. */}
      <View class="min-h-0 flex-1" testID="history-selection-scope">
        <HistorySummary
          count={agents().length}
          total={model.total()}
          filters={activeFilters()}
          search={search()}
          onClearSearch={clearSearch}
          loadingHosts={model.loadingHosts()}
          loadingArchive={model.loadingArchive()}
        />
        <If when={selection.active()}>
          <HistoryBulkBar
            selected={selectedNodes()}
            matching={agents().length}
            canSelectAll={canSelectAll()}
            onSelectAll={selection.selectAll}
            onClear={selection.clear}
            bulk={bulk}
            onKeepFocus={keepListFocus}
          />
        </If>
        {/* Outcome feedback outlives the selection: an action that skips everything clears it. */}
        <HistoryBulkReport bulk={bulk} />
        <If when={model.errors().length > 0}>
          <SessionHostErrorsBanner errors={model.errors()} onRetry={model.retry} />
        </If>
        <If when={model.isLoading()}>
          <View class="flex-1 items-center justify-center" testID="sessions-status">
            <Spinner size="large" color="foreground-muted" />
          </View>
        </If>
        {/* With no sessions to show, the banner above is the whole message. */}
        <If when={!model.isLoading() && !showLoadError() && agents().length === 0}>
          <View class="flex-1 items-center justify-center gap-6 p-6" testID="sessions-empty">
            <UiText size="base" color="foreground-muted">
              {emptyText()}
            </UiText>
            <If
              when={isSearching()}
              else={
                <Button variant="ghost" leftIcon="chevron-left" onPress={back}>
                  Back
                </Button>
              }
            >
              <Button variant="ghost" onPress={clearSearch}>
                Clear search
              </Button>
            </If>
          </View>
        </If>
        <If when={!model.isLoading() && !showLoadError() && agents().length > 0}>
          <AgentList
            core={core}
            model={model}
            agents={agents()}
            search={isSearching() ? search() : undefined}
            selection={selection}
            scope={rowScope}
            onRowPress={keepListFocus}
          />
        </If>
      </View>
      </View>
      </FocusRegionView>
    </View>
    </BookTextProvider>
  );
}
