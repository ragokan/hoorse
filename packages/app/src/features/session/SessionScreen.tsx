// The session screen: `SessionScreen` and the layout of `ConnectedSessionContent` (the stream with the pending
// cards at its end, the notices and the question bar above the composer, the archived callout in the composer's
// place), plus `SessionInitialState`, `SessionReadFeedback` and `sessionAllowsWrites`.
import { cleanup, computed, effect, keymap, Scroll, signal, untracked, View, type ViewRef } from "nsh";
import {
  appDataActive,
  CHAT_COLUMN_SIDE_PADDING,
  cancelPathLinks,
  HEADER_INNER_HEIGHT,
  isCompact,
  isNative,
  KeyboardFillView,
  KeyboardTranslateView,
  navigate,
  openInSidePanel,
  openPathLink,
  registerAction,
  releaseMobileDrawerHold,
  rememberLastRoute,
  runSessionAction,
  type RouteOf,
  type ScreenProps,
  safeInsets,
  sessionActionState,
  shellHosts,
  sidebarDocked,
  sidebarWidth,
  sidePanelShowing,
  startupRestoredRoute,
  type SidePanelScope,
  useKeptScreen,
  usePageShown,
  usePaneFocus,
  viewportWidth,
} from "../../app";
import { selectSidePanelTab, setFixedTabShown, sidePanel, WORK_TAB_ID } from "../../app/panels/side-panel-store";
import {
  createMessageID,
  type DemandLease,
  errorMessage,
  type HostStore,
  isNotFound,
  MESSAGE_PAGE_SIZE,
  type LeaseState,
  type SessionInfo,
  useCore,
  worktreeOwner,
} from "../../core";
import { hostOverview } from "../../core/ext/host-overview";
import { settingsWritesAllowed } from "../../core/ext/settings/version";
import { Alert, AnchoredPopup, cx, FileIcon, HeavierTextProvider, Icon, UiText } from "../../ui";
import { Composer, composerTrackControlClearance, composerTrackRailHeight, composerTrackTailClearance, draftForAttachment, sessionAgentControls, useComposerDock } from "../composer";
import type { FileDropSink } from "../composer/attachments";
import { cancelTreeDrag, registerTreeDragDrop, resolveFolderFileDrop, treeDrag, type FolderFileDragPayload } from "../composer/folder-drag";
import { showArchiveToast } from "../history/archive-undo";
import { useCommandCenterActions } from "../palette";
import { actionKeys } from "../palette/logic/catalog";
import { AgentStreamView, type AgentStreamController } from "../timeline/stream/agent-stream-view";
import { hasPendingInputs, PendingInputs, type PendingInputsProps } from "../timeline/cards/pending-inputs";
import { formDrafts } from "../timeline/cards/form-drafts";
import { createTimelineViewState, type TimelineEnvironment } from "../timeline/view-state";
import { createCommandHints } from "./command-hints";
import { EmptySessionStarters } from "./empty-starters";
import { ArchiveExitPending } from "./archive-exit-pending";
import { ArchivedSessionCallout } from "./archived-callout";
import { compactHeaderFloats, FLOATING_HEADER_FADE_OVERHANG, FloatingHeaderFade, SessionHeader, type WorkHeaderChrome } from "./header";
import { confirmSessionArchive, ManagedSideChatActions, managedSideChatAnswer, NewSideChatButton, sessionSideChats } from "./side-chat";
import { composerSending, forkMenuShown, provideSessionRewind, sessionForkHandler, sessionRewindHandler } from "./turn-actions";
import { MissingFolderNotice, PoolResumeNotice, SessionRevertNotice, SessionServiceNotice } from "./notices";
import {
  cardHidden,
  setCardHidden,
  useWorkSummary,
  workButtonAction,
  workPlacement,
  WorkCard,
  workCardStateReady,
  WORK_CARD_GAP,
  WORK_CARD_RIGHT,
  WORK_CARD_TOP,
  WORK_CARD_WIDTH,
  type WorkPlacementInput,
} from "../work";
import {
  AgentLoadErrorView,
  AgentMissingState,
  HistorySyncOverlay,
  SessionUnavailableState,
  sessionReadFailureMessage,
  TimelineSyncStatus,
  UnknownHostState,
} from "./states";

/** The dock's flexShrink weight: it shrinks before the composer's input (see the dock below). */
const DOCK_SHRINK_WEIGHT = 1000;

/** The route's session; a different host or session makes a new view (with its own timeline). */

export function SessionScreen(props: ScreenProps<"session">) {
  const core = useCore();
  const key = () => `${props.route.hostId}\n${props.route.sessionId}\n${props.route.archived === true}`;
  return (
    <Each of={[key()]} key={(value) => value}>
      {() => {
        const hostId = untracked(() => props.route.hostId);
        const sessionId = untracked(() => props.route.sessionId);
        const archivedOpen = untracked(() => props.route.archived === true);
        return (
          <If when={core.host(hostId)} else={<UnknownHostState label={hostId} />}>
            {(host) => <SessionView host={host()} hostId={hostId} sessionId={sessionId} archivedOpen={archivedOpen} />}
          </If>
        );
      }}
    </Each>
  );
}

/** archiveFolder: the folder a new session starts in after this one is archived (its project's, else none). */
function archiveFolder(host: HostStore, info: SessionInfo): string | undefined {
  const directory = info.location.directory;
  // Native shares `global` across empty Git folders; its first listed root is not the owner.
  if (info.projectID === "global") return directory;
  const projects = host.projects();
  const project = projects.find((entry) => entry.id === info.projectID) ?? worktreeOwner(projects, directory);
  return project?.canonical;
}

export interface SessionViewProps {
  host: HostStore;
  hostId: string;
  sessionId: string;
  /** History's read-only open of an archived session (`route.archived`). */
  archivedOpen?: boolean;
  /**
   * A side chat or a session tab in the folder's side panel (`SideChatContent`): no header,
   * read while its tab shows (`active`), and none of the route's archive exit. With a parent it works in the
   * panel's folder; without one (`parentSessionId` null: a session of another folder) in its own
   * (no inherited scope).
   */
  panel?: { scope: SidePanelScope; parentSessionId: string | null; active: () => boolean };
}

export function SessionView(props: SessionViewProps) {
  const host = props.host;
  const work = useWorkSummary(props.hostId, props.sessionId);
  const timeline = host.openSession(props.sessionId);
  cleanup(() => timeline.release());
  // `reads.info`: a session the live catalog doesn't list (archived, or not listed yet) is read on its own.
  const record = signal<SessionInfo | undefined>(undefined);
  const missing = signal(false);
  let disposed = false;
  let reading = false;
  cleanup(() => (disposed = true));
  effect(() => {
    if (timeline.info() || record() || missing() || !host.connected()) return;
    untracked(() => {
      if (reading) return;
      reading = true;
      host
        .readWhileCreated(props.sessionId, () => host.api.getSession(props.sessionId))
        .then((value) => {
          if (!disposed && value?.id) record.set(value);
        })
        .catch((error: unknown) => {
          if (!disposed && isNotFound(error)) missing.set(true);
        })
        .finally(() => (reading = false));
    });
  });
  const info = computed(() => timeline.info() ?? record());
  // An optimistic archive still asks or commits: the row leaves the sidebar at once, but this screen
  // stays live and does not leave until the host commits the archive (or the rollback restores it).
  const archived = () => !!info()?.time.archived && !host.archivePending(props.sessionId);
  const connected = () => host.connected();
  const notFound = () => (missing() && !info()) || (timeline.state() === "error" && timeline.notFound());
  const inherited = props.panel && props.panel.parentSessionId !== null ? props.panel.scope : null;
  const folder = () => (inherited ? inherited.folder : archived() ? null : shellHosts().sessionFolder(props.hostId, props.sessionId));
  // The same folder is the same scope: a session update (each streamed part) doesn't make a new one for its readers.
  const scope = computed(
    (): SidePanelScope | null => {
      if (inherited) return inherited;
      const path = folder();
      return path ? { hostId: props.hostId, folder: path, sessionId: props.sessionId } : null;
    },
    { equals: (a, b) => a === b || (!!a && !!b && a.folder === b.folder && a.hostId === b.hostId && a.sessionId === b.sessionId) },
  );
  // A side chat reads while its tab shows; the route's session while it is on screen.
  const viewActive = () => props.panel?.active() ?? true;
  // A session screen kept hidden (navigation/screens.tsx SessionPages) or under Settings leaves the route alone.
  const pageShown = usePageShown();
  // A kept screen whose chat grows a page while hidden leaves: its timeline then trims as a left chat's does
  // (SessionTimeline.setAway), and showing it again builds it anew.
  const kept = useKeptScreen();
  if (kept) {
    const length = computed(() => timeline.messages().length);
    let hiddenAt: number | null = null;
    effect(() => {
      if (!kept.hidden()) return void (hiddenAt = null);
      hiddenAt ??= length();
      if (length() - hiddenAt >= MESSAGE_PAGE_SIZE) kept.leave();
    });
  }
  // `useSessionDemandLease`: the session on the host's event stream while the app is seen, once its info
  // names its folder (an unseen session's info read supplies it: a lease before that answer starts a snapshot
  // the folder's arrival cancels and repeats). Its live folder has a lease of its own, so a folder the host
  // refuses as gone is rolled back alone and the session stays leased; it is left out once the folder's
  // identity says it is missing.
  const liveDirectory = computed(() => (archived() ? undefined : info()?.location.directory));
  const leaseSession = computed(() => appDataActive() && viewActive() && !!info());
  const leaseFolder = computed(() => {
    const directory = liveDirectory();
    return appDataActive() && viewActive() && directory && host.folderIdentity(directory) !== null ? directory : null;
  });
  const lease = signal<DemandLease | null>(null);
  effect(() => {
    if (!leaseSession()) return;
    const own = untracked(() => host.lease({ sessions: [props.sessionId] }));
    lease.set(own);
    return () => {
      own();
      if (untracked(lease) === own) lease.set(null);
    };
  });
  effect(() => {
    const directory = leaseFolder();
    if (!directory) return;
    return untracked(() => host.lease({ folders: [directory] }));
  });
  const leaseState = (): LeaseState => lease()?.state() ?? { phase: "released" };
  // `sessionAllowsWrites`: connected, leased, the session read, not archived, not deleted, and the OpenCode service
  // ready and connected at a supported version (`serviceAllowsWrites`: no tunnel `versionMismatch`; an older or
  // stopped service, or one still being checked, takes no changes).
  const overview = hostOverview(host);
  cleanup(overview.retain());
  const serviceAllowsWrites = () => settingsWritesAllowed(overview.opencode.state(), host.versionMismatch()).allowed;
  const writable = () => connected() && leaseState().phase === "active" && !!info() && !archived() && !notFound() && serviceAllowsWrites();
  let stream: AgentStreamController | undefined;
  // "Jump to earlier prompt" (⌘⌥G) belongs to the session on screen while its pane has the folder's focus.
  const pane = usePaneFocus();
  cleanup(registerAction({ id: "session.prompt-jump", when: () => !!info() && pane.focused(), run: () => stream?.openPromptJump() }));
  // The same picker through Search (Cmd+K), the touch entry point (jump-picker.tsx): listed while
  // this session's pane is focused, so phones reach it from the sidebar's Search row as well.
  useCommandCenterActions({
    sourceId: `prompt-jump:${props.sessionId}`,
    enabled: () => !!info() && pane.focused(),
    actions: () => [
      {
        id: "jump",
        group: "folder",
        groupRank: -1,
        rank: 19,
        keywords: ["jump", "earlier", "prompt", "search", "message"],
        visibility: "query" as const,
        run: () => stream?.openPromptJump(),
        presentation: {
          kind: "action" as const,
          title: "Jump to earlier prompt",
          sectionTitle: "Session",
          shortcutKeys: actionKeys("session.prompt-jump"),
        },
      },
    ],
  });

  // useArchivedOpen: a read-only open keeps the archived session until this visit sees it go from
  // archived to live (an Unarchive, here or elsewhere). Then it is the last session again
  // (rememberLastRoute), and a later archive leaves like any other.
  const availability = () => {
    const value = info();
    return value ? (value.time.archived ? "archived" : "live") : undefined;
  };
  const sawArchived = signal(false);
  const released = signal(false);
  effect(() => {
    const now = availability();
    untracked(() => {
      if (now === "archived") sawArchived.set(true);
      if (now === "live" && sawArchived()) released.set(true);
    });
  });
  const readOnly = () => !!props.archivedOpen && !released();
  effect(() => {
    if (props.panel || !pageShown() || !props.archivedOpen || !released() || availability() !== "live") return;
    untracked(() => rememberLastRoute({ kind: "session", hostId: props.hostId, sessionId: props.sessionId, archived: true }));
  });
  // The archive exit (`exit = active && archived && !pending && !readOnly`): an archived session on a plain
  // route, archived while on screen (/exit, the sidebar, another client) or already archived when it opened, is
  // replaced by a new session in its project, which becomes the last route. History, the sidebar and the Command
  // Center open archived sessions read-only (`archived: true`), which stay. The exit waits for the destination
  // folder (archiveDestination): the project's read, then the folder identity for a project the catalog
  // does not name; until then ArchiveExitPending shows, with Retry when the read failed. A launch that restored
  // this session defers the exit until the host's fresh catalog settles (startupPending): a cached
  // live chat is not proof the archive is stale.
  const startupPending = signal(
    untracked(() => {
      const restored = startupRestoredRoute();
      return !!restored && restored.kind === "session" && restored.hostId === props.hostId && restored.sessionId === props.sessionId;
    }),
  );
  effect(() => {
    if (host.phase() === "ready") startupPending.set(false);
  });
  const archiveExit = () => !props.panel && archived() && !readOnly() && !startupPending();
  const archiveDestination = computed((): { ready: boolean; folder?: string; error?: unknown } => {
    const value = info();
    if (!value) return { ready: false };
    const folder = archiveFolder(host, value);
    if (folder !== undefined) return { ready: true, folder };
    if (!host.connected()) return { ready: false };
    if (host.foldersLoading()) return { ready: false };
    const error = host.projectsError();
    if (error !== null && error !== undefined) return { ready: false, error };
    const identity = host.folderIdentity(value.location.directory);
    if (identity === undefined) return { ready: false };
    return { ready: true, folder: identity ? identity.directory : undefined };
  });
  const archiveWaiting = () => archiveExit() && !archiveDestination().ready;
  const projectsRetrying = signal(false);
  let exited = false;
  let sawLiveSession = false;
  effect(() => {
    const value = info();
    // A side chat archived elsewhere leaves its owner's list, which closes its tab.
    if (props.panel || exited || !value || readOnly() || startupPending() || !pageShown()) return;
    if (!archived()) {
      sawLiveSession = true;
      return;
    }
    const destination = archiveDestination();
    if (!destination.ready) return;
    exited = true;
    untracked(() => {
      const target: RouteOf<"new"> = {
        kind: "new",
        hostId: props.hostId,
        ...(destination.folder ? { folder: destination.folder } : {}),
        draftId: `archive-${createMessageID()}`,
      };
      rememberLastRoute(target);
      navigate(target, { replace: true, startupReplacement: !sawLiveSession });
    });
  });

  // Hidden/nested sessions: a route naming a session with a
  // visible ancestor — a subagent behind its parent, a Side chat behind its owner — opens the ancestor
  // instead, with this session as a tab in the ancestor's side panel. Every arrival lands here (deep
  // links, notification taps, the palette's pasted ID, the restored last route), and this route
  // component decides it. The chain follows parentID only: a plain
  // fork's `fork.sessionID` is not ancestry, so "Fork to a new session" stays a main-column session; a
  // Side chat redirects only when its owner lists it. A session whose chain is not in the catalog yet
  // waits for it (the reads below track the catalog), showing a loading state meanwhile; an archived
  // read-only open and a chain through an archived ancestor stay main-column sessions.
  const hiddenAncestor = computed((): string | null => {
    if (props.panel || props.archivedOpen) return null;
    const value = info();
    if (!value || value.time.archived) return null;
    let ancestor: string | null = value.parentID ?? null;
    if (!ancestor && value.fork?.sessionID) {
      const owner = host.sideChats(value.fork.sessionID);
      if (owner.phase === "ready" && owner.data.sessionIDs.includes(props.sessionId)) ancestor = value.fork.sessionID;
      else return null;
    }
    if (!ancestor) return null;
    const seen = new Set([props.sessionId]);
    for (;;) {
      if (seen.has(ancestor)) return null;
      seen.add(ancestor);
      const next = host.session(ancestor);
      if (!next || next.time.archived) return null;
      if (!next.parentID) return ancestor;
      ancestor = next.parentID;
    }
  });
  let hiddenRedirected = false;
  effect(() => {
    const ancestor = hiddenAncestor();
    if (!ancestor || hiddenRedirected || !pageShown()) return;
    const folder = shellHosts().sessionFolder(props.hostId, ancestor);
    if (!folder) return;
    hiddenRedirected = true;
    untracked(() => {
      const childFolder = shellHosts().sessionFolder(props.hostId, props.sessionId);
      openInSidePanel({
        scope: { hostId: props.hostId, folder, sessionId: ancestor },
        target: {
          kind: "session",
          hostId: props.hostId,
          sessionID: props.sessionId,
          ...(childFolder && childFolder !== folder ? { independent: true as const } : {}),
        },
      });
      navigate({ kind: "session", hostId: props.hostId, sessionId: ancestor }, { replace: true });
    });
  });
  // The reply's rewind and fork (`revertUserMessage`, `forkAssistantTurn`): while the session
  // takes writes and its composer isn't sending; a rewind also waits for the turn to end (`canRewind`).
  const ref = { hostId: props.hostId, sessionId: props.sessionId };
  const pendingAction = () => sessionActionState(ref).pending;
  const actionsWritable = () => writable() && !composerSending(ref);
  // `liveSelection`: the composer's agent and model, for a transcript fork's new-session draft.
  const controls = sessionAgentControls({ host: () => host, sessionId: props.sessionId, disabled: () => true, onError: () => undefined });
  const rewind = sessionRewindHandler({ host, ref, scrollToBottom: () => stream?.scrollToEnd(true) });
  const forkTurn = sessionForkHandler({
    host,
    ref,
    info,
    selection: () => ({
      agent: controls.model.selectedAgent(),
      model: controls.model.selectedModel(),
      permissions: controls.selectedPermissions(),
    }),
    writable: actionsWritable,
  });
  const offeredRewind = () => (actionsWritable() && host.canRewind(props.sessionId) ? rewind : undefined);
  // frame.tsx `archive` (the compact header menu's Archive): the archive exit below then leaves the session.
  const archive = () =>
    void runSessionAction(ref, "Archiving", async () => {
      const archived = await host.archiveBranch(props.sessionId, (inspection) => confirmSessionArchive(props.sessionId, inspection));
      if (archived) showArchiveToast(host, [props.sessionId]);
    });
  cleanup(provideSessionRewind(ref, offeredRewind));

  // The route's session owns its side chats: the panel's tabs, `session.side-chat` and the header's button.
  const sideChats = props.panel
    ? null
    : sessionSideChats({
        host,
        hostId: props.hostId,
        sessionId: props.sessionId,
        scope,
        writable: actionsWritable,
        archived,
        messages: () => timeline.messages(),
      });

  const cwd = () => folder() ?? info()?.location.directory;
  const env: TimelineEnvironment = {
    host,
    timeline,
    view: createTimelineViewState(),
    cwd,
    writable,
    rewind: offeredRewind,
    forkTurn: () => (actionsWritable() && forkMenuShown(pendingAction()) ? forkTurn : undefined),
    actionPending: () => pendingAction() !== null,
    // The inline path opener: a file opens in the folder's
    // side panel, a folder inside it is revealed in Files, one outside it opens the host's folder route.
    openFile: (path, lines) =>
      void openPathLink({ hostId: props.hostId, folder: scope()?.folder ?? null, sessionId: scope()?.sessionId ?? null, path, ...lines }),
    openSession: (id) => navigate({ kind: "session", hostId: props.hostId, sessionId: id }),
    commandHints: createCommandHints({ host, hostId: props.hostId, sessionId: props.sessionId, directory: cwd, enabled: writable }),
  };
  // The opener is cancelled as the stream goes inactive (a pending open lands nowhere).
  cleanup(cancelPathLinks);

  // `renderSessionRequests`: the pending permission and question cards at the transcript's end. The route's chat
  // answers the folder's questions too; on compact a side panel's says where they are answered.
  const requests: PendingInputsProps = {
    host,
    timeline,
    get writable() {
      return writable();
    },
    includeGlobalForms: !props.panel,
    get compact() {
      return isCompact();
    },
  };
  // A form answered or cancelled from another client leaves its draft behind; a chat that was released
  // while it was pending meets that here, on its next mount, once its pending read is ready (the
  // source screen settle against its forms read being ready). Folder-wide forms keep their session
  // id global and are not settled against this chat's list.
  effect(() => {
    if (timeline.state() !== "ready") return;
    formDrafts.settle(
      props.hostId,
      props.sessionId,
      timeline.forms().map((form) => form.id),
    );
  });
  const pendingRequests = {
    shown: () => hasPendingInputs(requests),
    render: () => (
      <PendingInputs
        host={host}
        timeline={timeline}
        writable={requests.writable}
        includeGlobalForms={requests.includeGlobalForms}
        compact={requests.compact}
      />
    ),
  };

  // The managed Side chat stream footer: a panel session the owner lists as a Side chat ends
  // its stream with the last completed turn's Copy / Send to main chat.
  const managedFooter = props.panel?.parentSessionId
    ? {
        shown: () =>
          managedSideChatAnswer({
            host,
            parentSessionID: props.panel!.parentSessionId!,
            sessionId: props.sessionId,
            snapshot: timeline.stream(),
          }) !== null,
        render: () => (
          <ManagedSideChatActions
            host={host}
            hostId={props.hostId}
            parentSessionID={props.panel!.parentSessionId!}
            sessionId={props.sessionId}
            snapshot={() => timeline.stream()}
          />
        ),
      }
    : undefined;
  // While the composer's tracks bar shows over the transcript's bottom edge, the transcript keeps its tail and its
  // Scroll to bottom clear of it.
  const tracksVisible = signal(false);
  const tracksShown = () => tracksVisible() && !archived();
  const editorFullscreen = signal(false);
  const fullscreen = () => editorFullscreen() && !archived();
  // The empty session's starting points (empty-starters.tsx): while the chat can write (not
  // fullscreen, where its composer covers the stream) and its draft is still empty — no text, no
  // attachment, restored or typed. The mounted composer adopts this draft as its own, so the rows
  // read the same draft the input writes; a first message sent fills the stream and ends the empty state.
  const starterDraft = draftForAttachment(props.hostId, props.sessionId);
  const emptyStartersShown = () =>
    writable() && !fullscreen() && starterDraft.hydrated() && starterDraft.text() === "" && starterDraft.files().length === 0;
  const dock = useComposerDock();
  // The lane pads the dock's bottom on every platform (paddingBottom 16 on the web; the safe area, never less
  // than 16, on native), so the capacity leaves that room too.
  const inlineCapacity = () => {
    const capacity = dock.capacity();
    return capacity === undefined ? undefined : Math.max(0, capacity - dock.padding());
  };
  const inlineLaneHeight = signal(0);
  // The Work shell: the session's summary drives the fixed Work tab's visibility, the header's
  // Work button and popover host, the phone toggle's count and the compact menu's Work item. Only
  // the main session route draws the column and popover (a panel session has its own Work tab).
  // useWorkSummary observes the model (work.state's first read); the fixed Work tab follows its content.
  effect(() => {
    const current = scope();
    if (!current || current.sessionId !== props.sessionId) return;
    setFixedTabShown(current, WORK_TAB_ID, work.hasContent());
  });
  const popoverOpen = signal(false);
  let workAnchor: ViewRef | null = null;
  const workBodyHeight = signal(0);
  const workInput = (): WorkPlacementInput => {
    const current = scope();
    return {
      hasContent: work.hasContent(),
      compact: isCompact(),
      panelShowing: current ? sidePanelShowing(current) : false,
      contentWidth: viewportWidth() - (sidebarDocked() ? sidebarWidth() : 0),
      cardHidden: cardHidden(props.hostId, props.sessionId),
    };
  };
  // No card, column or button until the saved per-session card state has landed: the first one drawn is in its saved state.
  const workPlace = () => (props.panel || !workCardStateReady() ? "none" : workPlacement(workInput()));
  const workCardVisible = () => {
    const place = workPlace();
    if (place === "column") return !fullscreen();
    if (place === "popover") return popoverOpen();
    if (place === "panel-tab") {
      const current = scope();
      return !!current && sidePanelShowing(current) && sidePanel(current).activeTabId === WORK_TAB_ID;
    }
    return false;
  };
  effect(() => {
    const place = workPlace();
    if (place === "popover") return;
    if (untracked(popoverOpen)) popoverOpen.set(false);
  });
  const workColumnMaxHeight = () => {
    const height = workBodyHeight();
    const composer = inlineLaneHeight();
    return height > 0 && composer > 0 ? Math.max(0, height - WORK_CARD_TOP - composer - WORK_CARD_GAP) : undefined;
  };
  const workChrome: WorkHeaderChrome | undefined = props.panel
    ? undefined
    : {
        count: () => work.count(),
        hasContent: () => work.hasContent(),
        placement: workPlace,
        visible: workCardVisible,
        press: () => {
          const action = workButtonAction(workInput());
          if (action === "select-tab") {
            const current = scope();
            if (current) selectSidePanelTab(current, WORK_TAB_ID);
          } else if (action === "toggle-column") setCardHidden(props.hostId, props.sessionId, !cardHidden(props.hostId, props.sessionId));
          else if (action === "open-popover") popoverOpen.set(!popoverOpen());
        },
        openTab: () => {
          const current = scope();
          if (current) openInSidePanel({ scope: current, target: { kind: "work" } });
        },
        anchor: (node) => {
          workAnchor = node;
        },
      };
  // The file drop zone on the session screen: the composer registers
  // its sink while mounted, so an archived (read-only) session has none and shows no overlay.
  const dropSink = signal<FileDropSink | null>(null);
  const draggingFiles = signal(false);
  // The entire session is a target, like the OS-drop backdrop. Each view measures its own
  // root; the same surface position also anchors the pointer preview.
  let sessionRootRef: ViewRef | null = null;
  const rootPage = signal({ x: 0, y: 0 });
  const canDropTreeFile = (payload: FolderFileDragPayload) => {
    const destination = scope();
    return viewActive() && !!dropSink()?.canDrop() && !!destination &&
      !!resolveFolderFileDrop(payload, { serverId: destination.hostId, folderId: destination.folder });
  };
  const target = registerTreeDragDrop({
    canDrop: canDropTreeFile,
    drop: (payload) => dropSink()?.drop({ uris: [], files: [], folderFiles: [payload] }),
  });
  cleanup(target.dispose);
  const treeDragHere = computed(() => {
    const drag = treeDrag();
    return drag && canDropTreeFile(drag.payload) ? drag : null;
  });
  effect(() => {
    const drag = treeDragHere();
    if (!drag) return;
    let measuring = true;
    void sessionRootRef?.measure().then((measured) => {
      if (!measuring || !measured) return;
      const point = measured.pagePosition;
      rootPage.set(point);
      target.setBounds(drag, {
        x: point.x,
        y: point.y,
        width: measured.bounds.size.width,
        height: measured.bounds.size.height,
      });
    }, () => {});
    return () => {
      measuring = false;
      target.setBounds(drag, null);
    };
  });
  effect(() => {
    if (!treeDragHere()) return;
    return keymap.bind("escape", () => cancelTreeDrag(), { when: "always", overFocused: true });
  });
  const headerHeight = signal(props.panel ? 0 : HEADER_INNER_HEIGHT);
  // The compact header floats over the transcript on iOS and Android (FloatingHeaderLayout); a fullscreen
  // editor covers it, and the transcript then needs no room under it.
  const headerFloats = () => !props.panel && compactHeaderFloats() && !fullscreen();
  const topOverlayInset = () => (headerFloats() ? headerHeight() : 0);
  // The stream's keyboard lift: the layout offset it is drawn with (keyboardLayoutOffset, `top: -lift`). The empty state follows it.
  const streamKeyboardLift = () => Math.max(0, -(dock.keyboardLayoutOffset(!archived())?.top ?? 0));
  const screenSize = signal({ width: 0, height: 0 });
  effect(() => {
    const { width, height } = screenSize();
    // A floating header lies over the composer's viewport, which keeps that room, fullscreen or not.
    const floats = !props.panel && compactHeaderFloats();
    dock.measure({ width, height: height - (floats ? 0 : headerHeight()) });
  });
  // While the chat outline rail shows, the composer's lane (its column, tracks bar and dock, or
  // the archived callout) takes the chat column's gutters in place of its own 16 (CHAT_COLUMN_SIDE_PADDING).
  const railInsets = signal<{ left: number; right: number } | null>(null);
  const laneStyle = () => {
    const insets = railInsets();
    return insets ? { paddingLeft: insets.left - CHAT_COLUMN_SIDE_PADDING, paddingRight: insets.right - CHAT_COLUMN_SIDE_PADDING } : undefined;
  };

  // A read the connection ended is no failure: it stays loading and reads again once the host is back,
  // so the card shows only what the host answered.
  const readFailure = () => (info() && timeline.state() !== "loading" ? sessionReadFailureMessage(timeline.error(), timeline.notFound()) : null);
  const retry = () => void timeline.load();
  const firstRead = () => timeline.state() === "loading" && timeline.messages().length === 0;
  // The chat's sync toast while it is on screen. The screen's
  // own read of the session counts for archived: History's open of one the catalog doesn't list.
  const sync = computed(() => (archived() ? null : timeline.syncState(viewActive())));
  // A phone's drawer held over the switch (the sidebar's `holdMobileDrawerUntilShown`) starts closing in the
  // commit that shows this chat's rows, or its page settled empty:
  // the close is a native animation, so it needs no later frame. Rows in memory show in the screen's first.
  const drawn = computed(() => timeline.messages().length > 0 || timeline.state() === "ready");
  effect(() => {
    if (drawn()) releaseMobileDrawerHold({ hostId: props.hostId, sessionId: props.sessionId });
  });

  const body = () =>
    // While the hidden-session redirect is pending, show its loading state, not this chat for a frame.
    hiddenAncestor() ? (
      <View class="flex-1 items-center justify-center p-6" testID="hidden-session-opening">
        <UiText size="sm" color="foreground-muted">
          Loading this session…
        </UiText>
      </View>
    ) : (
    <If
      // A deleted session wins over a transcript the app kept for it: its reads answer not found, so
      // the cached rows must not keep the chat on screen (SessionTimeline.notFound).
      when={!notFound() && (info() || timeline.messages().length > 0)}
      else={
        // `SessionInitialState`: no session to render yet.
        <If
          when={!notFound()}
          else={<AgentMissingState />}
        >
          <If
            when={connected() && timeline.state() === "error"}
            else={<SessionUnavailableState hostId={props.hostId} label={host.name()} status={host.link.status()} lastError={host.error()} />}
          >
            <AgentLoadErrorView message={timeline.error() ?? ""} onRetry={retry} />
          </If>
        </If>
      }
    >
      <KeyboardTranslateView
        class="relative min-h-0 flex-1"
        enabled={!archived() && !isNative}
        keyboardGap={dock.keyboardGap()}
        style={dock.keyboardLayoutOffset(!archived())}
      >
        <View class="min-h-0 flex-1" accessibilityElementsHidden={fullscreen()}>
          <HeavierTextProvider>
          <AgentStreamView
            env={env}
            controller={(controller) => (stream = controller)}
            bottomOverlayTailClearance={tracksShown() ? composerTrackTailClearance() : 0}
            bottomOverlayControlClearance={tracksShown() ? composerTrackControlClearance() : 0}
            bottomOverlayRailHeight={tracksShown() ? composerTrackRailHeight() : 0}
            onColumnInsetsChange={(insets) => railInsets.set(insets)}
            topOverlayInset={topOverlayInset()}
            keyboardLift={streamKeyboardLift()}
            pendingRequests={pendingRequests}
            footer={managedFooter}
            emptyStarters={{ shown: emptyStartersShown, render: () => <EmptySessionStarters hostId={props.hostId} sessionId={props.sessionId} /> }}
          />
          </HeavierTextProvider>
          <If when={firstRead()}>
            <HistorySyncOverlay />
          </If>
          <TimelineSyncStatus sync={sync()} topInset={topOverlayInset()} />
        </View>
      </KeyboardTranslateView>
      <If when={fullscreen()}>
        <View style={{ height: inlineLaneHeight() }} />
      </If>
      <KeyboardFillView
        fill={fullscreen() || archived() || isNative}
        keyboardGap={dock.keyboardGap()}
        class={fullscreen() ? "absolute inset-0 z-20 flex-col bg-surface1" : "relative z-10 w-full min-h-0 shrink"}
        style={fullscreen() ? dock.fullscreenPadding() : [
          laneStyle(),
          { paddingBottom: dock.padding() },
          isNative ? { marginLeft: isCompact() ? safeInsets().left : 0, marginRight: isCompact() ? safeInsets().right : 0 } : undefined,
          dock.keyboardLayoutOffset(!archived()),
        ]}
      >
        <View
          class={cx("w-full min-h-0", fullscreen() ? "flex-1" : "shrink")}
          testID="session-composer-lane"
          onLayout={(e) => {
            if (!untracked(fullscreen)) inlineLaneHeight.set(e.bounds.size.height + dock.padding());
          }}
        >
          <If when={!archived()} else={<ArchivedSessionCallout host={host} sessionId={props.sessionId} />}>
            <Composer
              hostId={props.hostId}
              sessionId={props.sessionId}
              autoFocus
              onSent={() => stream?.scrollToEnd(true)}
              registerDropSink={(sink) => dropSink.set(sink)}
              onTracksChange={(visible) => tracksVisible.set(visible)}
              fullscreen={fullscreen}
              setFullscreen={editorFullscreen.set}
              inlineCapacity={inlineCapacity()}
              writable={writable}
              dock={
                // screen.tsx `renderSessionComposerFeedback`: the notices scroll (`requestsScroll`) right above the composer.
                // They give up their height before the input does: Yoga shares an overflow by flexShrink × size, so a weight
                // this far above the input's 1 leaves the input its height until they are down to nothing.
                <Scroll class="min-h-0" style={{ flexShrink: DOCK_SHRINK_WEIGHT }} contentClass="gap-2" keyboardShouldPersistTaps="handled" testID="session-requests">
                  <SessionServiceNotice host={host} />
                  <PoolResumeNotice host={host} hostId={props.hostId} sessionID={props.sessionId} status={() => timeline.status()} writable={writable} />
                  <If when={readFailure()}>
                    {(message) => <AgentLoadErrorView message={message()} onRetry={retry} inline />}
                  </If>
                  <MissingFolderNotice host={host} directory={() => info()?.location.directory} />
                  <If when={leaseState().phase === "error" ? (leaseState() as Extract<LeaseState, { phase: "error" }>).error : null}>
                    {(error) => <Alert variant="error" description={errorMessage(error())} testID="session-lease-error" />}
                  </If>
                  <SessionRevertNotice hostId={props.hostId} sessionId={props.sessionId} info={info} />
                </Scroll>
              }
            />
          </If>
        </View>
      </KeyboardFillView>
    </If>
    );

  return (
    <View
      ref={(node) => (sessionRootRef = node)}
      class="relative min-h-0 flex-1 bg-surface0"
      onLayout={(e) => {
        if (isNative || untracked(isCompact)) screenSize.set(e.bounds.size);
      }}
      onFileDragEnter={(e) => {
        const sink = dropSink();
        if (sink && (e.uris.length > 0 || e.mimeTypes.length > 0) && sink.canDrop()) draggingFiles.set(true);
      }}
      onFileDragLeave={() => draggingFiles.set(false)}
      onFileDrop={(e) => {
        draggingFiles.set(false);
        dropSink()?.drop(e);
      }}
      testID={props.panel ? "side-chat-session" : "session-screen"}
    >
      <If
        when={archiveWaiting()}
        else={
          <>
      <If when={sideChats}>
        {(owned) => (
          <View
            // NSH uses z-index in sibling order too. Only native layers the header over the shifted stream; a
            // floating header (compact, iOS and Android) lies over the transcript's top behind its fade, its tail
            // reaching 48 pt past it without taking presses.
            class={cx(
              "shrink-0",
              isNative && !fullscreen() && "z-10",
              fullscreen() && "pointer-events-none opacity-0",
              headerFloats() && "absolute left-0 right-0 top-0",
            )}
            style={headerFloats() ? { paddingBottom: FLOATING_HEADER_FADE_OVERHANG, pointerEvents: "box-none" } : undefined}
            accessibilityElementsHidden={fullscreen()}
            testID={headerFloats() ? "floating-header" : undefined}
          >
            <If when={headerFloats()}>
              <FloatingHeaderFade headerHeight={headerHeight()} />
            </If>
            <View onLayout={(e) => headerHeight.set(e.bounds.size.height)}>
              <SessionHeader
                host={host}
                hostId={props.hostId}
                sessionId={props.sessionId}
                info={info}
                scope={scope}
                loading={() => !info() && !notFound() && timeline.state() !== "error"}
                // An archived session is read-only until its callout's Unarchive: nothing here forks it.
                panelActions={
                  <If when={owned().shown()}>
                    <NewSideChatButton reason={owned().reason} onPress={() => owned().start()} />
                  </If>
                }
                onArchive={actionsWritable() && !archived() ? archive : undefined}
                archiving={() => pendingAction() === "Archiving"}
                work={workChrome}
              />
            </View>
          </View>
        )}
      </If>
      {props.panel ? (
        body()
      ) : (
        <View
          class="min-h-0 flex-1 flex-row"
          onLayout={(e) => {
            const height = e.bounds.size.height;
            if (height > 0) workBodyHeight.set(height);
          }}
          testID="session-body-row"
        >
          <View class="min-h-0 min-w-0 flex-1">{body()}</View>
          <If when={workPlace() === "column" && !fullscreen()}>
            <View class="relative shrink-0" style={{ width: WORK_CARD_WIDTH + WORK_CARD_RIGHT + WORK_CARD_GAP }} testID="work-column">
              <View
                class="absolute"
                style={{ top: WORK_CARD_TOP, right: WORK_CARD_RIGHT, width: WORK_CARD_WIDTH, maxHeight: workColumnMaxHeight() }}
                testID="work-column-slot"
              >
                <WorkCard hostId={props.hostId} sessionId={props.sessionId} variant="column" />
              </View>
            </View>
          </If>
        </View>
      )}
      <If when={!props.panel && popoverOpen() && workPlace() === "popover" && workAnchor !== null}>
        <AnchoredPopup
          anchor={workAnchor!}
          open
          onOpenChange={(open) => {
            if (!open) popoverOpen.set(false);
          }}
          placement="bottom"
          align="end"
          offset={6}
          margin={8}
          flip={false}
          popupClass="flex-col"
          testID="work-popover"
        >
          <WorkCard hostId={props.hostId} sessionId={props.sessionId} variant="popover" onNavigate={() => popoverOpen.set(false)} />
        </AnchoredPopup>
      </If>
          </>
        }
      >
        <ArchiveExitPending
          host={host}
          loading={() => projectsRetrying() || archiveDestination().error == null}
          error={() => archiveDestination().error ?? null}
          onRetry={() => {
            projectsRetrying.set(true);
            void host.retryProjects().finally(() => projectsRetrying.set(false));
          }}
        />
      </If>
      <If when={draggingFiles() || treeDragHere()}>
        <View class="pointer-events-none absolute inset-0 z-30 items-center justify-center" testID="file-drop-backdrop">
          <View class="absolute inset-0 bg-surface0 opacity-70" />
          <View class="items-center gap-2">
            <Icon name="upload" size={32} color="foreground" />
            <UiText size="base" class="font-medium text-foreground">Drop files here</UiText>
          </View>
        </View>
      </If>
      <If when={treeDragHere()}>
        {(drag) => (
          <View
            class="pointer-events-none absolute z-40"
            style={{
              left: drag().origin.x - rootPage().x,
              top: drag().origin.y - rootPage().y,
              transform: [{ translateX: drag().panX }, { translateY: drag().panY }],
            }}
            testID="tree-drag-preview"
          >
            <View class="flex-row items-center gap-1.5 rounded-md border border-border bg-surface2 px-2 py-1">
              <FileIcon fileName={drag().name} size={14} />
              <UiText size="sm">{drag().name}</UiText>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
