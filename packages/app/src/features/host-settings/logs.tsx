// Settings › Logs: every warning
// and error the hosts' daemons kept (apps no longer send their own); level and host
// filters; Refresh, Copy all and Clear shown; per host Clear; per problem details, Copy and Delete. Over
// `hostLogs(host)` for every saved host.
import { cleanup, Clipboard, effect, List, signal, View, type JSX } from "nsh";
import { formatProblemAsText, type ProblemEntry } from "@hoorse/protocol/problem-log";
import { useCore, type HostStore } from "../../core";
import {
  clearProblems,
  clearTargets,
  describeOccurrences,
  describeRetention,
  filterEntries,
  formatDateTime,
  formatGroupsAsText,
  hostLogs,
  hostProblemGroup,
  retainWhileMounted,
  sourceShowsHost,
  type ClearTarget,
  type HostLogs,
  type LevelFilter,
  type ProblemGroup,
  type SourceFilter,
} from "../../core/ext";
import { hostLabel, sortedHosts } from "../hosts/model";
import { SettingsInfoTip } from "../hosts/pages";
import {
  Alert,
  Button,
  confirmDialog,
  Icon,
  Pressable,
  ScrollArea,
  SegmentedControl,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  StatusBadge,
  UiText,
} from "../../ui";
import { errorMessage } from "./shared";

const LEVEL_OPTIONS = [
  { value: "all" as const, label: "All", testID: "logs-level-all" },
  { value: "error" as const, label: "Errors", testID: "logs-level-error" },
  { value: "warn" as const, label: "Warnings", testID: "logs-level-warn" },
];
const COPIED_LABEL_MS = 2_000;

/** The key the page names a host by: its daemon serverId once known, else the saved id. */
function hostKey(host: HostStore): string {
  return host.serverId() ?? host.id;
}

export function LogsPage() {
  const core = useCore();
  const hosts = () => sortedHosts(core);
  return <LogsSection hosts={hosts()} />;
}

/** Settings › Logs: every warning and error the hosts' daemons kept. */
function LogsSection(props: { hosts: readonly HostStore[] }) {
  const level = signal<LevelFilter>("all");
  const source = signal<SourceFilter>("all");
  const actionError = signal<string | null>(null);
  const copied = signal(false);
  const refreshing = signal(false);
  const clearing = signal(false);
  // Times read as of opening the page; Refresh rereads the logs, not the clock's rendering.
  const now = new Date();
  const logsOf = (host: HostStore) => hostLogs(host);
  // useHostsLogs: every host's log is read while the page shows, filtered out or not.
  effect(() => {
    const releases = props.hosts.map((host) => logsOf(host).retain());
    cleanup(() => releases.forEach((release) => release()));
  });
  const shownHosts = () => props.hosts.filter((host) => sourceShowsHost(source(), hostKey(host)));
  const groupFor = (host: HostStore): ProblemGroup | null => {
    const data = logsOf(host).state().data;
    if (!data) return null;
    return hostProblemGroup({ serverId: hostKey(host), hostLabel: hostLabel(host), listing: data });
  };
  // Copy and Clear act on what the page shows.
  const shownGroups = (): ProblemGroup[] =>
    shownHosts().flatMap((host) => {
      const group = groupFor(host);
      return group ? [{ ...group, entries: filterEntries(group.entries, level()) }] : [];
    });
  const resolve = (serverId: string) => {
    const host = props.hosts.find((candidate) => hostKey(candidate) === serverId);
    return host ? { logs: logsOf(host), label: hostLabel(host) } : undefined;
  };
  const copyAll = async () => {
    actionError.set(null);
    copied.set(false);
    try {
      await Clipboard.writeText(formatGroupsAsText(shownGroups()));
      copied.set(true);
      setTimeout(() => copied.set(false), COPIED_LABEL_MS);
    } catch (error) {
      actionError.set(`Unable to copy: ${errorMessage(error)}`);
    }
  };
  const targets = () =>
    clearTargets(
      shownHosts().map((host) => ({ serverId: hostKey(host), group: logsOf(host).fresh() ? groupFor(host) : null })),
      level(),
    );
  const skipped = () =>
    shownHosts().flatMap((host) => {
      const logs = logsOf(host);
      if (logs.fresh()) return [];
      const state = logs.state();
      let reason = state.data ? "logs are refreshing" : "logs are loading";
      if (!host.connected()) reason = "offline";
      else if (state.phase === "error") reason = "last read failed";
      return [`${hostLabel(host)} (${reason})`];
    });
  const clearAll = async () => {
    const shown = targets();
    if (!shown.length) return;
    const confirmed = await confirmDialog({
      title: "Clear logs",
      message: `${describeClearTargets(shown, props.hosts)}${skipped().length ? ` Skipped: ${skipped().join(", ")}.` : ""}`,
      confirmLabel: "Clear",
      destructive: true,
    });
    if (!confirmed) return;
    actionError.set(null);
    clearing.set(true);
    try {
      await clearProblems(shown, resolve);
    } catch (error) {
      actionError.set(`Unable to clear: ${errorMessage(error)}`);
    } finally {
      clearing.set(false);
    }
  };
  const refreshAll = async () => {
    actionError.set(null);
    refreshing.set(true);
    try {
      const connected = shownHosts().filter((host) => host.connected());
      const results = await Promise.allSettled(connected.map((host) => logsOf(host).reload()));
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw (failed as PromiseRejectedResult).reason;
    } catch (error) {
      actionError.set(`Unable to refresh: ${errorMessage(error)}`);
    } finally {
      refreshing.set(false);
    }
  };
  const sourceOptions = (): { value: SourceFilter; label: string }[] => [
    { value: "all", label: "All hosts" },
    ...props.hosts.map((host) => ({ value: `host:${hostKey(host)}` as const, label: hostLabel(host) })),
  ];
  return (
    <View testID="logs-section">
      <SettingsSection
        title="Logs"
        info={
          <SettingsInfoTip
            title="Logs"
            info={`Every warning and error your hosts' daemons kept, with stack traces. ${describeRetention()} Passwords, tokens and keys are removed before anything is saved.`}
          />
        }
      >
        <SettingsCard>
          <SettingsRow label="Level">
            <SegmentedControl options={LEVEL_OPTIONS} value={level()} onChange={(value) => level.set(value)} testID="logs-level" />
          </SettingsRow>
          <SettingsSelect<SourceFilter>
            label="Source"
            value={source()}
            options={sourceOptions()}
            onChange={(value) => source.set(value)}
            testID="logs-source"
          />
          <SettingsRow label="Shown problems" error={actionError()}>
            <View class="flex-row flex-wrap gap-2">
              <Button variant="outline" size="sm" onPress={() => void refreshAll()} disabled={refreshing()} testID="logs-refresh">
                {refreshing() ? "Refreshing..." : "Refresh"}
              </Button>
              <Button variant="outline" size="sm" onPress={() => void copyAll()} testID="logs-copy-all">
                {copied() ? "Copied" : "Copy all"}
              </Button>
              <Button variant="outline" size="sm" onPress={() => void clearAll()} disabled={clearing() || targets().length === 0} testID="logs-clear-all">
                {clearing() ? "Clearing..." : "Clear shown"}
              </Button>
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <Each of={shownHosts()} key={(host) => host.id}>
        {(host) => <HostProblems host={host()} group={groupFor(host())} level={level()} now={now} />}
      </Each>
    </View>
  );
}

function describeClearTargets(targets: readonly ClearTarget[], hosts: readonly HostStore[]) {
  const names = targets.map((target) => {
    const host = hosts.find((candidate) => hostKey(candidate) === target.serverId);
    return host ? hostLabel(host) : target.serverId;
  });
  const places = [...new Set(names)].join(", ");
  return `Every shown problem on ${places || "the shown sources"} is deleted. This can't be undone.`;
}

function HostProblems(props: { host: HostStore; group: ProblemGroup | null; level: LevelFilter; now: Date }) {
  const logs = retainWhileMounted(hostLogs(props.host));
  const testID = () => `logs-host-${hostKey(props.host)}`;
  const retrying = signal(false);
  const notice = (): JSX.Element | null => {
    const state = logs.state();
    if (!props.host.connected())
      return (
        <Notice
          text={props.group ? "Host offline. Showing the last loaded logs; reconnect to refresh or clear them." : "Connect to this host to see its logs"}
        />
      );
    if (state.phase === "error")
      return (
        <Notice
          text={props.group ? "Unable to refresh. Showing the last loaded logs (read-only)." : "Unable to read this host's logs"}
          error={errorMessage(state.error)}
          onRetry={() => {
            retrying.set(true);
            void logs.refresh().finally(() => retrying.set(false));
          }}
          retrying={retrying()}
          retryLabel={`Retry reading ${hostLabel(props.host)} logs`}
        />
      );
    if (!props.group) return <Notice text="Loading..." />;
    return null;
  };
  return (
    <View testID={testID()}>
      <If when={notice()}>
        <SettingsSection title={hostLabel(props.host)}>{notice()}</SettingsSection>
      </If>
      <If when={props.group}>
        {(group) => <ProblemGroupSection logs={logs} group={group()} level={props.level} now={props.now} />}
      </If>
    </View>
  );
}

/** One host's daemon log, with Clear for it alone. */
function ProblemGroupSection(props: { logs: HostLogs; group: ProblemGroup; level: LevelFilter; now: Date }) {
  const error = signal<string | null>(null);
  const clearing = signal(false);
  // Open problems by id: a List's cells are reused, so a row's own state would follow the cell.
  const expandedIds = signal<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    const next = new Set(expandedIds());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expandedIds.set(next);
  };
  const entries = () => filterEntries(props.group.entries, props.level);
  const fresh = () => props.logs.fresh();
  const clearGroup = async () => {
    const confirmed = await confirmDialog({
      title: "Clear log",
      message: `Every shown problem in ${props.group.title} is deleted. This can't be undone.`,
      confirmLabel: "Clear",
      destructive: true,
    });
    if (!confirmed) return;
    error.set(null);
    clearing.set(true);
    try {
      for (const target of clearTargets([{ serverId: props.group.serverId, group: props.group }], props.level))
        await props.logs.clear(target);
    } catch (cause) {
      error.set(`Unable to clear: ${errorMessage(cause)}`);
    } finally {
      clearing.set(false);
    }
  };
  const trailing = () =>
    props.group.entries.length > 0 ? (
      <Button
        variant="ghost"
        size="sm"
        onPress={() => void clearGroup()}
        disabled={clearing() || !fresh() || entries().length === 0}
        testID={`logs-group-${props.group.key}-clear`}
      >
        Clear
      </Button>
    ) : undefined;
  return (
    <SettingsSection title={props.group.title} testID={`logs-group-${props.group.key}`} trailing={trailing()}>
      <If when={error()}>
        <UiText size="sm" color="status-danger-text" class="mt-1">
          {error() ?? ""}
        </UiText>
      </If>
      <If when={props.group.refused > 0}>
        <FullNotice refused={props.group.refused} />
      </If>
      <If
        when={entries().length > 0}
        else={<Notice text={props.group.entries.length ? "No problems match this level" : "No problems kept"} testID={`logs-group-${props.group.key}-empty`} />}
      >
        <SettingsCard>
          <List viewport="parent" each={entries()} keyExtractor={(entry) => entry.id} estimatedItemSize={76}>
            {(entry, index) => (
              <ProblemRow
                entry={entry()}
                first={index() === 0}
                now={props.now}
                canDelete={fresh()}
                expanded={expandedIds().has(entry().id)}
                onToggle={() => toggle(entry().id)}
                onDelete={(problem) => props.logs.delete([problem.id])}
              />
            )}
          </List>
        </SettingsCard>
      </If>
    </SettingsSection>
  );
}

function FullNotice(props: { refused: number }) {
  return (
    <Alert
      variant="warning"
      title="This host's log is full"
      description={`${props.refused} new ${props.refused === 1 ? "problem wasn't" : "problems weren't"} saved. Delete or clear entries to keep new ones.`}
    />
  );
}

function Notice(props: { text: string; error?: string; testID?: string; onRetry?: () => void; retrying?: boolean; retryLabel?: string }) {
  return (
    <SettingsCard testID={props.testID}>
      <View class="items-center gap-2 p-4">
        <UiText size="base" color="foreground-muted">
          {props.text}
        </UiText>
        <If when={props.error}>
          <UiText size="sm" color="status-danger-text" class="mt-1">
            {props.error ?? ""}
          </UiText>
        </If>
        <If when={props.onRetry}>
          <Button variant="outline" size="sm" onPress={() => props.onRetry?.()} disabled={props.retrying} accessibilityLabel={props.retryLabel}>
            {props.retrying ? "Retrying..." : "Retry"}
          </Button>
        </If>
      </View>
    </SettingsCard>
  );
}

// ---- problem row -----------------------------------------------------------------------------

/** One kept problem: level, message and counts; pressing it shows the stack and contexts. */
function ProblemRow(props: {
  entry: ProblemEntry;
  first: boolean;
  now: Date;
  canDelete: boolean;
  expanded: boolean;
  onToggle: () => void;
  onDelete: (entry: ProblemEntry) => Promise<void>;
}) {
  return (
    <View class={props.first ? undefined : "border-t border-border"} testID={`problem-row-${props.entry.id}`}>
      <Pressable
        expanded={props.expanded}
        accessibilityLabel={props.entry.message}
        onPress={props.onToggle}
        highlight="surface2"
        class="flex-row items-start gap-3 p-4"
        testID="problem-toggle"
      >
        <StatusBadge label={props.entry.level === "error" ? "Error" : "Warning"} variant={props.entry.level === "error" ? "error" : "warning"} />
        <View class="min-w-0 flex-1">
          <UiText size="base" numberOfLines={props.expanded ? undefined : 2}>
            {props.entry.message}
          </UiText>
          <UiText size="sm" color="foreground-muted" class="mt-1">
            {describeOccurrences(props.entry, props.now)}
          </UiText>
        </View>
        <Icon name={props.expanded ? "chevron-down" : "chevron-right"} size={16} color="foreground-muted" />
      </Pressable>
      <Each of={props.expanded ? [props.entry.id] : []}>
        {() => <ProblemDetails entry={props.entry} canDelete={props.canDelete} onDelete={props.onDelete} />}
      </Each>
    </View>
  );
}

function CodeSurface(props: { text: string; testID: string }) {
  return (
    <View class="overflow-hidden rounded-(--radius-legacy-8) border border-border-over-page bg-surface1" testID={props.testID}>
      <ScrollArea class="max-h-[280px] shrink" contentClass="px-4 py-3">
        <ScrollArea horizontal>
          <UiText size="code" mono selectable leading="code">
            {props.text}
          </UiText>
        </ScrollArea>
      </ScrollArea>
    </View>
  );
}

function formatContext(context: ProblemEntry["contexts"][number]): string {
  const lines = [formatDateTime(new Date(context.at), true)];
  if (context.message) lines.push(context.message);
  for (const [key, value] of Object.entries(context.fields)) lines.push(`${key}: ${value}`);
  return lines.join("\n");
}

function ProblemDetails(props: { entry: ProblemEntry; canDelete: boolean; onDelete: (entry: ProblemEntry) => Promise<void> }) {
  const copied = signal(false);
  const deleting = signal(false);
  const error = signal<string | null>(null);
  const contexts = [...props.entry.contexts].reverse();
  const check = contexts.find((context) => context.fields.check)?.fields.check;
  const copy = async () => {
    error.set(null);
    copied.set(false);
    try {
      await Clipboard.writeText(formatProblemAsText(props.entry));
      copied.set(true);
      setTimeout(() => copied.set(false), COPIED_LABEL_MS);
    } catch (cause) {
      error.set(`Unable to copy: ${errorMessage(cause)}`);
    }
  };
  const remove = async () => {
    error.set(null);
    deleting.set(true);
    try {
      await props.onDelete(props.entry);
    } catch (cause) {
      error.set(`Unable to delete: ${errorMessage(cause)}`);
      deleting.set(false);
    }
  };
  return (
    <View class="gap-3 px-4 pb-4" testID="problem-details">
      <UiText size="sm" color="foreground-muted" class="mt-1">{`Source: ${props.entry.source}`}</UiText>
      <If when={check}>
        <UiText size="sm" color="foreground-muted" class="mt-1" testID="problem-check">
          {String(check ?? "")}
        </UiText>
      </If>
      <If
        when={props.entry.stack}
        else={
          <UiText size="sm" color="foreground-muted" class="mt-1">
            No stack trace was recorded
          </UiText>
        }
      >
        <CodeSurface text={props.entry.stack ?? ""} testID="problem-stack" />
      </If>
      <If when={contexts.length > 0}>
        <CodeSurface text={contexts.map(formatContext).join("\n\n")} testID="problem-contexts" />
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Button variant="outline" size="sm" onPress={() => void copy()} testID="problem-copy">
          {copied() ? "Copied" : "Copy"}
        </Button>
        <Button variant="outline" size="sm" onPress={() => void remove()} disabled={deleting() || !props.canDelete} testID="problem-delete">
          {deleting() ? "Deleting..." : "Delete"}
        </Button>
      </View>
      <If when={error()}>
        <UiText size="sm" color="status-danger-text" class="mt-1">
          {error() ?? ""}
        </UiText>
      </If>
    </View>
  );
}