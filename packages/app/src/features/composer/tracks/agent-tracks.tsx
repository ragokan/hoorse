// The pill row over the transcript's bottom edge: the pills in order — parent, tasks, subagents, MCP,
// background work, diff stat — with the background-command offer pinned to the right, and
// hasVisibleAgentTracks, the condition the stream's bottom clearance shares.
// A subagent never has a sidebar row, so it opens in the side panel (`openSessionInSidePanel`);
// the shell opens its route until the session feature registers the "session" tab kind.
import { computed, effect, signal, untracked, View } from "nsh";
import { actionErrorMessage, appDataActive, openSessionInSidePanel, usePageShown } from "../../../app";
import { composerTracks, type HostStore, type SessionTimeline } from "../../../core";
import { type ArchiveFinishedStatus, archiveFinishedSubagents, archiveSubagent } from "../archive";
import { ensureArchived } from "../../history/archived";
import { BackgroundWorkPill, createBackgroundWork } from "./background";
import { BackgroundCommandPill } from "./background-command";
import { ComposerTrackBar } from "./bar";
import { openChangesTab } from "../../git/contracts";
import { FolderDiffStatPill, useVisibleFolderDiffStat } from "./diff-stat";
import { ComposerMcpControl, composerMcpFolder, mcpVisible, retainComposerMcp } from "./mcp";
import { ParentAgentPill } from "./parent";
import { finishedSubagents, subagentRows, SubagentsTrack } from "./subagents";
import { AgentTaskList } from "./tasks";

export function AgentTracks(props: {
  host: () => HostStore | undefined;
  hostId: string;
  sessionId: string;
  timeline: SessionTimeline | undefined;
  readOnly?: boolean;
  /** When the session waits on foreground shell work. */
  backgroundCommandCount: number;
  backgroundMoveDisabled: boolean;
  backgroundMovePending: boolean;
  onMoveToBackground: () => void;
  /** The row shows or hides: the transcript's bottom clearance follows it. */
  onVisibleChange?: (visible: boolean) => void;
}) {
  const pageShown = usePageShown();
  const info = () => props.host()?.session(props.sessionId);
  const directory = () => info()?.location.directory ?? "";

  const todos = computed(() => props.host()?.sessionTodos(props.sessionId));
  // The source starts the full-history scan after first paint, seeding it from the stream.
  effect(() => {
    const history = todos();
    if (!history || !appDataActive()) return;
    let release: (() => void) | undefined;
    const timer = setTimeout(() => { release = history.retain(); }, 1500);
    return () => {
      clearTimeout(timer);
      release?.();
    };
  });
  const taskState = () => todos()?.state();
  const tasks = computed(() => {
    const loaded = taskState()?.data;
    if (loaded) return loaded;
    const stream = props.timeline?.stream();
    return stream ? composerTracks([...stream.items, ...stream.head]).tasks : undefined;
  });
  const taskError = () => {
    const state = taskState();
    return state?.phase === "error" ? actionErrorMessage(state.error) : undefined;
  };

  const rows = computed(() => {
    const host = props.host();
    return host ? subagentRows(host, props.sessionId) : [];
  });
  const archiveStatus = signal<ArchiveFinishedStatus>({ kind: "idle" });

  const parentId = () => {
    const host = props.host();
    const parent = info()?.parentID;
    if (!host || !parent) return null;
    const exists = !!host.session(parent) || !!host.archivedSessions()?.some((entry) => entry.id === parent);
    return exists ? parent : null;
  };

  // An archived parent is only in the archive list, which nothing reads on a cold child open:
  // read it while this child shows, by observing archivedSessions.
  // Gated on the catalog being ready and the host connected (no archive read in the cold-open
  // window), through ensureArchived's dedup and loading/error state.
  effect(() => {
    const host = props.host();
    const parent = info()?.parentID;
    if (!host || !parent || host.session(parent) || host.archivedSessions() !== undefined) return;
    if (host.phase() !== "ready" || !host.connected()) return;
    void ensureArchived(host);
  });

  const mcpFolder = computed(() => {
    const host = props.host();
    const folder = directory();
    return host && folder ? composerMcpFolder(host, folder) : null;
  });
  effect(() => {
    const folder = mcpFolder();
    if (folder) retainComposerMcp(folder, pageShown);
  });

  const work = createBackgroundWork(props.host, props.sessionId, !props.readOnly);

  const gitPill = useVisibleFolderDiffStat({ host: props.host, directory });
  const diffStat = gitPill.stat;

  const visible = () =>
    props.backgroundCommandCount > 0 ||
    parentId() !== null ||
    rows().length > 0 ||
    !!tasks()?.length ||
    !!taskError() ||
    archiveStatus().kind !== "idle" ||
    work.rows().length > 0 ||
    !!diffStat() ||
    (!!mcpFolder() && mcpVisible(mcpFolder()!));

  effect(() => {
    const shown = visible();
    untracked(() => props.onVisibleChange?.(shown));
  });

  return (
    <If when={visible()}>
      <ComposerTrackBar
        trailing={
          <If when={props.backgroundCommandCount > 0}>
            <View class="ml-auto shrink-0 flex-row items-center" style={{ pointerEvents: "box-none" }}>
              <BackgroundCommandPill
                count={props.backgroundCommandCount}
                pending={props.backgroundMovePending}
                disabled={props.backgroundMoveDisabled}
                onPress={props.onMoveToBackground}
              />
            </View>
          </If>
        }
      >
        <If when={parentId()}>
          {(parent) => (
            <If when={props.host()}>{(host) => <ParentAgentPill host={host()} hostId={props.hostId} parentId={parent()} />}</If>
          )}
        </If>
        <AgentTaskList tasks={tasks()} error={taskError()} onRetry={() => void todos()?.refresh()} />
        <SubagentsTrack
          rows={rows()}
          archiveFinishedStatus={archiveStatus()}
          onOpenSubagent={(id) => openSessionInSidePanel({ hostId: props.hostId, sessionId: id })}
          onArchiveSubagent={(id) => {
            const host = props.host();
            if (host) void archiveSubagent(host, id);
          }}
          onArchiveFinished={() => {
            const host = props.host();
            if (!host || archiveStatus().kind === "archiving") return;
            void archiveFinishedSubagents(
              host,
              finishedSubagents(rows()).map((row) => row.id),
              (status) => archiveStatus.set(status),
            );
          }}
        />
        <If when={mcpFolder()}>{(folder) => <ComposerMcpControl hostId={props.hostId} folder={folder()} readOnly={props.readOnly} />}</If>
        <BackgroundWorkPill work={work} />
        <FolderDiffStatPill
          stat={diffStat()}
          onPress={() => {
            const folder = directory();
            if (!folder) return;
            const repoRoot = gitPill.pickRepoRoot();
            openChangesTab({
              scope: { hostId: props.hostId, folder, sessionId: props.sessionId },
              ...(repoRoot ? { repoRoot } : {}),
            });
          }}
        />
      </ComposerTrackBar>
    </If>
  );
}
