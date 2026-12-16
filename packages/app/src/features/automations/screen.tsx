// The Automations screen: MenuHeader
// "Automations"; the toolbar (wrap, gap 8, padding 12×24): the host filter (2+ hosts), Active / Done
// (SegmentedControl sm), then Refresh (ghost sm) at the end; "Created by this session" scope row; the
// list (padding 0×24, 24 below, gap 12) with the action error, host errors, the rows card
// (settingsStyles.card) or the spinner / empty state; and the details sheet. Agents create automations
// through their tools; the app lists, runs and manages them.
// The route carries the list's first filter (`status`) and the creating session (`sessionId`); moving
// to another host or scope replaces the route and keeps the filter.
import { effect, signal, untracked, View } from "nsh";
import { MenuHeader, navigate, whileAppDataActive, type Route } from "../../app";
import { useCore, type SessionInfo } from "../../core";
import { isAutomationsDisabled } from "../../core/ext";
import { ALL_HOSTS, BookTextProvider, Button, HostFilter, Icon, ScrollArea, SegmentedControl, Spinner, UiText } from "../../ui";
import { hostLabel } from "../hosts";
import { AutomationDetail } from "./detail";
import {
  automationHost,
  automationList,
  errorText,
  refreshLists,
  retainLists,
  type AutomationHost,
  type AutomationRow,
  type StatusFilter,
} from "./model";
import { AutomationListRow } from "./row";

const STATUSES = [
  { value: "runnable" as const, label: "Active", testID: "automations-filter-active" },
  { value: "ended" as const, label: "Done", testID: "automations-filter-ended" },
];

// Agents create automations through their tools; the app lists, runs and manages them.
interface Sheet {
  kind: "detail";
  row: AutomationRow;
}

export interface AutomationsScreenProps {
  /** `/h/[serverId]/automations`: one host; otherwise every host with a filter. */
  serverId?: string;
  /** Only the automations this session created (the route's `sessionId`). */
  sessionID?: string;
  /** The list's first filter (the route's `status`; Active when absent). */
  initialStatus?: StatusFilter;
}

// The press slop that caps two neighbours' shared 8 pt gap in the wrapped toolbar (C3): each takes half, so both are 42 on touch.
export const REFRESH_HIT_SLOP = { top: 4, bottom: 6 } as const;
export const AUTOMATIONS_FILTER_HIT_SLOP = { top: 6, bottom: 4 } as const;

export function AutomationsScreen(props: AutomationsScreenProps) {
  const core = useCore();
  const filter = signal<StatusFilter>(untracked(() => props.initialStatus) ?? "runnable");
  const hostFilter = signal(ALL_HOSTS);
  const sessionID = () => props.sessionID;
  const hosts = () => core.hosts().map(automationHost);
  const selected = () =>
    props.serverId ?? (core.hosts().some((host) => host.id === hostFilter()) ? hostFilter() : ALL_HOSTS);
  const listStores = () => {
    const id = selected();
    return id === ALL_HOSTS ? core.hosts() : core.hosts().filter((host) => host.id === id);
  };
  const listHosts = () => listStores().map(automationHost);
  // The lists read while the screen shows and the app is seen (useAutomationList's `enabled: active`),
  // and read again when the app comes back (its refetch as `active` turns true).
  effect(() => {
    const stores = listStores();
    const session = sessionID();
    let resumed = false;
    whileAppDataActive(() => {
      const release = retainLists(stores, session);
      if (resumed) void refreshLists(stores, session);
      resumed = true;
      return release;
    });
  });
  const view = () => automationList(listHosts(), sessionID());
  const shown = () =>
    view()
      .rows.filter(({ automation }) => (filter() === "ended") === (automation.status === "done"))
      .sort((a, b) => b.automation.time.created - a.automation.time.created);
  const actionError = signal<Error | null>(null);
  const sheet = signal<Sheet | null>(null);
  const sheetOpen = signal(false);
  /** What runs once the closing sheet has gone (run by `dismissSheet`). */
  let afterDismiss: (() => void) | null = null;
  const closeSheet = () => sheetOpen.set(false);
  // The sheet's exit finished (its Dialog's onDismiss): drop it, then do what waited for it.
  const dismissSheet = () => {
    const next = afterDismiss;
    afterDismiss = null;
    sheet.set(null);
    next?.();
  };
  const openSheet = (next: Sheet) => {
    sheet.set(next);
    sheetOpen.set(true);
  };
  const chooseHost = (id: string) => {
    if (!props.serverId) hostFilter.set(id);
    else if (id === ALL_HOSTS) navigate({ kind: "automations", status: filter() }, { replace: true });
    else if (id !== props.serverId) navigate({ kind: "host-automations", hostId: id, status: filter() }, { replace: true });
  };
  const navigateTo = (host: AutomationHost, session: SessionInfo) => {
    // An archived session opens read-only on its archived route (buildArchivedSessionRoute).
    const target: Route = session.time.archived
      ? { kind: "session", hostId: host.serverId, sessionId: session.id, archived: true }
      : { kind: "session", hostId: host.serverId, sessionId: session.id };
    afterDismiss = () => navigate(target);
    closeSheet();
  };
  return (
    <BookTextProvider>
    <View class="flex-1 bg-surface0" testID="automations-screen">
      <MenuHeader title="Automations" />
      <Toolbar
        hosts={hosts()}
        selected={selected()}
        listHosts={listHosts()}
        filter={filter()}
        onSelectHost={chooseHost}
        onFilter={(next) => filter.set(next)}
        onRefresh={() => void refreshLists(listStores(), sessionID())}
      />
      <If when={props.serverId && sessionID()}>
        <View class="flex-row flex-wrap items-center gap-2 px-3 md:px-6" testID="automations-scope">
          <UiText size="sm" color="foreground-muted">
            Created by this session
          </UiText>
          <Button
            size="sm"
            variant="ghost"
            testID="automations-show-all"
            onPress={() => navigate({ kind: "host-automations", hostId: props.serverId!, status: filter() }, { replace: true })}
          >
            Show all on this host
          </Button>
        </View>
      </If>
      <AutomationList
        rows={shown()}
        hostErrors={view().hostErrors}
        loadState={view().loadState}
        filter={filter()}
        showHost={selected() === ALL_HOSTS && core.hosts().length > 1}
        openDetail={(row) => openSheet({ kind: "detail", row })}
        error={actionError()}
        setError={(error) => actionError.set(error)}
      />
      <If when={sheet()?.kind === "detail" ? sheet() : null}>
        {(detail) => (
          <AutomationDetail
            row={detailRow(detail().row, hosts())}
            open={sheetOpen()}
            onClose={closeSheet}
            onDismiss={dismissSheet}
            onSession={navigateTo}
          />
        )}
      </If>
    </View>
    </BookTextProvider>
  );
}

/** The row with its host's current state (offline once the host is gone). */
function detailRow(row: AutomationRow, hosts: readonly AutomationHost[]): AutomationRow {
  const host = hosts.find((candidate) => candidate.serverId === row.host.serverId);
  return { ...row, host: host ?? { ...row.host, connected: false } };
}

function Toolbar(props: {
  hosts: readonly AutomationHost[];
  selected: string;
  listHosts: readonly AutomationHost[];
  filter: StatusFilter;
  onSelectHost: (id: string) => void;
  onFilter: (status: StatusFilter) => void;
  onRefresh: () => void;
}) {
  return (
    <View class="flex-row flex-wrap items-center gap-2 px-3 py-3 md:px-6" testID="automations-toolbar">
      <If when={props.hosts.length > 1}>
        <HostFilter
          hosts={props.hosts.map((host) => host.store)}
          label={hostLabel}
          selectedHost={props.selected}
          onSelectHost={props.onSelectHost}
          retryOnOpen
          triggerTestID="automations-host-filter-trigger"
          // Refresh sits 8 pt under the wrapped filter: each takes half the gap (C3), so the filter is 42 on touch.
          hitSlop={AUTOMATIONS_FILTER_HIT_SLOP}
          testID="automations-host-filter"
        />
      </If>
      <SegmentedControl size="sm" value={props.filter} onChange={props.onFilter} options={STATUSES} testID="automations-filter" />
      <View class="ml-auto flex-row flex-wrap gap-1">
        <Button
          size="sm"
          variant="ghost"
          leftIcon="refresh-cw"
          disabled={!props.listHosts.some((host) => host.connected)}
          testID="automations-refresh"
          // The wrapped host filter sits 8 pt above: each side takes half of the gap (C3), so Refresh reaches 42 on touch.
          hitSlop={REFRESH_HIT_SLOP}
          onPress={props.onRefresh}
        >
          Refresh
        </Button>
      </View>
    </View>
  );
}

function AutomationList(props: {
  rows: readonly AutomationRow[];
  hostErrors: readonly { host: AutomationHost; error: unknown }[];
  loadState: "ready" | "loading" | "offline" | "error" | "empty";
  filter: StatusFilter;
  showHost: boolean;
  openDetail: (row: AutomationRow) => void;
  error: Error | null;
  setError: (error: Error | null) => void;
}) {
  const content = () => {
    if (props.rows.length)
      return (
        <View class="overflow-hidden rounded-(--radius-legacy-8) border border-border-over-page bg-surface1" testID="automations-card">
          <Each of={props.rows as AutomationRow[]} key={(row) => `${row.host.serverId}:${row.automation.id}`}>
            {(row, index) => (
              <AutomationListRow
                row={row()}
                showHost={props.showHost}
                first={index() === 0}
                onOpen={() => props.openDetail(row())}
                onError={props.setError}
              />
            )}
          </Each>
        </View>
      );
    if (props.loadState === "loading")
      return (
        <View class="flex-1 items-center justify-center gap-2 p-4" testID="automations-loading">
          <Spinner size="large" color="foreground-muted" />
        </View>
      );
    if (props.loadState !== "error") return <EmptyList offline={props.loadState === "offline"} filter={props.filter} />;
    return null;
  };
  return (
    <ScrollArea class="flex-1" contentClass="grow gap-3 px-3 pb-6 md:px-6" testID="automations-list">
      <If when={props.error}>
        <View role="alert">
          <UiText size="sm" color="destructive-text" testID="automations-action-error">
            {props.error?.message ?? ""}
          </UiText>
        </View>
      </If>
      <If when={props.hostErrors.length > 0}>
        <View class="gap-2 py-2" testID="automations-host-errors">
          <Each of={props.hostErrors as { host: AutomationHost; error: unknown }[]} key={(entry) => entry.host.serverId}>
            {(entry) => (
              <View role="alert">
                <UiText size="sm" color={isAutomationsDisabled(entry().error) ? "foreground-muted" : "destructive-text"}>
                  {`${entry().host.serverName}: ${errorText(entry().error, "Unable to load automations")}`}
                </UiText>
              </View>
            )}
          </Each>
        </View>
      </If>
      {content()}
    </ScrollArea>
  );
}

function EmptyList(props: { offline: boolean; filter: StatusFilter }) {
  const title = () => {
    if (props.offline) return "Host offline";
    return props.filter === "ended" ? "No completed automations" : "No active automations";
  };
  return (
    <View class="flex-1 items-center justify-center gap-2 p-4" testID="automations-empty">
      <Icon name="calendar-clock" size={24} color="foreground-muted" />
      <UiText size="base" weight="semibold">
        {title()}
      </UiText>
      <If when={!props.offline && props.filter === "runnable"}>
        <UiText size="sm" color="foreground-muted">
          Ask an agent to send a prompt or run Code Mode on a timer.
        </UiText>
      </If>
    </View>
  );
}
