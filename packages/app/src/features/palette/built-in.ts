// The palette's built-in rows: every folder and session on every host, read from the Core.
import { computed, type Accessor } from "nsh";
import { navigate } from "../../app";
import {
  folderName,
  projectIconDataUriFor,
  projectName,
  projectOptions,
  projectPresentationFor,
  resolveHostProjectPresentations,
  type ProjectPresentation,
  rollupBuckets,
  sessionTree,
  shortenPath,
  sidebarRowSource,
  type ActivityState,
  type CatalogProject,
  type Core,
  type HostIdentityColorName,
  type HostStore,
  type SessionNode,
  type StatusBucket,
} from "../../core";
import { archivedSessionTree } from "../history/archived";
import { addSessionFolders, indexFolderActivity, type FolderActivityIndex } from "./logic/folder-index";
import {
  joinSubtitleParts,
  type CommandCenterFolderResult,
  type CommandCenterSessionResult,
} from "./logic/results";

export interface BuiltInRows {
  folders: CommandCenterFolderResult[];
  sessions: CommandCenterSessionResult[];
}

function isArchivedOnly(activity: FolderActivityIndex | undefined): boolean {
  return Boolean(activity && !activity.active && activity.archived);
}

function folderProject(project: CatalogProject, presentations: ReadonlyMap<string, ProjectPresentation>): CommandCenterFolderResult["project"] {
  const presentation = projectPresentationFor(project, presentations);
  return {
    name: projectName(project),
    iconDataUri: projectIconDataUriFor(project, presentation),
    projectId: project.id,
    projectDirectory: project.canonical,
    iconColor: presentation?.color,
  };
}

export function buildBuiltInRows(core: Core, archiveDemand: boolean): BuiltInRows {
  const hosts = core.hosts();
  const presentations = resolveHostProjectPresentations(hosts);
  const showHost = hosts.length > 1;
  const nodes = sessionTree(hosts);
  const archived = archiveDemand ? archivedSessionTree(hosts) : [];
  const sessions: CommandCenterSessionResult[] = [];
  const archivedSessions: SessionNode[] = [];
  function visitArchived(children: readonly SessionNode[]) {
    for (const node of children) {
      archivedSessions.push(node);
      visitArchived(node.children);
    }
  }
  visitArchived(archived);
  function visit(children: readonly SessionNode[]) {
    for (const node of children) {
      const host = hosts.find((entry) => entry.id === node.serverId);
      sessions.push({
        kind: "session",
        id: `session:${node.serverId}:${node.session.id}`,
        serverId: node.serverId,
        session: node.session,
        node,
        title: node.session.title || "Loading...",
        subtitle: joinSubtitleParts([showHost ? host?.name() : null, shortenPath(node.session.location.directory)]),
        activityAt: new Date(node.session.time.updated),
        run: () => navigate({ kind: "session", hostId: node.serverId, sessionId: node.session.id }),
      });
      visit(node.children);
    }
  }
  visit(nodes);
  const folders: CommandCenterFolderResult[] = [];
  for (const host of hosts) {
    const controlFolder = host.controlFolder();
    if (controlFolder === null) continue;
    const known = new Map<string, CommandCenterFolderResult["project"]>();
    for (const project of projectOptions(host.projects(), controlFolder)) {
      const presentation = folderProject(project, presentations);
      for (const directory of [project.canonical, ...project.sandboxes]) known.set(directory, presentation);
    }
    const hostSessions = sessions.filter((item) => item.serverId === host.id);
    const hostArchived = archivedSessions.filter((item) => item.serverId === host.id);
    addSessionFolders(known, controlFolder, [...hostSessions, ...hostArchived], host.id);
    const activityByFolder = indexFolderActivity(known, hostSessions, hostArchived, host.id);
    for (const [directory, project] of known) {
      const activity = activityByFolder.get(directory);
      folders.push({
        kind: "folder",
        id: `folder:${host.id}:${directory}`,
        serverId: host.id,
        directory,
        title: folderName(directory),
        subtitle: joinSubtitleParts([
          showHost ? host.name() : null,
          project.name,
          shortenPath(directory),
          activity && !activity.active && activity.archived ? "Archived sessions" : null,
        ]),
        project,
        activityAt: activity?.active ? new Date(activity.latest) : null,
        archivedOnly: isArchivedOnly(activity),
        sessionTitles: activity?.titles,
        run: () => navigate({ kind: "folder", hostId: host.id, folder: directory }),
      });
    }
  }
  return { folders, sessions };
}

const FOLDER_ACTIVITY_PRIORITY: ActivityState[] = ["needs_input", "failed", "usage_limited", "running", "attention"];

const folderActivities = new WeakMap<HostStore, Map<string, Accessor<ActivityState | null>>>();

/**
 * The most urgent activity among a folder's live sessions, settled: attention waits as
 * running while a session's subtree still works. Reactive; the palette follows it only while open,
 * and memoizes one computed pass per host and folder across its rows.
 */
export function folderActivity(host: HostStore | undefined, directory: string): ActivityState | null {
  if (!host) return null;
  let byDirectory = folderActivities.get(host);
  if (!byDirectory) {
    byDirectory = new Map();
    folderActivities.set(host, byDirectory);
  }
  let activity = byDirectory.get(directory);
  if (!activity) {
    activity = computed(() => {
      const catalog = host.sessions();
      const inFolder = catalog.filter((session) => {
        const dir = session.location.directory;
        return !session.time.archived && (dir === directory || dir.startsWith(`${directory}/`));
      });
      // Descendants in other folders hold a parent's attention here without adding their own. The Core's rule: a
      // session works while OpenCode runs it or it owns a running job of any kind.
      const states = new Set(host.settledActivities(host.descendants(inFolder)).slice(0, inFolder.length));
      return FOLDER_ACTIVITY_PRIORITY.find((state) => states.has(state)) ?? null;
    });
    byDirectory.set(directory, activity);
  }
  return activity();
}

/** What a palette row can draw of a session's rolled-up bucket. */
export function sessionRowActivity(core: Core, node: SessionNode): ActivityState | null {
  const bucket: StatusBucket | undefined = rollupBuckets(core.hosts(), [node]).get(sidebarRowSource(node));
  if (!bucket) return null;
  if (bucket === "waiting") return "running";
  if (bucket === "idle" || bucket === "done" || bucket === "unknown") return null;
  return bucket;
}
