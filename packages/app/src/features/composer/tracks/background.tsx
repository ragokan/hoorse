// The background work pill: "N background task(s)" with the running mark, N being what still runs, or "Background work"
// once nothing does; a row per job with its title, command, kind and elapsed time, a disclosure for a shell's output (six
// lines, polled each second while it runs), its log path with Copy, Stop and Dismiss. Finished work is kept up to ten.
import { cleanup, Clipboard, computed, effect, type JSX, Scroll, type ScrollRef, signal, Text, untracked, View } from "nsh";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { appDataActive, pollWhileAppDataActive, whileAppDataActive } from "../../../app";
import {
  formatDuration,
  isNotFound,
  LIVE_SHELL_OUTPUT_POLL_MS,
  readLiveShellOutput,
  readShellOutputPage,
  type HostStore,
  type JobInfo,
  type LiveShellOutput,
} from "../../../core";
import { Button, cx, Icon, textSize, UiText } from "../../../ui";
import { ComposerTrackPill, ComposerTrackRow, TrackPanel } from "./bar";
import { ScriptJobDialog } from "./script-dialog";

export interface BackgroundWorkItem {
  id: string;
  kind: string;
  description: string | null;
  command?: string;
  startedAt: string;
  canStop?: boolean;
  stopToken?: string;
  status?: "running" | "completed" | "error" | "cancelled" | "exited" | "timeout" | "killed" | "unknown";
  completedAt?: string;
  exitCode?: number;
  logPath?: string;
  detailError?: string;
  active?: boolean;
  /** A running job's progress as OpenCode reports it (`jobProgress`). */
  progress?: string;
}

export interface BackgroundWorkStop {
  status: "pending" | "error";
  item: BackgroundWorkItem;
  error?: string;
}

const KIND_LABELS: Record<string, string> = { shell: "Shell", subagent: "Subagent", image: "Image render", video: "Video render", codemode: "Script" };
const kindLabel = (kind: string) => KIND_LABELS[kind] ?? "Other work";
const FINISHED_LIMIT = 10;
const FOLLOW_END_SLACK = 24;

export { showHiddenCharacters };
const ALERT_CLASS = cx(textSize.sm, "text-destructive-text");
const firstLine = (text: string) => text.split(/\r?\n/, 1)[0] ?? "";
const finalShell = (status: BackgroundWorkItem["status"]) => status === "exited" || status === "timeout" || status === "killed";

/**
 * A running job's progress as OpenCode's TUI shows it (2.6.0 `jobProgress`): the share done when the
 * job reports one, else the step it names. A video render reports it; other jobs report none.
 */
export function jobProgress(progress: JobInfo["progress"]) {
  if (progress?.progress === undefined) return progress?.message ?? progress?.phase;
  const share = progress.total ? progress.progress / progress.total : progress.progress;
  return `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%`;
}

/** presentation.ts backgroundWorkText. */
export function backgroundWorkText(item: { description: string | null; command?: string }, kind: string) {
  const title = item.description ?? item.command ?? kind;
  return { title, command: item.command && item.command !== title ? item.command : null };
}

/**
 * The work of one session (createHostBackgroundWorkModel): native inventory owns what runs; the
 * view keeps finished items (up to ten) until dismissed and reads each shell's details.
 */
export function createBackgroundWork(host: () => HostStore | undefined, sessionId: string, canStop: boolean) {
  const retained = new Map<string, BackgroundWorkItem>();
  const items = signal<BackgroundWorkItem[]>([]);
  const stops = signal<Record<string, BackgroundWorkStop>>({});
  const inventory = computed(() => host()?.backgroundJobs(sessionId));
  effect(() => {
    const current = inventory();
    // Retaining starts a read and publishes its state. Track demand, not the read it starts.
    if (appDataActive()) return untracked(() => current?.retain());
  });
  const jobs = computed(() => inventory()?.data());
  const phase = () => inventory()?.state().phase;
  // The model's error status: an automatic retry must not
  // remove Retry while the user is reaching for it, so the failure latches until a read lands
  // ready (or an explicit retry clears it below). Rows stay shown stale meanwhile.
  const loadFailed = signal(false);
  effect(() => {
    const current = phase();
    if (current === "error") loadFailed.set(true);
    else if (current === "ready") loadFailed.set(false);
  });
  let stopGeneration = 0;
  let controller: AbortController | undefined;
  // The script whose dialog shows (Open on a Code Mode row). Kept here, not in the row: the panel can close under it.
  const script = signal<{ item: BackgroundWorkItem; open: boolean } | null>(null);

  const project = (jobs: readonly JobInfo[]): BackgroundWorkItem[] => {
    const seen = new Set<string>();
    for (const job of jobs) {
      // A subagent is not a background task: it shows in the
      // subagents track, and launchedSubagents still reads its job, so a waiting parent keeps working.
      if (job.kind === "subagent") continue;
      const id = job.kind === "shell" ? job.shellID : job.id;
      const current = retained.get(id);
      const active = job.status === "running";
      if (!active && !current) continue;
      const shellStatus = job.kind === "shell" ? current?.status : undefined;
      seen.add(id);
      const { started, completed } = job.time;
      retained.set(id, {
        ...current,
        id,
        kind: job.kind,
        description: job.title ?? null,
        command: job.kind === "shell" ? job.command : undefined,
        startedAt: current?.startedAt ?? new Date(started).toISOString(),
        completedAt: current?.completedAt ?? (completed === undefined ? undefined : new Date(completed).toISOString()),
        active,
        status: finalShell(shellStatus) ? shellStatus : job.status,
        canStop: canStop && active && !finalShell(shellStatus),
        stopToken: job.id,
        progress: active ? jobProgress(job.progress) : undefined,
      });
    }
    const finished = [...retained.values()].filter((item) => !seen.has(item.id) || !item.active);
    for (const item of finished) retained.set(item.id, { ...item, active: false, canStop: false });
    for (const item of finished.slice(0, -FINISHED_LIMIT)) retained.delete(item.id);
    return [...retained.values()];
  };

  const enrich = async (current: HostStore, rows: readonly BackgroundWorkItem[], signal: AbortSignal) => {
    const shells = rows.filter((item) => item.kind === "shell");
    if (!shells.length) return;
    const updates = await Promise.all(
      shells.map(async (item) => {
        const running = item.active === true;
        if (item.logPath && !item.detailError && (running ? item.status === "running" : finalShell(item.status))) return item;
        try {
          const data = await current.readShell(sessionId, item.id, signal);
          return {
            ...item,
            status: !running && data.status === "running" ? item.status : data.status,
            startedAt: data.time?.started === undefined ? item.startedAt : new Date(data.time.started).toISOString(),
            completedAt: data.time?.completed === undefined ? undefined : new Date(data.time.completed).toISOString(),
            exitCode: data.exit,
            logPath: data.file,
            canStop: canStop && running && data.status === "running",
            detailError: undefined,
          };
        } catch (error) {
          if (!running && isNotFound(error)) return undefined;
          return { ...item, status: running ? ("running" as const) : ("unknown" as const), canStop: canStop && running, detailError: "Shell details unavailable" };
        }
      }),
    );
    if (signal.aborted) return;
    updates.forEach((item, index) => {
      const id = shells[index]!.id;
      if (!retained.has(id)) return;
      if (item) retained.set(id, item);
      else retained.delete(id);
    });
    items.set([...retained.values()]);
  };

  const reconcile = (current: HostStore | undefined, jobs: readonly JobInfo[]) => {
    controller?.abort();
    const rows = project(jobs);
    items.set(rows);
    if (!current) return;
    controller = new AbortController();
    void enrich(current, rows, controller.signal);
  };

  effect(() => {
    const current = host();
    const listed = jobs();
    if (listed) untracked(() => reconcile(current, listed));
  });
  // A dropped connection can't confirm a stop in flight.
  effect(() => {
    if (host()?.connected()) return;
    untracked(() => {
      stopGeneration++;
      const pending = stops();
      if (Object.keys(pending).length)
        stops.set(Object.fromEntries(Object.entries(pending).map(([token, entry]) => [token, { ...entry, status: "error" as const }])));
    });
  });
  cleanup(() => {
    stopGeneration++;
    controller?.abort();
    retained.clear();
  });

  const refresh = async () => {
    loadFailed.set(false);
    const listed = untracked(jobs);
    await inventory()?.refresh();
    // Retry a failed detail even if the inventory kept the same value.
    if (listed && listed === untracked(jobs)) reconcile(untracked(host), listed);
  };

  return {
    stops,
    phase,
    loadFailed,
    /** backgroundWorkRows: the items, then any whose stop failed after it left the list. */
    rows: (): BackgroundWorkItem[] => {
      const list = items();
      const missing = Object.values(stops()).filter((entry) => !list.some((item) => item.stopToken === entry.item.stopToken));
      return [...list, ...missing.map((entry) => entry.item)];
    },
    live: (item: BackgroundWorkItem) => item.active !== false && items().some((entry) => entry.id === item.id),
    retry: refresh,
    dismissItem(id: string) {
      retained.delete(id);
      items.set(items().filter((item) => item.id !== id));
    },
    dismissStop(token: string) {
      const next = { ...stops() };
      delete next[token];
      stops.set(next);
    },
    async stopItem(item: BackgroundWorkItem) {
      const token = item.stopToken;
      const current = host();
      if (!current?.connected() || phase() !== "ready" || !token || stops()[token]?.status === "pending") return;
      if (!items().some((entry) => entry.stopToken === token && entry.canStop && entry.active !== false)) return;
      const request = stopGeneration;
      stops.set({ ...stops(), [token]: { status: "pending", item } });
      try {
        await current.cancelJob(token);
        if (request !== stopGeneration) return;
        const next = { ...stops() };
        delete next[token];
        stops.set(next);
      } catch (error) {
        if (request === stopGeneration)
          stops.set({ ...stops(), [token]: { status: "error", item, error: error instanceof Error ? error.message : String(error) } });
      }
    },
    sessionDirectory: () => host()?.session(sessionId)?.location.directory,
    host,
    sessionId,
    script,
    openScript(item: BackgroundWorkItem) {
      script.set({ item, open: true });
    },
    closeScript() {
      const shown = script();
      if (shown) script.set({ ...shown, open: false });
    },
    clearScript() {
      script.set(null);
    },
  };
}

export type BackgroundWork = ReturnType<typeof createBackgroundWork>;

const pillLabel = (running: number) => (running === 0 ? "Background work" : running === 1 ? "1 background task" : `${running} background tasks`);

export function BackgroundWorkPill(props: { work: BackgroundWork }) {
  const rows = () => props.work.rows();
  // Finished rows stay in the panel until dismissed and are not counted.
  const running = () => rows().filter(props.work.live).length;
  return (
    <>
      <ScriptJobDialog work={props.work} />
      <If when={rows().length}>
        <ComposerTrackPill
          testID="background-work-pill"
          panelTitle="Background work"
          accessibilityLabel={pillLabel(running())}
          segments={[{ bucket: running() ? "running" : null, text: pillLabel(running()) }]}
        >
          <View testID="background-work-panel">
            <If when={(props.work.phase() === "loading" || props.work.phase() === "disconnected") && !props.work.loadFailed()}>
              <ComposerTrackRow><UiText size="sm" color="foreground-muted">Waiting for background work details</UiText></ComposerTrackRow>
            </If>
            <If when={props.work.phase() === "error" || props.work.loadFailed()}>
              <ComposerTrackRow><UiText size="sm" color="destructive-text" role="alert">Could not load background work</UiText></ComposerTrackRow>
              <ComposerTrackRow onPress={() => void props.work.retry()} closeOnSelect={false}>
                <UiText>Retry</UiText>
              </ComposerTrackRow>
            </If>
            <Each of={rows()} key={(item) => item.stopToken ?? item.id}>
              {(item) => <BackgroundWorkRow work={props.work} item={item()} />}
            </Each>
          </View>
        </ComposerTrackPill>
      </If>
    </>
  );
}

type RowPhase = "stopping" | "running" | "gone";
const PHASE_LABELS: Record<RowPhase, string> = { stopping: "Stopping", running: "Running", gone: "Not running" };

function BackgroundWorkRow(props: { work: BackgroundWork; item: BackgroundWorkItem }) {
  const panel = TrackPanel();
  const expanded = signal(false);
  const kind = () => kindLabel(props.item.kind);
  const text = () => backgroundWorkText(props.item, kind());
  const live = () => props.work.live(props.item);
  const stop = () => props.work.stops()[props.item.stopToken ?? ""];
  const phase = (): RowPhase => (stop()?.status === "pending" ? "stopping" : live() ? "running" : "gone");
  const toggleable = () => props.item.kind === "shell" && (live() || !!props.item.logPath || expanded());
  const disclosure = () => (toggleable() ? (expanded() ? "open" : "closed") : null);
  const summary = () => (
    <RowText
      title={text().title}
      command={text().command}
      kind={kind()}
      startedAt={live() ? props.item.startedAt : null}
      item={props.item}
      stopping={stop()?.status === "pending"}
      disclosure={disclosure()}
    />
  );
  return (
    <View testID={`background-work-${props.item.id}`}>
      <ComposerTrackRow>
        <View class="min-w-0 shrink grow basis-auto">
          <If when={toggleable()} else={<View class="min-w-0">{summary()}</View>}>
            <View
              role="button"
              class="min-w-0 active:bg-surface2"
              accessibilityLabel={`${showHiddenCharacters(text().title)}: ${PHASE_LABELS[phase()]}`}
              accessibilityState={{ expanded: expanded() }}
              testID={`background-work-toggle-${props.item.id}`}
              onPress={() => expanded.set(!expanded())}
            >
              {summary()}
            </View>
          </If>
          <If when={stop()?.status === "error" ? stop() : null}>
            {(failed) => (
              <Text class={ALERT_CLASS} role="alert">
                {failed().error ? `Could not stop: ${failed().error}` : "Could not confirm stop."}
              </Text>
            )}
          </If>
        </View>
        <If when={props.item.kind === "codemode"}>
          <Button
            size="sm"
            variant="ghost"
            accessibilityLabel={`Open ${showHiddenCharacters(firstLine(text().title))}`}
            testID={`background-work-open-${props.item.id}`}
            onPress={() => {
              props.work.openScript(props.item);
              panel?.close();
            }}
          >
            Open
          </Button>
        </If>
        <If when={!!props.item.canStop && live() && props.work.phase() === "ready"}>
          <Button
            size="sm"
            variant="ghost"
            accessibilityLabel={`Stop ${showHiddenCharacters(firstLine(text().title))}`}
            disabled={stop()?.status === "pending"}
            testID={`background-work-stop-${props.item.id}`}
            onPress={() => void props.work.stopItem(props.item)}
          >
            {stop()?.status === "pending" ? "Stopping…" : "Stop"}
          </Button>
        </If>
        <If when={!live() && stop()?.status === "error"}>
          <Button size="sm" variant="ghost" onPress={() => props.work.dismissStop(props.item.stopToken ?? "")}>
            Dismiss
          </Button>
        </If>
        <If when={!live() && !stop()}>
          <Button size="sm" variant="ghost" testID={`background-work-dismiss-${props.item.id}`} onPress={() => props.work.dismissItem(props.item.id)}>
            Dismiss
          </Button>
        </If>
      </ComposerTrackRow>
      <If when={props.item.detailError}>
        {(error) => (
          <View class="mx-3 mb-2">
            <Text class={ALERT_CLASS} role="alert">
              {error()}
            </Text>
            <Button size="sm" variant="ghost" onPress={props.work.retry}>
              Retry details
            </Button>
          </View>
        )}
      </If>
      <If when={expanded()}>
        <If when={props.item.logPath}>{(path) => <LogPath path={path()} />}</If>
        <BackgroundWorkOutput work={props.work} itemId={props.item.id} live={live()} />
      </If>
    </View>
  );
}

function RowText(props: {
  title: string;
  command: string | null;
  kind: string;
  startedAt: string | null;
  stopping: boolean;
  disclosure: "open" | "closed" | null;
  item: BackgroundWorkItem;
}) {
  const detail = (): JSX.Element => {
    if (props.startedAt) return <Elapsed startedAt={props.startedAt} />;
    if (props.stopping) return "Stopping…";
    if (props.item.status === "error") return "Failed";
    if (props.item.status !== "cancelled" && props.item.completedAt)
      return formatDuration(Date.parse(props.item.completedAt) - Date.parse(props.item.startedAt));
    return props.item.status === "cancelled" ? "Canceled" : "No longer running";
  };
  const suffix = () =>
    (props.startedAt && props.item.progress ? ` · ${props.item.progress}` : "") +
    (props.item.exitCode !== undefined ? ` · Exit ${props.item.exitCode}` : "") +
    (props.item.status === "timeout" || props.item.status === "killed" ? ` · ${props.item.status}` : "");
  return (
    <>
      <UiText size="base" numberOfLines={1}>
        {showHiddenCharacters(firstLine(props.title))}
      </UiText>
      <If when={props.command}>
        {(command) => (
          <UiText size="sm" color="foreground-muted" numberOfLines={1}>
            {showHiddenCharacters(firstLine(command()))}
          </UiText>
        )}
      </If>
      <View class="flex-row items-center gap-1">
        <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink">
          {props.kind} · {detail()}
          {suffix()}
        </UiText>
        <If when={props.disclosure}>
          {(state) => <Icon name={state() === "open" ? "chevron-down" : "chevron-right"} size={12} color="foreground-muted" />}
        </If>
      </View>
    </>
  );
}

function Elapsed(props: { startedAt: string }) {
  const now = signal(Date.now());
  // Tick only while the app is seen; on return the label catches up at once.
  whileAppDataActive(() => {
    now.set(Date.now());
    const timer = setInterval(() => now.set(Date.now()), 1000);
    return () => clearInterval(timer);
  });
  return <>{formatDuration(now() - Date.parse(props.startedAt))}</>;
}

/** Read-only output, at most 120 tall; follow new lines while the reader stays at the end. */
function BackgroundWorkOutput(props: { work: BackgroundWork; itemId: string; live: boolean }) {
  const output = signal<string>("");
  const failure = signal<string | null>(null);
  let previous: LiveShellOutput | undefined;
  let scroller: ScrollRef | undefined;
  let viewport = 0;
  let content = 0;
  let atEnd = true;
  let followed = props.live;
  let controller: AbortController | undefined;
  const follow = () => {
    if (followed && atEnd) scroller?.scrollTo({ y: Math.max(0, content - viewport), animated: false });
  };
  const read = (): Promise<void> | undefined => {
    const current = props.work.host();
    const directory = props.work.sessionDirectory();
    if (!current || !directory) return undefined;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    const readPage = (cursor: number) => readShellOutputPage(current.api, directory, props.itemId, cursor, request.signal);
    return readLiveShellOutput(readPage, previous)
      .then((page) => {
        if (request.signal.aborted) return;
        previous = page;
        output.set(page.output);
        failure.set(null);
      })
      .catch((error) => {
        if (!request.signal.aborted) failure.set(error instanceof Error ? error.message : String(error));
      });
  };
  // The output query (refetchInterval while live, not in the background, again on return): polls each
  // second while the shell runs and the app is seen; a stopped shell's disclosure reads one final tail.
  pollWhileAppDataActive(read, LIVE_SHELL_OUTPUT_POLL_MS, { when: () => props.live });
  effect(() => {
    if (props.live) followed = true;
    else untracked(read);
  });
  cleanup(() => controller?.abort());
  return (
    <>
      <Scroll
        ref={(ref: ScrollRef) => (scroller = ref)}
        class="mx-3 my-1 rounded-(--radius-row-6) bg-surface0 px-2"
        style={{ maxHeight: 120 }}
        testID={`background-work-output-${props.itemId}`}
        onLayout={(event) => {
          viewport = event.bounds.size.height;
          follow();
        }}
        onScroll={(event) => {
          atEnd = event.contentSize.height - event.offset.y - event.size.height <= FOLLOW_END_SLACK;
        }}
      >
        <View onLayout={(event) => {
          content = event.bounds.size.height;
          follow();
        }}>
          <UiText size="sm" mono style={{ lineHeight: 20, userSelect: "text" }} testID="background-work-live-output">
            {output() || "Waiting for output…"}
          </UiText>
        </View>
      </Scroll>
      <If when={failure()}>
        {(error) => (
          <Text class={cx(ALERT_CLASS, "mx-3 mb-2")} role="alert">
            {`Could not load output: ${error()}`}
          </Text>
        )}
      </If>
    </>
  );
}

function LogPath(props: { path: string }) {
  const state = signal<"idle" | "pending" | "copied" | "error">("idle");
  let timer: number | undefined;
  cleanup(() => clearTimeout(timer));
  const labels = { idle: "Copy log path", pending: "Copying…", copied: "Copied", error: "Copy failed — retry" };
  const copy = async () => {
    state.set("pending");
    try {
      await Clipboard.writeText(props.path);
      state.set("copied");
      clearTimeout(timer);
      timer = setTimeout(() => state.set("idle"), 2000);
    } catch {
      state.set("error");
    }
  };
  return (
    <View class="mx-3 mb-2">
      <UiText size="sm" color="foreground-muted" style={{ userSelect: "text" }}>
        {`Host log: ${showHiddenCharacters(props.path)}`}
      </UiText>
      <Button size="sm" variant="ghost" class={cx("self-start")} accessibilityLabel="Copy host log path" disabled={state() === "pending"} onPress={() => void copy()}>
        {labels[state()]}
      </Button>
    </View>
  );
}

