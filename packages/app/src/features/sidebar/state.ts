// The sidebar's shared state, created once by <Sidebar> and given to its rows through context: the
// Core's sidebar model, the route's selection, group previews ("Show more"), the session jump
// targets, host badges, in-place rename and pending row operations.
import { computed, context, effect, Notifications, signal, untracked, type Accessor } from "nsh";
import {
  createSidebarModel,
  dockBadgeCount,
  hostBadges as coreHostBadges,
  type Core,
  type HostBadgeModel,
  type HostStore,
  type SessionNode,
  type SidebarModel,
  type SidebarProject,
  type SidebarStatusGroup,
} from "../../core";
import { appDataActive, lastSessionSelection, route } from "../../app";
import { sessionNotificationsBadgeOwner } from "../system/notifications";
import { branchReaderFor } from "./branch-reader";
import {
  SIDEBAR_GROUP_LIMIT,
  buildSidebarEntries,
  collapsedGroupPreview,
  isActiveRoot,
  representedHostCount,
  selectSidebarGroupVisibility,
  sessionRowKey,
  sidebarSessionTargets,
  sidebarShortcutNumber,
  type SessionSelection,
  type SidebarEntry,
  type SidebarEntryGroup,
  type SidebarGroupPreview,
} from "./logic";

/** A row operation in flight (`useSessionActions` operation, plus Mark as done). */
export type RowOperation = "archive" | "pin" | "read" | "unread" | "done";

export interface RenameState {
  rowKey: string;
  initialValue: string;
  phase: "editing" | "saving";
  /** Renamed in the rename sheet (touch layouts' row Rename, and every shortcut/palette Rename), not in its row. */
  sheet?: SessionNode;
}

export interface SidebarState {
  core: Core;
  model: SidebarModel;
  /** The session the route shows (tracked). */
  selection: Accessor<SessionSelection | null>;
  isSelected(node: SessionNode): boolean;
  /** "Show more" / "Show less" of a status group (`status:<bucket>`). */
  togglePreview(key: string): void;
  /** The rows the jump shortcuts walk, in order (tracked). */
  targets: Accessor<SessionSelection[]>;
  shortcutNumber(node: SessionNode): number | null;
  /** The host badge a root row shows, or null (children share their parent's host). */
  hostBadge(node: SessionNode): HostBadgeModel | null;
  /** The project a row is listed under. */
  projectOf(node: SessionNode): SidebarProject | undefined;
  host(node: SessionNode): HostStore | undefined;
  /** The current branch of a folder, fetched once per folder ("" until known). */
  branch(hostId: string, directory: string, projectID?: string): string;
  /** A folder's branch diff totals, or null until known or when there are none (refetched after 5 s). */
  diffStat(hostId: string, directory: string): { additions: number; deletions: number } | null;
  /** The session list's lines in display order (tracked). */
  entries: Accessor<SidebarEntry[]>;
  rename: Accessor<RenameState | null>;
  setRename(next: RenameState | null): void;
  operation(node: SessionNode): RowOperation | null;
  setOperation(node: SessionNode, operation: RowOperation | null): void;
}

export const SidebarContext = context<SidebarState | null>(null);

/** The sidebar's state (read it in a component body). */
export function useSidebar(): SidebarState {
  const state = SidebarContext();
  if (!state) throw new Error("useSidebar() needs <Sidebar> above it.");
  return state;
}

/**
 * Runs `reset` when a recycled list cell starts showing another line (its `key` changes): the
 * cell's own signals (hover, an open menu) belong to the line it showed before. Call in a
 * component body.
 */
export function onRecycle(key: () => string, reset: () => void): void {
  let last: string | undefined;
  effect(() => {
    const next = key();
    if (last !== undefined && next !== last) untracked(reset);
    last = next;
  });
}

/** Builds the sidebar state. Call in a component body: its computed values and effects belong to it. */
export function createSidebarState(core: Core): SidebarState {
  // Root sessions only: a subagent opens in its parent's side
  // panel, and its status rolls up onto the parent's row through `statusSource`.
  const model = createSidebarModel(core);
  const prefs = core.sidebar;

  const selection = computed<SessionSelection | null>(() => {
    const current = route();
    return current.kind === "session" ? { serverId: current.hostId, sessionID: current.sessionId } : null;
  });
  const isSelected = (node: SessionNode) => {
    const s = selection();
    return !!s && s.serverId === node.serverId && s.sessionID === node.session.id;
  };
  // The session a collapsed Done group keeps in view: the route's, else the remembered one (History, Settings and a
  // cold launch on them show no session of their own).
  const keptSelection = computed<SessionSelection | null>(() => {
    const current = selection();
    if (current) return current;
    const remembered = lastSessionSelection();
    return remembered && "sessionID" in remembered
      ? { serverId: remembered.serverId, sessionID: remembered.sessionID }
      : null;
  });

  const hostsById = computed(() => new Map(core.hosts().map((host) => [host.id, host])));
  const host = (node: SessionNode) => hostsById().get(node.serverId);

  // Group previews: the first seven rows, every active root, and the selected row if it is past them.
  const expandedGroups = signal<Readonly<Record<string, boolean>>>({});
  const activeRoots = computed(() => {
    const roots = new Set<SessionNode>();
    for (const project of model.projects())
      for (const node of project.nodes)
        if (isActiveRoot(model.bucket(node), !!hostsById().get(node.serverId)?.doneSupported())) roots.add(node);
    return roots;
  });
  const preview = (key: string, nodes: readonly SessionNode[]): SidebarGroupPreview => {
    const expanded = expandedGroups()[key] ?? false;
    const roots = activeRoots();
    let hidden = 0;
    for (let index = SIDEBAR_GROUP_LIMIT; index < nodes.length; index++) if (!roots.has(nodes[index]!)) hidden++;
    if (expanded) {
      if (hidden > 1) return { leadingNodes: [], visibleNodes: [...nodes], canToggle: true, expanded };
      if (hidden === 0) return { leadingNodes: [], visibleNodes: [...nodes], canToggle: false, expanded };
      return { ...selectSidebarGroupVisibility({ nodes, expanded, selection: selection(), activeRoots: roots }), expanded };
    }
    // Selection only matters for a row past the preview that is not always shown: don't subscribe otherwise.
    const current = hidden > 0 ? selection() : null;
    return {
      ...selectSidebarGroupVisibility({ nodes, expanded, selection: current, activeRoots: roots }),
      expanded,
    };
  };
  // A pin is the user's own choice to keep this chat on top, so the pinned group folds none of its rows into "Show
  // more"; the daemon bounds how many chats can be pinned.
  const pinnedPreview = (nodes: readonly SessionNode[]): SidebarGroupPreview => ({
    leadingNodes: [],
    visibleNodes: [...nodes],
    canToggle: false,
    expanded: true,
  });
  const statusPreviews = computed(
    () =>
      new Map(
        model
          .statusGroups()
          .map((group) => [group.key, group.key === "pinned" ? pinnedPreview(group.nodes) : preview(`status:${group.key}`, group.nodes)]),
      ),
  );
  const statusPreview = (group: SidebarStatusGroup) =>
    statusPreviews().get(group.key) ?? (group.key === "pinned" ? pinnedPreview(group.nodes) : preview(`status:${group.key}`, group.nodes));

  const groups = computed<SidebarEntryGroup[]>(() =>
    model.statusGroups().map((group) => {
      const collapsed = prefs.collapsed(`status:${group.key}`);
      return {
        group,
        collapsed,
        preview: collapsed ? collapsedGroupPreview({ group, selection: keptSelection() }) : statusPreview(group),
      };
    }),
  );
  const targets = computed(() => sidebarSessionTargets({ groups: groups() }));
  const entries = computed(() => buildSidebarEntries(groups()));

  // Host badges (each host's appearance on this device): only while the Host row
  // item is on and the rows span more than one host.
  const hostBadges = computed(() => {
    const projects = model.projects();
    const enabled =
      representedHostCount(
        projects.map((project) => project.serverId),
        projects.flatMap((project) => project.nodes),
      ) > 1;
    return coreHostBadges(core.hosts(), enabled);
  });

  // Every project's full tree, pinned rows included: a pinned chat is still listed under its project (its name,
  // icon and picked colour come from there), though it is drawn in the Pinned group instead of the project's.
  const projectByRow = computed(() => {
    const map = new Map<string, SidebarProject>();
    for (const project of model.allProjects()) {
      const visit = (nodes: readonly SessionNode[]) => {
        for (const node of nodes) {
          map.set(sessionRowKey(node), project);
          visit(node.children);
        }
      };
      visit(project.nodes);
    }
    return map;
  });

  // Branches (branch-reader.ts): only for Git projects, kept five
  // seconds, then a row asking again re-reads; an empty answer is asked again after a second (the plugin may
  // still be activating), and vcs.branch.updated / plugin.updated / worktree.updated / worktree.resolved / a
  // gap in the event stream invalidate them and wake the rows at once.
  const branches = branchReaderFor(core);
  const BRANCH_EVENTS = new Set(["vcs.branch.updated", "plugin.updated", "worktree.updated", "worktree.resolved"]);
  effect(() => {
    const offs = [...hostsById().values()].map((host) =>
      host.events.subscribe((frame) => {
        // A gap (the stream reset or resumed) may have skipped a branch change: every folder of the host is stale.
        // A plain disconnect changes nothing yet.
        if (frame.type === "disconnected") return;
        if (frame.type !== "event") return branches.invalidate(host.id);
        if (!BRANCH_EVENTS.has(frame.event.type)) return;
        branches.invalidate(host.id, frame.event.location?.directory);
      }),
    );
    return () => offs.forEach((off) => off());
  });
  // Branch reads pause while the app is hidden (branch-reader.ts). On return every host's folders are
  // stale, so the rows on screen re-read once, at once (an event while hidden left them stale too).
  let dataWasActive = untracked(appDataActive);
  effect(() => {
    const active = appDataActive();
    if (active && !dataWasActive) for (const host of untracked(() => core.hosts())) branches.invalidate(host.id);
    dataWasActive = active;
  });

  // Diff totals per folder (sidebarDiffQuery): branch mode, untracked files, no context; 5 s stale.
  const diffs = signal<Readonly<Record<string, { additions: number; deletions: number } | null>>>({});
  const diffFetchedAt = new Map<string, number>();
  const diffStat = (hostId: string, directory: string) => {
    const key = `${hostId}\u0000${directory}`;
    const known = diffs()[key];
    const store = untracked(() => hostsById().get(hostId));
    const fetchedAt = diffFetchedAt.get(key);
    if (directory && store && (fetchedAt === undefined || Date.now() - fetchedAt > 5000)) {
      diffFetchedAt.set(key, Date.now());
      void store.git.diff(directory, { mode: "branch", context: 0, untracked: true }).then(
        (files) => {
          const total = files.reduce(
            (sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }),
            { additions: 0, deletions: 0 },
          );
          diffs.update((map) => ({ ...map, [key]: total }));
        },
        () => diffs.update((map) => ({ ...map, [key]: null })),
      );
    }
    return known ?? null;
  };

  const rename = signal<RenameState | null>(null);
  const operations = signal<Readonly<Record<string, RowOperation>>>({});

  // The Dock badge: sessions that want the user, settled per host: a parent's
  // attention waits on its descendants. On desktop the system notifications service owns it
  // (useSessionNotifications); the mounted sidebar owns it only off the desktop.
  let lastBadge: number | undefined = -1;
  effect(() => {
    if (sessionNotificationsBadgeOwner()) return;
    const count = dockBadgeCount(core.hosts().flatMap((store) => store.settledActivities()));
    if (count === lastBadge) return;
    lastBadge = count;
    void Promise.resolve()
      .then(() => Notifications.setBadge(count ?? 0))
      .catch(() => {});
  });

  return {
    core,
    model,
    selection,
    isSelected,
    togglePreview: (key) => expandedGroups.update((map) => ({ ...map, [key]: !map[key] })),
    targets,
    shortcutNumber: (node) => sidebarShortcutNumber(targets(), node.serverId, node.session.id),
    hostBadge: (node) => (node.parentServerId !== undefined ? null : (hostBadges().get(node.serverId) ?? null)),
    projectOf: (node) => projectByRow().get(sessionRowKey(node)),
    host,
    branch: branches.branch,
    diffStat,
    entries,
    rename: () => rename(),
    setRename: (next) => rename.set(next),
    operation: (node) => operations()[sessionRowKey(node)] ?? null,
    setOperation: (node, operation) => {
      const key = sessionRowKey(node);
      operations.update((map) => {
        const next = { ...map };
        if (operation) next[key] = operation;
        else delete next[key];
        return next;
      });
    },
  };
}