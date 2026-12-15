// The palette's own contributions, registered while the overlay is mounted (the command-center root and folder
// registrations, session-done commands and session-attention action). Rows that dispatch a shell action only list while a
// feature registers that action; the source always had a handler on these screens.
import { Clipboard, effect, signal, untracked, View } from "nsh";
import { action, DEFAULT_ACTIONS, isNative, navigate, route, runAction, settingsPages } from "../../app";
import { canMarkNodeDone, errorMessage, hostsByAge, sessionIsUnread, sessionTree, type Core, type HostStore, type SessionInfo, type SessionNode } from "../../core";
import { Button, toast, UiText } from "../../ui";
import { chooseHost } from "../add-project";
import { openShortcutsDialog } from "../shortcuts/state";
import { vcsCurrentBranch } from "../sidebar/logic";
import { commandContext, type CommandContext } from "./context";
import { actionIcon, actionKeys, actionTitle } from "./logic/catalog";
import type { CommandCenterContribution } from "./logic/contributions";
import { buildFolderCommandCenterContributions } from "./logic/folder-contributions";
import { buildSurfaceContributions } from "./logic/root-contributions";
import { coreSurfaceActions, type SurfaceActionContext, type SurfaceHost } from "./logic/surface-actions";
import { hasFirstResponse } from "../session/side-chat";
import { rewindContributions } from "./rewind";
import { closeCommandCenter, useCommandCenterActions } from "./state";

const keys = actionKeys;

function surfaceContext(): SurfaceActionContext {
  return {
    navigate: (to) => navigate(to),
    // The hosts surface (`openHosts()`, no anchor: the host picker as a sheet) is the hosts feature's
    // `hosts.open`; Settings › Saved hosts while no feature registers it.
    openHosts: () => {
      if (!runAction("hosts.open", { source: "palette" })) navigate({ kind: "settings", page: "hosts" });
    },
    openUsage: () => void runAction("usage.open", { source: "palette" }),
    // openProjectSettings: Settings › Projects, the host's list (each project's pencil edits it).
    openProject: (project) => navigate({ kind: "settings", page: "projects", hostId: project.serverId }),
  };
}

/** Oldest first (root-registration.tsx sorts by `createdAt`): a choice prefers the first. */
function surfaceHosts(core: Core): SurfaceHost[] {
  return hostsByAge(core).map((host) => ({ serverId: host.id, label: host.name() }));
}

/** The host the route or the settings page is about (root-registration.tsx `activeServerId`). */
function activeServerId(context: CommandContext): string | null {
  const current = route();
  if (current.kind === "settings") return current.hostId ?? null;
  return context.serverId || null;
}

/**
 * New session (root-registration.tsx `startSession`): on the route's host in the route's folder, else
 * on the host the chooser picks (one host is taken at once; none opens Add host).
 */
function startSession(core: Core, context: CommandContext) {
  const open = (hostId: string) => {
    const folder = context.panelDirectory ?? context.directory;
    navigate({ kind: "new", hostId, ...(folder ? { folder } : {}) });
  };
  const active = activeServerId(context);
  if (active && core.host(active)) open(active);
  else chooseHost(core, { title: "New session", onChooseHost: open });
}

/**
 * New session from the current route, as the palette's row starts one (`startSession` over the
 * route's context): ⌘N (`session.new`), which the sidebar registers, runs it.
 */
export function startNewSession(core: Core): void {
  startSession(core, commandContext(core));
}

export function buildRootContributions(core: Core, context: CommandContext): CommandCenterContribution[] {
  const availableActions: CommandCenterContribution[] = [
    {
      id: "add-project",
      group: "actions",
      groupRank: 0,
      rank: 0,
      keywords: ["open", "project", "folder", "workspace", "repo"],
      visibility: "query",
      run: () => {
        if (!runAction("agent.new", { source: "palette" })) navigate({ kind: "open-project" });
      },
      presentation: {
        kind: "action",
        title: actionTitle("agent.new"),
        sectionTitle: "Actions",
        icon: { name: "folder-plus", strokeWidth: 2.2 },
        shortcutKeys: keys("agent.new"),
      },
    },
    {
      id: "new-session",
      group: "actions",
      groupRank: 0,
      rank: 1,
      keywords: ["new", "session", "agent", "folder"],
      visibility: "always",
      run: () => startSession(core, context),
      presentation: {
        kind: "action",
        title: actionTitle("session.new"),
        sectionTitle: "Actions",
        icon: actionIcon("session.new"),
        shortcutKeys: keys("session.new"),
      },
    },
    {
      id: "toggle-left-sidebar",
      group: "actions",
      groupRank: 0,
      rank: 8,
      keywords: ["toggle", "sidebar", "left", "panel", "workspaces"],
      visibility: "query",
      run: () => {
        runAction("sidebar.toggle.left", { source: "palette" });
      },
      presentation: {
        kind: "action",
        title: actionTitle("sidebar.toggle.left"),
        sectionTitle: "Actions",
        icon: actionIcon("sidebar.toggle.left"),
        shortcutKeys: keys("sidebar.toggle.left"),
      },
    },
  ];

  const project = context.projectID ? { serverId: context.serverId, projectId: context.projectID } : null;
  const surfaces = buildSurfaceContributions({
    actions: coreSurfaceActions({
      devicePages: settingsPages("device"),
      hostPages: settingsPages("host"),
      // The source always lists Usage (its sidebar owns the modal); here the usage feature's action opens it.
      usageAvailable: Boolean(action("usage.open")),
    }),
    hosts: surfaceHosts(core),
    activeServerId: activeServerId(context),
    project,
    context: surfaceContext(),
    section: "Actions",
    hostSection: "Host",
    beforeRun: closeCommandCenter,
    // The resolution's hosts, asked as the source's navigation surfaces do (the add-project chooser).
    chooseHost: (input) =>
      void chooseHost(core, {
        title: input.title,
        filter: (host) => input.hosts.some((choice) => choice.serverId === host.id),
        onChooseHost: input.onChoose,
      }),
  });
  for (const surface of surfaces) {
    if (surface.id === "settings" && surface.presentation.kind === "action") {
      surface.presentation.shortcutKeys = keys("settings.toggle");
    }
    availableActions.push(surface);
  }
  // Listed where a hardware keyboard can be told present (useHardwareKeyboardPresent): never on iOS and Android,
  // whose presence is always false (keyboard/internal/presence.ts).
  if (!isNative)
    availableActions.push({
    id: "keyboard-shortcuts",
    group: "actions",
    groupRank: 0,
    rank: 7,
    keywords: ["keyboard", "shortcuts", "keys", "hotkeys"],
    visibility: "always",
    run: () => openShortcutsDialog(),
    presentation: {
      kind: "action",
      title: actionTitle("shortcuts.dialog.toggle"),
      sectionTitle: "Actions",
      icon: actionIcon("shortcuts.dialog.toggle"),
      shortcutKeys: keys("shortcuts.dialog.toggle"),
    },
  });
  return availableActions;
}

// ── Mark All as Read (session-attention/action.tsx) ─────────────────────────────────────────────

type MarkAllReadState =
  | { status: "idle" }
  | { status: "pending"; completed: number; total: number }
  | { status: "done" };

const markAllReadState = signal<MarkAllReadState>({ status: "idle" });

/**
 * Mark All's own discovery (the source's `clearSessionAttention`): every native page at
 * limit 1000, following `cursor.next` even after a short page, guarded against an empty page
 * or a repeated cursor. The shared catalog read (listAllSessions) keeps its short-page stop.
 */
export async function discoverSessionsForMarkRead(host: Pick<HostStore, "api">): Promise<SessionInfo[]> {
  const sessions = new Map<string, SessionInfo>();
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  do {
    const page = await host.api.listSessions({ order: "desc", limit: 1000, cursor });
    for (const session of page.data) sessions.set(session.id, session);
    cursor = page.cursor.next ?? undefined;
    if (cursor) {
      if (seenCursors.has(cursor)) break;
      seenCursors.add(cursor);
    }
    if (!page.data.length) break;
  } while (cursor);
  return [...sessions.values()];
}
/** Marks every unread session read on every online host (or `only`), with the source's toasts. */
export async function markAllRead(core: Core, only?: readonly string[]): Promise<void> {
  const hosts = core.hosts().filter((host) => host.connected() && (!only || only.includes(host.id)));
  let completed = 0;
  let cleared = 0;
  const failures: { label: string; serverId: string; message: string }[] = [];
  markAllReadState.set({ status: "pending", completed, total: hosts.length });
  let dismiss = toast.show(`Marking all as read… ${completed} of ${hosts.length} hosts`, { durationMs: null, testID: "mark-all-read-progress" });
  for (const host of hosts) {
    try {
      // Discovery reads every native page (`discoverSessionsForMarkRead`), so sessions the local catalog has
      // not reached yet are marked too; a quiet child whose parent is not in the discovered set
      // reads as a root here and is cleared with the rest.
      const discovered = await discoverSessionsForMarkRead(host);
      const byId = new Map(discovered.map((session) => [session.id, session]));
      const unread = discovered.filter(
        (session) =>
          !session.time.archived &&
          sessionIsUnread(session, Boolean(session.parentID && byId.has(session.parentID))),
      );
      const errors: string[] = [];
      // Acknowledgements run six at a time.
      let nextUnread = 0;
      const ackWorker = async () => {
        while (nextUnread < unread.length) {
          const session = unread[nextUnread++]!;
          try {
            await host.markRead(session.id, session);
            cleared += 1;
          } catch (error) {
            errors.push(errorMessage(error));
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, unread.length) }, () => ackWorker()));
      if (errors.length) failures.push({ label: host.name(), serverId: host.id, message: errors.join("; ") });
    } catch (error) {
      failures.push({ label: host.name(), serverId: host.id, message: errorMessage(error) });
    }
    completed += 1;
    markAllReadState.set({ status: "pending", completed, total: hosts.length });
    dismiss();
    if (completed < hosts.length)
      dismiss = toast.show(`Marking all as read… ${completed} of ${hosts.length} hosts`, { durationMs: null, testID: "mark-all-read-progress" });
  }
  markAllReadState.set({ status: "done" });
  const noun = cleared === 1 ? "session" : "sessions";
  if (failures.length === 0) {
    toast.show(`Marked ${cleared} ${noun} as read`, { variant: "success", testID: "mark-all-read-success" });
    return;
  }
  const dismissFailure = toast.show(
    <View class="shrink items-start gap-2">
      <UiText size="base">
        {`Marked ${cleared} ${noun} as read. Could not finish on: ${failures.map((host) => `${host.label} (${host.serverId})`).join(", ")}`}
      </UiText>
      <UiText size="sm" color="foreground-muted">
        {failures.map((host) => host.message).join("; ")}
      </UiText>
      <Button
        size="sm"
        variant="outline"
        testID="mark-all-read-retry"
        onPress={() => {
          dismissFailure();
          void markAllRead(
            core,
            failures.map((host) => host.serverId),
          );
        }}
      >
        Retry failed hosts
      </Button>
    </View>,
    { variant: "error", durationMs: null, testID: "mark-all-read-failure" },
  );
}

function markAllReadContributions(core: Core): CommandCenterContribution[] {
  if (markAllReadState().status === "pending") return [];
  return [
    {
      id: "mark-all-read",
      group: "actions",
      groupRank: 0,
      rank: 9,
      keywords: ["mark", "all", "read", "unread", "attention", "fleet"],
      visibility: "always",
      run: () => markAllRead(core),
      presentation: { kind: "action", title: "Mark All as Read", sectionTitle: "Actions", icon: { name: "check-check" } },
    },
  ];
}

// ── Mark as done (session-done/commands.tsx) ────────────────────────────────────────────────────

const markingDone = signal<string | null>(null);

function findNode(nodes: readonly SessionNode[], host: string, id: string): SessionNode | undefined {
  for (const node of nodes) {
    if (node.serverId === host && node.session.id === id) return node;
    const child = findNode(node.children, host, id);
    if (child) return child;
  }
  return undefined;
}

function sessionDoneContributions(core: Core, context: CommandContext): CommandCenterContribution[] {
  if (!context.sessionID) return [];
  const host = core.host(context.serverId);
  if (!host || !context.writable) return [];
  const node = findNode(sessionTree(core.hosts()), context.serverId, context.sessionID);
  // useMarkSessionDone's `available` and the row's quietness rollup (useProjectStatus(…, "quietness")).
  if (!node || !canMarkNodeDone(core.hosts(), node)) return [];
  const key = `${context.serverId}\0${context.sessionID}`;
  const pending = markingDone() === key;
  const sessionID = context.sessionID;
  return [
    {
      id: "session:mark-done",
      group: "folder",
      groupRank: -1,
      rank: 19,
      keywords: ["mark", "done", "complete", "finish"],
      visibility: "query",
      disabled: pending,
      run: () => {
        if (runAction("session.mark-done", { source: "palette" })) return;
        markingDone.set(key);
        void host
          .markDone(sessionID)
          .catch((error: unknown) => toast.error(errorMessage(error)))
          .finally(() => markingDone.set(null));
      },
      presentation: {
        kind: "action",
        title: pending ? (DEFAULT_ACTIONS["session.mark-done"]?.pendingTitle ?? "Marking as done...") : actionTitle("session.mark-done"),
        sectionTitle: "Session actions",
        icon: actionIcon("session.mark-done"),
        shortcutKeys: keys("session.mark-done"),
      },
    },
  ];
}

// ── Folder actions (folder-registration.tsx) ────────────────────────────────────────────────────

/** Which shell action each dispatching folder row runs: the row lists only while it is registered. */
const FOLDER_ROW_ACTIONS: Record<string, string> = {
  "session:side-chat": "session.side-chat",
  "tab:open:files": "folder.tab.target.files",
  "tab:previous": "folder.tab.navigate.previous",
  "tab:next": "folder.tab.navigate.next",
  "tab:close-current": "folder.tab.close.current",
  "session:rename": "session.rename",
  "session:archive": "session.archive",
  "folder:toggle-explorer-sidebar": "sidebar.toggle.right",
  "folder:toggle-focus-mode": "folder.focus.toggle",
};

interface VcsSummary {
  branch: string | null;
}

const vcsCache = signal<ReadonlyMap<string, VcsSummary>>(new Map());
const vcsRequested = new Set<string>();

function readVcs(core: Core, hostId: string, directory: string): VcsSummary | undefined {
  const key = `${hostId}\0${directory}`;
  const known = vcsCache().get(key);
  if (known || vcsRequested.has(key)) return known;
  vcsRequested.add(key);
  const host = core.host(hostId);
  void host?.git
    .vcs(directory)
    .then((info) => {
      // The daemon answers `{ data: { branch: { current } } }`: the envelope is read as the sidebar and History read it.
      const next = new Map(vcsCache());
      next.set(key, { branch: vcsCurrentBranch(info) || null });
      vcsCache.set(next);
    })
    .catch(() => {
      const next = new Map(vcsCache());
      next.set(key, { branch: null });
      vcsCache.set(next);
    });
  return undefined;
}

async function copy(value: string) {
  try {
    const result = await Clipboard.writeText(value);
    if (result === "failed") throw new Error("Could not copy");
    toast.show("Copied", { variant: "success" });
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "Could not copy");
  }
}

export function buildFolderContributions(core: Core, context: CommandContext): CommandCenterContribution[] {
  const host = core.host(context.serverId);
  const directory = context.directory;
  const vcs = directory ? readVcs(core, context.serverId, directory) : undefined;
  const session = context.focusedSessionID ? host?.session(context.focusedSessionID) : undefined;
  const activeTabKind = context.focusedTabKind;
  const sideChatRegistered = Boolean(action("session.side-chat"));
  // The one first-response predicate (useSessionHasFirstResponse): an assistant text on the
  // focused session's open timeline; the idle timestamp only when no timeline is open.
  const focusedTimeline = context.focusedSessionID ? host?.timeline(context.focusedSessionID) : undefined;
  const firstResponse = focusedTimeline
    ? hasFirstResponse(untracked(focusedTimeline.messages))
    : Boolean(session?.time.idle);
  const sideChat =
    activeTabKind !== "session" || !session || session.time.archived || !sideChatRegistered
      ? undefined
      : !context.writable
        ? ({ status: "disabled", reason: "Host is read only or disconnected" } as const)
        : !firstResponse
          ? ({ status: "disabled", reason: "Available after the first response" } as const)
          : ({ status: "available" } as const);
  const built = buildFolderCommandCenterContributions({
    sessionActive: Boolean(context.sessionID) && !context.archived,
    shortcutKeys: keys,
    icon: actionIcon,
    capabilities: { sideChat },
    activeTabKind,
    currentBranch: vcs?.branch ?? null,
    copyPath: () => {
      if (directory) void copy(directory);
    },
    copyBranchName: () => {
      if (vcs?.branch) void copy(vcs.branch);
    },
    dispatch: (definition) => {
      if (definition.id === "folder.tab.copy-id") {
        if (context.focusedSessionID) void copy(context.focusedSessionID);
      } else if (definition.id === "folder.tab.copy-file-path") {
        if (context.focusedTabFilePath) void copy(context.focusedTabFilePath);
      } else if (definition.id === "folder.tab.reload-current") {
        const timeline = context.focusedSessionID ? host?.timeline(context.focusedSessionID) : undefined;
        void (timeline ? timeline.load() : host?.sync())?.catch?.((error: unknown) =>
          toast.error(error instanceof Error ? error.message : "Could not reload session"),
        );
      } else runAction(definition.id, { source: "palette" });
    },
  });
  return built.filter((contribution) => {
    const actionId = FOLDER_ROW_ACTIONS[contribution.id];
    return !actionId || Boolean(action(actionId));
  });
}

/** Registers the palette's own sources while mounted (the source's CommandCenterRootActions). */
export function CommandCenterSources(props: { core: Core }) {
  const context = () => commandContext(props.core);
  useCommandCenterActions({ sourceId: "root", enabled: () => true, actions: () => buildRootContributions(props.core, context()) });
  useCommandCenterActions({ sourceId: "session-attention", enabled: () => true, actions: () => markAllReadContributions(props.core) });
  useCommandCenterActions({
    sourceId: "session-done",
    enabled: () => Boolean(context().sessionID),
    actions: () => sessionDoneContributions(props.core, context()),
  });
  useCommandCenterActions({
    sourceId: "session-rewind",
    enabled: () => Boolean(context().sessionID),
    actions: () => rewindContributions(props.core, context()),
  });
  useCommandCenterActions({
    sourceId: "folder",
    enabled: () => {
      const c = context();
      return Boolean(c.serverId) && Boolean(c.panelDirectory) && !c.archived && (Boolean(c.sessionID) || c.routeKind === "folder");
    },
    actions: () => buildFolderContributions(props.core, context()),
  });
  effect(() => {
    // Keep a stale vcs answer from outliving a branch switch: re-read on every new route.
    route();
    vcsRequested.clear();
  });
  return <></>;
}
