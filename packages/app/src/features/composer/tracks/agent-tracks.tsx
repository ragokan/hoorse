// The pill row over the transcript's bottom edge: the pills in order — parent, tasks, subagents, MCP,
// background work, diff stat — with the background-command offer pinned to the right, and
// hasVisibleAgentTracks, the condition the stream's bottom clearance shares.
// A subagent never has a sidebar row, so it opens in the side panel (`openSessionInSidePanel`);
// the shell opens its route until the session feature registers the "session" tab kind.
import { computed, effect, signal, untracked, View } from "nsh";
import { openSessionInSidePanel, usePageShown } from "../../../app";
import { householdChrome } from "../../../app/layout/household-chrome";
import type { HostStore, SessionTimeline } from "../../../core";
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
import { createSessionTasks } from "./session-tasks";
import { AgentTaskList } from "./tasks";
import { WorkPill } from "./work";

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
  /** The tasks show in the Work card instead (a wide window's column, the phone's sheet): no pill, and no read of them here. */
  tasksInWork?: () => boolean;
  /** The compact layout's Work pill: shown while the root session has a Work card or tasks. */
  workPill?: () => boolean;
  /** A press of the Work pill: opens the side-panel sheet on the Work tab. */
  onOpenWork?: () => void;
}) {
  const pageShown = usePageShown();
  const info = () => props.host()?.session(props.sessionId);
  const directory = () => info()?.location.directory ?? "";
  // Trustme's household chats show no coding chips: no MCP folder, and no git reads for the diff stat.
  const codingFolder = () => (householdChrome().codingTools ? directory() : "");

  // The Work card has them on a wide window and on a phone (`tasksInWork`): this source then reads nothing and the pill is not drawn.
  const tasks = createSessionTasks({
    host: () => props.host(),
    sessionId: () => props.sessionId,
    timeline: () => props.timeline,
    enabled: () => !props.tasksInWork?.(),
  });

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
    const folder = codingFolder();
    return host && folder ? composerMcpFolder(host, folder) : null;
  });
  effect(() => {
    const folder = mcpFolder();
    if (folder) retainComposerMcp(folder, pageShown);
  });

  const work = createBackgroundWork(props.host, props.sessionId, !props.readOnly);

  const gitPill = useVisibleFolderDiffStat({ host: props.host, directory: codingFolder });
  const diffStat = gitPill.stat;

  const visible = () =>
    !!props.workPill?.() ||
    props.backgroundCommandCount > 0 ||
    parentId() !== null ||
    rows().length > 0 ||
    tasks.visible() ||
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
        <If when={props.workPill?.()}>
          <WorkPill onPress={() => props.onOpenWork?.()} />
        </If>
        <If when={parentId()}>
          {(parent) => (
            <If when={props.host()}>{(host) => <ParentAgentPill host={host()} hostId={props.hostId} parentId={parent()} />}</If>
          )}
        </If>
        <AgentTaskList tasks={tasks.tasks()} error={tasks.error()} onRetry={tasks.retry} />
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
