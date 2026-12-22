// What the sidebar's rows, menus and shortcuts do. Covers session actions, navigation
// (openSidebarSession and the jump actions), agent copy menu items, the open-in-file-manager menu item,
// session rename, archiving and Remove worktree. Mutations go through the Core's HostStore.
import { Clipboard, computed } from "nsh";
import { AlertDialog } from "nsh/base";
import {
  errorMessage,
  isForceRequired,
  nodeNested,
  noteInteraction,
  sessionActivity,
  sessionIsRunning,
  sessionTitle,
  type HostStore,
  type SessionNode,
} from "../../core";
import { directoryContains, linkedWorktree } from "../../core/client/opencode/project-worktrees";
import {
  FINDER_TARGET,
  hasDesktopOpenBridge,
  holdMobileDrawerUntilShown,
  isCompact,
  isNative,
  mobilePanel,
  navigate,
  openDesktopTarget,
  registerActions,
  route,
  runAction,
  sameRoute,
  setFocusMode,
  showMobileAgent,
  type ActionAnchor,
  type Route,
} from "../../app";
import { confirmDialog, toast } from "../../ui";
import { openAddHost } from "../hosts";
import { openAddProject } from "../add-project";
import { showArchiveToast } from "../history/archive-undo";
import { inspectionArchiveQuestion } from "../history/logic/archive-question";
import { startNewSession } from "../palette";
import { openUsageModal, usageHostSelection } from "../usage";
import { resolveSessionTarget, sessionRowKey } from "./logic";
import type { SidebarState } from "./state";
import { touchLayout } from "./touch";
import { warmSession } from "./warm";

const operationErrors = {
  archive: "Failed to update session",
  pin: "Failed to update pin",
  read: "Failed to mark session as read",
  unread: "Failed to mark session as unread",
  worktree: "Failed to remove worktree",
} as const;

/**
 * Opens a session from the sidebar (openSidebarSession): leaves focus mode, warms the session on `host`
 * (warm.ts: its timeline opens, with the rows kept in memory already in it), shows it; an archived one opens
 * read-only (`?archived=1`, buildArchivedSessionRoute). On a phone the drawer stays until the chat shows its
 * rows, when it has them to show (`holdsDrawer`); the shell closes it otherwise.
 *
 * Rows kept in memory land in the timeline as it opens, in this turn, and one commit draws the screen with
 * them, so the switch navigates at once.
 */
export function openSidebarSession(serverId: string, sessionID: string, archived = false, host?: HostStore): void {
  // A switch is the user at work: the phone preload waits.
  noteInteraction();
  setFocusMode(false);
  warmSession(host, sessionID);
  const target: Route = { kind: "session", hostId: serverId, sessionId: sessionID, ...(archived ? { archived: true } : {}) };
  // The session on screen again: no route change closes the drawer (MobilePanels), so the press does, as the
  // source's `close()` runs for every press.
  if (sameRoute(route(), target)) {
    showMobileAgent();
    return;
  }
  if (!archived && holdsDrawer(host, sessionID)) holdMobileDrawerUntilShown({ hostId: serverId, sessionId: sessionID });
  navigate(target);
}

/**
 * A phone's open drawer over a switch to a chat that shows rows at once (the store's `showsAtOnce`): open with
 * rows, kept live, or settled with a page kept in memory or stored at its catalog entry. A running chat no one
 * holds, or one never kept, opens at once on "Loading conversation".
 */
function holdsDrawer(host: HostStore | undefined, sessionID: string): boolean {
  return isNative && isCompact() && mobilePanel().target === "agent-list" && !!host?.showsAtOnce(sessionID);
}

/** The session row's own activity (not rolled up), for the menu's availability. */
export function rowActivity(state: SidebarState, node: SessionNode) {
  const host = state.host(node);
  if (!host) return null;
  return sessionActivity({
    session: node.session,
    nested: nodeNested(node),
    status: host.sessionStatus(node.session.id),
    permissions: host.sessionPermissions(node.session.id),
    forms: host.sessionForms(node.session.id),
  });
}

/** What the row menu offers and what each item does (`useSessionActions`). */
export function sessionActions(state: SidebarState, node: () => SessionNode) {
  const pending = () => state.operation(node()) !== null;
  async function run(kind: keyof typeof operationErrors, action: () => Promise<void>) {
    if (pending()) return;
    // The row's cell may show another session by the time the action settles (the list recycles).
    const target = node();
    state.setOperation(target, kind);
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error) || operationErrors[kind]);
    }
    state.setOperation(target, null);
  }
  const hostOf = () => {
    const host = state.host(node());
    if (!host) throw new Error("Host is disconnected.");
    return host;
  };
  // The host's pin time of the chat, or null (session-actions.ts `pinnedAt`); an archived session is never pinned.
  const pinnedAt = () => state.host(node())?.sessionPinnedAt(node().session.id) ?? null;
  // A host that is away answers nothing: the actions that write to it are off until it is back.
  const online = () => !!state.host(node())?.connected();
  return {
    pending,
    online,
    // A nested child has no row of its own; only a top-level chat is pinned, and only a daemon that keeps
    // Wait for the host's marks snapshot before offering Pin.
    canPin: () => online() && !!state.host(node())?.pinsSupported() && !node().session.time.archived && !pending() && !nodeNested(node()),
    pinnedAt,
    pinned: () => pinnedAt() !== null,
    pinPending: () => state.operation(node()) === "pin",
    /** Archiving: the row shows the running ring and refuses presses. Marking done shows Done at once. */
    rowPending: () => state.operation(node()) === "archive",
    archiving: () => state.operation(node()) === "archive",
    markingDone: () => state.operation(node()) === "done",
    canMarkRead: () => {
      const activity = rowActivity(state, node());
      return activity === "attention" || activity === "failed";
    },
    /** `done.available && treeStatus === "idle"`: the session allows it and its subtree is quiet. */
    canMarkDone: () => state.model.canMarkDone(node()),
    /** Unread belongs to the parent's root; a nested child row has none to set. */
    canMarkUnread: () => !!state.host(node())?.canMarkUnread(node().session.id, nodeNested(node())),
    /** Rows never list archived sessions (the tree hides them), so this is always Archive. */
    archived: () => Boolean(node().session.time.archived),
    open: () => {
      if (pending()) return;
      const current = node();
      const selected = state.isSelected(current);
      const unread = rowActivity(state, current) === "attention" || rowActivity(state, current) === "failed";
      openSidebarSession(current.serverId, current.session.id, Boolean(current.session.time.archived), state.host(current));
      if (unread && selected) void run("read", () => hostOf().markRead(current.session.id, current.session));
    },
    markRead: () => void run("read", () => hostOf().markRead(node().session.id, node().session)),
    markUnread: () => void run("unread", () => hostOf().markUnread(node().session.id)),
    markDone: () => {
      if (pending()) return;
      const current = node();
      state.setOperation(current, "done");
      void hostOf()
        .markDone(current.session.id)
        .catch((error: unknown) => toast.error(errorMessage(error) || "Failed to mark session as done"))
        .finally(() => state.setOperation(current, null));
    },
    togglePin: () => void run("pin", () => hostOf().setPin(node().session.id, pinnedAt() === null)),
    canMovePin: (direction: "above" | "below") => online() && !pending() && state.model.canMovePin(node(), direction),
    movePin: (direction: "above" | "below") => void run("pin", () => state.model.movePin(node(), direction)),
    archive: () => void run("archive", () => archiveSession(state, node())),
    /** Only a session in one of a project's worktrees, never the project's own folder. */
    canRemoveWorktree: () => online() && !pending() && !!rowWorktree(state, node()),
    removeWorktree: () => {
      const target = rowWorktree(state, node());
      if (target) void run("worktree", () => removeWorktree(hostOf(), target));
    },
    copyId: () => copySessionId(node().session.id),
    /** Only the local daemon's folders open: a remote host's path names whatever sits here. */
    canOpenFolder: () => hasDesktopOpenBridge() && state.host(node())?.entry().kind === "local" && !!node().session.location.directory.trim(),
    openFolder: () => openInFileManager(node().session.location.directory),
    canRename: () => online() && !node().session.time.archived && !pending(),
    beginRename: () => {
      const current = node();
      // In place on a pointer layout; in the rename sheet on touch (useRowRename: `!isTouchPlatform`).
      state.setRename({
        rowKey: sessionRowKey(current),
        initialValue: current.session.title ?? "Untitled session",
        phase: "editing",
        ...(touchLayout() ? { sheet: current } : {}),
      });
    },
    /** The shortcut/palette rename (frame.tsx's AdaptiveRenameModal): always the sheet, never inline. */
    beginRenameSheet: () => {
      const current = node();
      state.setRename({
        rowKey: sessionRowKey(current),
        initialValue: current.session.title ?? "Untitled session",
        phase: "editing",
        sheet: current,
      });
    },
  };
}

export type SessionActions = ReturnType<typeof sessionActions>;

/**
 * Archive: inspect the tree (again with scope "local" when the host offers local recovery), ask only when
 * running work would stop, then archive what was confirmed and show the Archived toast with Undo
 * (history/archive-undo.ts).
 */
export async function archiveSession(state: SidebarState, node: SessionNode): Promise<void> {
  const host = state.host(node);
  if (!host) throw new Error("Host is disconnected.");
  const archived = await host.archiveBranch(node.session.id, async (inspection) => {
    const question = inspectionArchiveQuestion(inspection);
    return question ? confirmDialog(question) : true;
  });
  if (archived) showArchiveToast(host, [node.session.id]);
}

/** The worktree folder a row's session lies in and its project, as `worktree.remove` takes them. */
function rowWorktree(state: SidebarState, node: SessionNode): { projectID: string; directory: string } | undefined {
  return linkedWorktree(state.host(node)?.projects() ?? [], node.session.location.directory);
}

/**
 * The running sessions whose folder is in `directory`, and the running subagents of any session there, as a
 * sentence; "" for none. OpenCode removes the folder under them without refusing or stopping them.
 */
function runningThere(host: HostStore, directory: string): string {
  const there = host.sessions().filter((session) => directoryContains(directory, session.location.directory));
  const names = host
    .descendants(there)
    .filter((session) => sessionIsRunning(host.sessionStatus(session.id)))
    .map((session) => `${sessionTitle(session)}${session.parentID ? " (subagent)" : ""}`);
  if (!names.length) return "";
  const listed = names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", ");
  return `Still running there: ${listed}. Removing the folder does not stop ${names.length === 1 ? "it" : "them"}.`;
}

/**
 * Remove worktree: confirm, then OpenCode's worktree.remove. The question names what runs there, and the commits that
 * would go with the folder (on no branch, tag or remote), which it offers to keep under a new branch first. Git refuses
 * a checkout with modified or untracked files, so that answer asks again before removing it with force. The sidebar's
 * projects follow OpenCode's worktree.updated.
 */
export async function removeWorktree(host: HostStore, target: { projectID: string; directory: string }): Promise<void> {
  // A host that cannot say (an older daemon, a failed read) is not the same as nothing to lose.
  const commits = await host.git.unreachableCommits(target.directory).catch(() => null);
  const count = commits && !commits.error ? commits.count : undefined;
  const branch = count ? commits!.branch : undefined;
  const { action } = await AlertDialog.show({
    title: "Remove worktree?",
    description: [
      `Removing ${target.directory} deletes the folder and its checkout on ${host.name()}. Its sessions stay in the sidebar and History, without their folder.`,
      runningThere(host, target.directory),
      count === undefined ? "Its commits could not be checked: any on no branch, tag or remote would be lost." : "",
      branch
        ? `${count} ${count === 1 ? "commit there is" : "commits there are"} on no branch, tag or remote and would be lost. Keep as a branch saves them as ${branch}.`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    actions: [
      { id: "cancel", label: "Cancel", role: "cancel" },
      ...(branch ? [{ id: "keep", label: "Keep as a branch" }] : []),
      { id: "remove", label: "Remove", role: "destructive" },
    ],
    closeOnEscape: true,
    closeOnBackdropPress: true,
  });
  const keep = action === "keep" ? branch : undefined;
  if (!keep && action !== "remove") return;
  if (keep) {
    const kept = await host.git.checkoutBranch(target.directory, { branch: keep, create: true });
    if (kept.error) throw new Error(kept.error);
  }
  try {
    await host.api.removeWorktree({ ...target, force: false });
  } catch (error) {
    if (!isForceRequired(error)) throw error;
    const forced = await confirmDialog({
      title: "Remove anyway?",
      message: `${target.directory} has modified or untracked files. Removing it deletes them too.`,
      confirmLabel: "Remove anyway",
      destructive: true,
    });
    if (!forced) return;
    await host.api.removeWorktree({ ...target, force: true });
  }
  toast.show(keep ? `Worktree removed. Its commits are on ${keep}.` : "Worktree removed", { variant: "success" });
}

export function copySessionId(sessionID: string): void {
  void Clipboard.writeText(sessionID)
    .then(() => toast.copied("session ID"))
    .catch(() => toast.error("Copy failed"));
}

/**
 * Open in file manager: the desktop's Finder target, which reveals the folder (`open -R`). Offered only where
 * `hasDesktopOpenBridge()` (the Mac app) and for the local daemon's own paths.
 */
function openInFileManager(path: string): void {
  const trimmed = path.trim();
  if (!trimmed || !hasDesktopOpenBridge()) return;
  void openDesktopTarget({ editorId: FINDER_TARGET.id, workspacePath: trimmed }).catch(() => toast.error("Couldn't open folder"));
}

/** Ends an in-place rename: Enter and blur commit, Escape cancels (useSessionRowRename). */
export function commitRename(state: SidebarState, node: SessionNode, text: string): void {
  const current = state.rename();
  if (!current || current.rowKey !== sessionRowKey(node) || current.phase !== "editing") return;
  const title = text.trim();
  if (title.length === 0 || title === current.initialValue) {
    state.setRename(null);
    return;
  }
  const host = state.host(node);
  if (!host) {
    state.setRename(null);
    toast.error("Host is disconnected.");
    return;
  }
  state.setRename({ ...current, phase: "saving" });
  host.rename(node.session.id, title).then(
    () => {
      if (state.rename()?.rowKey === current.rowKey) state.setRename(null);
    },
    (error: unknown) => {
      state.setRename(null);
      toast.error(errorMessage(error) || "Could not rename session.");
    },
  );
}

/** A new session on `hostId` in `directory` ("" for none: buildNewSessionRoute). */
function newSession(hostId: string, directory: string): void {
  setFocusMode(false);
  navigate({ kind: "new", hostId, ...(directory ? { folder: directory } : {}) });
}

/**
 * The New session nav row: the route's host, else the sidebar's host
 * (`useUsageHostSelection`: the one Usage shows, else the oldest, `hostsByAge`), in the route's folder (a
 * session's, a folder route's, or the New session form's); with no host, add one.
 */
export function newSessionFromRoute(state: SidebarState): void {
  const current = route();
  const hostId = "hostId" in current && current.hostId ? current.hostId : usageHostSelection(state.core).serverId;
  if (!hostId) {
    addHost();
    return;
  }
  const directory =
    current.kind === "session"
      ? (state.core.host(current.hostId)?.session(current.sessionId)?.location.directory ?? "")
      : current.kind === "folder"
        ? current.folder
        : current.kind === "new"
          ? (current.folder ?? "")
          : "";
  newSession(hostId, directory);
}

/** Add host (useAddHost): the add host flow (src/features/hosts; its dialogs are mounted app-wide). */
export function addHost(): void {
  openAddHost();
}

/**
 * The footer's Hosts button (`openHosts(hostPickerRef)`): the shell's `hosts.open`, which the hosts
 * feature registers to show the host picker against the button. Settings › Saved hosts while no feature
 * registers it.
 */
export function openHosts(anchor?: ActionAnchor): void {
  if (!runAction("hosts.open", { source: "button", anchor })) navigate({ kind: "settings", page: "hosts" });
}

/**
 * Add project: the flow, then the chosen folder's route (`buildHostFolderRoute`). This
 * sidebar has no compact presentation, so there is no phone sidebar to hide first.
 */
export function addProject(): void {
  openAddProject({ onSelect: (hostId, directory) => navigate({ kind: "folder", hostId, folder: directory }) });
}

/** The Usage modal (`useOpenSidebarUsage`), as the footer's Usage line opens it. */
export function openUsage(): void {
  openUsageModal();
}

/** The host's page under Settings › Saved hosts. */
export function openHostSettings(hostId: string): void {
  navigate({ kind: "settings", page: "hosts", hostId });
}

/** The selected session's row node, wherever it sits in the tree. */
function selectedNode(state: SidebarState): SessionNode | null {
  const selection = state.selection();
  if (!selection) return null;
  const visit = (nodes: readonly SessionNode[]): SessionNode | null => {
    for (const node of nodes) {
      if (node.serverId === selection.serverId && node.session.id === selection.sessionID) return node;
      const found = visit(node.children);
      if (found) return found;
    }
    return null;
  };
  return visit(state.model.tree());
}

/**
 * Registers what the sidebar does from the keyboard while it is mounted: Cmd+1…9 and Cmd+[ / ]
 * (SidebarSessionNavigation), New session, and Archive / Rename / Mark as done on the selected
 * session. Returns the remover.
 */
export function registerSidebarActions(state: SidebarState): () => void {
  // One walk of the tree per selection or tree change, for the four `when`s below (each a walk of every row).
  const selected = computed(() => selectedNode(state));
  // A host that is away answers no write: Archive and Rename wait for it.
  const selectedOnline = () => {
    const node = selected();
    return node !== null && !!state.host(node)?.connected();
  };
  const forSelected = (run: (actions: SessionActions) => void) => () => {
    const node = selected();
    if (node) run(sessionActions(state, () => node));
  };
  const offRows = registerActions([
    // `startSession`: the route's host and folder, else the host chooser.
    { id: "session.new", run: () => startNewSession(state.core) },
    // keyWhen "always": Cmd+Shift+A also fires from the composer (its binding has no
    // focus restriction); NSH's Auto rule keeps mod+shift+a out of text inputs, so without this
    // the shortcut is dead whenever the composer has the focus.
    { id: "session.archive", keyWhen: "always", when: () => selectedOnline(), run: forSelected((a) => a.archive()) },
    {
      id: "session.mark-done",
      when: () => {
        const node = selected();
        return node !== null && sessionActions(state, () => node).canMarkDone();
      },
      run: forSelected((a) => a.markDone()),
    },
    {
      id: "session.rename",
      when: () => {
        const node = selected();
        return node !== null && !node.session.time.archived && selectedOnline();
      },
      // Cmd+Shift+R and the palette's Rename open the rename sheet (docs/keyboard-shortcuts.md);
       // only a sidebar row's own Rename edits in place (beginRename above).
      run: forSelected((a) => a.beginRenameSheet()),
    },
    // The Pin shortcut toggles the selected chat on a host that supports pins.
    {
      id: "session.pin",
      when: () => {
        const node = selected();
        return node !== null && sessionActions(state, () => node).canPin();
      },
      run: forSelected((a) => a.togglePin()),
    },
  ]);
  const offNav = registerSessionNavigation(state);
  return () => {
    offRows();
    offNav();
  };
}

/** Registers Cmd+1…9 and Cmd+[ / ] (SidebarSessionNavigation). Returns the remover. */
export function registerSessionNavigation(state: SidebarState): () => void {
  const go = (move: { index: number } | { delta: number }) => {
    const target = resolveSessionTarget(state.targets(), move, state.selection());
    if (target) openSidebarSession(target.serverId, target.sessionID, false, state.core.host(target.serverId));
  };
  return registerActions([
    {
      id: "session.navigate.index",
      run: (context) => {
        const digit = Number((context.keystroke ?? "").split("+").pop());
        if (Number.isInteger(digit) && digit >= 1 && digit <= 9) go({ index: digit - 1 });
      },
    },
    { id: "session.navigate.previous", run: () => go({ delta: -1 }) },
    { id: "session.navigate.next", run: () => go({ delta: 1 }) },
  ]);
}
