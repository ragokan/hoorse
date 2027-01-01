// The session composer: the draft, Send / Steer / Queue, the queued prompts above the input, Stop,
// the agent controls, attachments, completions and the dock the timeline's permission and question
// cards go in.
import { cleanup, computed, effect, type JSX, signal, untracked, View } from "nsh";
import { actionErrorMessage, appDataActive, chatColumnSidePadding, clearSessionActionError, failSessionAction, householdChrome, isCompact, isDesktop, isNative, registerAction, runSessionAction, sessionActionState, setBackgroundCommandAvailable, sidePanelSheetVisible, usePaneFocus, useSessionActionErrors } from "../../app";
import { type HostStore, sessionIsRunning, useCore } from "../../core";
import { Button, cx, Icon, sizedValue, toast, TooltipContent, TOUCH_TARGET, UiText } from "../../ui";
import { registerComposerActions } from "./actions";
import { attachFolderPath, attachmentController, type FileDropSink } from "./attachments";
import { createCompletions } from "./completions";
import { sessionAgentControls } from "./controls";
import { useAgentControlPalette } from "./palette-actions";
import { type Admit, type Submission, sessionDraft } from "./draft";
import { messagePlaceholder } from "./logic/labels";
import { QUEUE_EDIT_DISABLED_REASON, type QueuedMessage, queuedMessagesFromInbox, queueSendDisabledReason, sentMessageTexts } from "./logic/queue";
import { AgentControls } from "./ui/agent-controls";
import { SendError } from "./ui/attachments";
import { onAddedToChat } from "./add-to-chat";
import { attachComposerEditor } from "./insert-command";
import { ContextWindowMeter } from "./ui/context-window-meter";
import { NO_CONTEXT_USAGE, windowUsage } from "./logic/context-window";
import { MessageInput, type MessageInputHandle } from "./ui/message-input";
import { isNativeComposerCommand } from "./logic/native-command";
import { type QueueCleanupSnapshot, type QueueFirst, queueCleanup, queueFirstAdmission } from "./queue-first";
import { QUEUE_FIRST_COMMAND_ERROR, submitRoutedPrompt } from "./submit";
import { AgentTracks } from "./tracks/agent-tracks";
import { type ClientSlashCommand, type ResolvedClientSlashCommand, resolveClientSlashCommand } from "./logic/client-commands";
import { COMPOSER_PILL_CLEARANCE } from "./logic/geometry";
import { runClientCommand } from "./client-commands";

export interface ComposerProps {
  hostId: string;
  sessionId: string;
  /**
   * The dock above the queued prompts: the session's notices, rendered above the composer.
   */
  dock?: JSX.Element;
  autoFocus?: boolean;
  /** A prompt went out: the timeline follows it to the bottom (submitPrompt's scrollToBottom). */
  onSent?: () => void;
  /**
   * The pill row over the transcript's bottom edge showed or hid. While it shows, the transcript
   * keeps `composerTrackTailClearance()` free at its bottom (resolveComposerTrackTailClearance).
   */
  onTracksChange?: (visible: boolean) => void;
  /** The session owns the dock and header while the editor fills its pane. */
  fullscreen?: () => boolean;
  setFullscreen?: (fullscreen: boolean) => void;
  inlineCapacity?: number;
  /**
   * The session takes changes (its lease active, its service taking writes, no version mismatch, not archived),
   * on top of the host's connection. Without it, the connection.
   */
  writable?: () => boolean;
  /** Registers this composer's file-drop sink with the session's drop zone (null on unmount). */
  registerDropSink?: (sink: FileDropSink | null) => void;
  /** The session's tasks show in the Work card (a wide window's column, the phone's sheet): the pill row leaves them out. */
  tasksInWork?: () => boolean;
  /** The compact layout's Work pill shows while the root session's Work card has at least one need. */
  workPill?: () => boolean;
  /** A press of the Work pill: opens the side-panel sheet on the Work tab (as the Agent actions menu does). */
  onOpenWork?: () => void;
}

/** The session composer. A different host or session makes a new one (with that session's draft). */
export function Composer(props: ComposerProps) {
  return (
    <Each of={[`${props.hostId}\n${props.sessionId}`]}>
      {() => (
        <SessionComposer
          hostId={untracked(() => props.hostId)}
          sessionId={untracked(() => props.sessionId)}
          dock={props.dock}
          autoFocus={props.autoFocus}
          onSent={props.onSent}
          onTracksChange={props.onTracksChange}
          fullscreen={props.fullscreen}
          setFullscreen={props.setFullscreen}
          inlineCapacity={props.inlineCapacity}
          writable={props.writable}
          registerDropSink={props.registerDropSink}
          tasksInWork={props.tasksInWork}
          workPill={props.workPill}
          onOpenWork={props.onOpenWork}
        />
      )}
    </Each>
  );
}

/** Stop also cancelled the session's automatic resume. */
const POOL_RESUME_CANCELED = "Automatic resume canceled. An already-starting turn may still arrive.";

/** The dock's flexShrink weight: far above the input's 1, so the input keeps its height until the dock is gone. */
const DOCK_SHRINK_WEIGHT = 1000;
/** The composer column's gap between its children (`gap-3`). */
const COLUMN_GAP = 12;
/** How old a folder's model list may be before it is read again: as its chat comes to the front, as its picker opens. */
const CHAT_CATALOG_STALE_MS = 60_000;
const PICKER_CATALOG_STALE_MS = 5_000;

function errorMessage(error: unknown): string | undefined {
  if (error === undefined || error === null) return undefined;
  return error instanceof Error ? error.message : String(error);
}

function SessionComposer(props: ComposerProps) {
  const core = useCore();
  const pane = usePaneFocus();
  const hostId = props.hostId;
  const sessionId = props.sessionId;
  const session = { hostId, sessionId };
  useSessionActionErrors(session);
  // Pane ownership of the composer's shortcuts (agent-controls):
  // isActiveComposer — this pane has the folder's focus. The panel pane is interactive only as
  // a column; as a sheet it is the focused pane while the sheet covers the chat. The chat pane
  // behind the sheet is not active, and a composer
  // outside every pane (a dev entry) is always active.
  const inPanel = pane.pane === "panel";
  const sheetUp = () => pane.pane !== null && sidePanelSheetVisible();
  const composerActive = () => {
    if (inPanel) return pane.interactive() || (pane.focused() && sheetUp());
    if (pane.pane === "chat") return pane.interactive() && !sheetUp();
    return true;
  };
  const host = (): HostStore | undefined => core.host(hostId);
  const timeline = untracked(host)?.openSession(sessionId);
  cleanup(() => timeline?.release());

  const info = () => host()?.session(sessionId);
  const directory = () => info()?.location.directory ?? null;
  const connected = () => host()?.connected() ?? false;
  // `writable` gates sending, queueing, client commands, attachments and Stop; the
  // input itself follows the connection (`isConnected`).
  const writable = () => connected() && (props.writable?.() ?? true);
  const status = () => host()?.sessionStatus(sessionId);
  const isRunning = () => sessionIsRunning(status());
  // An automatic resume the session owns can be stopped too;
  // `canStop` is what the input receives as isAgentRunning and the interrupt shortcut as running.
  const poolResume = untracked(host)?.poolResume(sessionId);
  if (poolResume) cleanup(poolResume.retain());
  const canStop = () => isRunning() || (poolResume?.rows().length ?? 0) > 0;
  const action = () => sessionActionState(session);
  const pending = () => action().pending;
  const commandError = signal<string | undefined>(undefined);
  const caret = signal(0);
  const focused = signal(false);
  const fullscreen = () => props.fullscreen?.() ?? false;
  let input: MessageInputHandle | undefined;

  const controls = sessionAgentControls({
    host,
    sessionId,
    disabled: () => !connected() || !!pending(),
    onError: (message) => failSessionAction(session, message),
    onPickerClose: () => { if (isDesktop) input?.focus(); },
  });
  // The Command Center's Model/Thinking/Mode rows for this session, while its pane is focused and
  // the controls take writes.
  useAgentControlPalette({
    model: controls.model,
    serverId: hostId,
    ownerKey: sessionId,
    sourceId: `session-selection:${hostId}:${sessionId}`,
    enabled: () => pane.focused() && !controls.model.disabled(),
  });

  // A config edit made while no view held the folder sent it no event, so an old model list is read again: as the
  // chat comes to the front, and, sooner, as its picker opens.
  const readStaleCatalog = (maxAgeMs: number) => {
    const folder = directory();
    const current = folder && connected() ? host() : undefined;
    if (folder && current) void untracked(() => current.catalog(folder).refreshIfStale(maxAgeMs));
  };
  effect(() => {
    if (appDataActive() && composerActive()) readStaleCatalog(CHAT_CATALOG_STALE_MS);
  });
  effect(() => {
    if (controls.model.modelPickerOpen()) untracked(() => readStaleCatalog(PICKER_CATALOG_STALE_MS));
  });

  // submitPrompt: apply the shown selection, then route a leading /command and $skills.
  // `first`: Queue first's admission instead of a plain prompt.
  const admitWith = async (submission: Submission, options: { signal: AbortSignal }, first?: QueueFirst) => {
    const current = host();
    if (!current) throw new Error("The host is not connected.");
    props.onSent?.();
    await controls.applyShownSelection().catch((error) => {
      console.error("[Composer] could not apply the shown level and mode before sending", error);
    });
    return submitRoutedPrompt(current, untracked(directory), submission, { ...options, admitFirst: first });
  };
  const admit: Admit = (submission, options) => admitWith(submission, options);
  const draft = sessionDraft(hostId, sessionId, admit);
  // The draft outlives this mount (draft.ts); its prompt must not: admit captures this composer's
  // props and controls, and through them the session screen. Mounts stack across composers of
  // this session (main and panel), so an unmount falls back to a still-mounted composer's prompt.
  cleanup(draft.mountPrompt(admit));
  effect(() => draft.setWritable(writable()));

  const clientCommandPending = signal(false);
  function clientCommand(command: ClientSlashCommand | ResolvedClientSlashCommand) {
    const current = untracked(host);
    if (!current || !untracked(writable) || untracked(clientCommandPending)) return;
    clientCommandPending.set(true);
    commandError.set(undefined);
    clearSessionActionError(session);
    void runClientCommand(command, {
      host: current,
      hostId,
      sessionId,
      draft,
      providerID: untracked(controls.model.selectedModel)?.providerID,
      agent: untracked(controls.model.selectedAgent),
      model: untracked(controls.model.selectedModel),
      permissions: untracked(controls.selectedPermissions),
      running: untracked(isRunning),
      // applyShownSelection: a failure is logged, the command still runs.
      applyShownSelection: () =>
        controls.applyShownSelection().catch((error) => {
          console.error("[Composer] could not apply the shown level and mode before compacting", error);
        }),
    })
      .catch((error) => commandError.set(errorMessage(error)))
      .finally(() => clientCommandPending.set(false));
  }

  const completions = createCompletions({
    host,
    directory,
    sessionId,
    onClientCommand: clientCommand,
    canExecuteClientCommand: () => writable() && !clientCommandPending(),
    text: () => draft.text(),
    caret: () => caret(),
    focused: () => focused() && !fullscreen(),
    replace: (text, at) => input?.replace(text, at),
    // selectFile: a folder by its host path, a file read through the folder service (folderDrop).
    attachPath: attachFolderPath({ draft, host, directory }),
  });
  const attachments = attachmentController({ draft, host, disabled: () => !writable(), directory });
  props.registerDropSink?.({ canDrop: attachments.canDrop, drop: attachments.drop });
  cleanup(() => props.registerDropSink?.(null));

  // A steer left behind is listed only while no turn runs: a running one still picks it up.
  const queued = () => queuedMessagesFromInbox(timeline?.inbox(), isRunning() ? undefined : timeline?.unsent());
  // The user's own prompts: what Queue first goes ahead of, and what an empty composer's Mod+Enter promotes.
  const ownQueued = () => queued().filter((item) => !item.from);
  const queuedPrompts = () => ownQueued().filter((item) => !item.unsent).length;
  const queueDisabledReason = () => queueSendDisabledReason(writable(), pending());

  function runAction(label: string, task: () => Promise<unknown>) {
    if (untracked(pending)) return;
    commandError.set(undefined);
    void runSessionAction(session, label, task);
  }
  const sendQueuedNow = (item: QueuedMessage) =>
    void runAction("Sending queued message", async () => {
      const current = host();
      if (current) await (item.unsent ? current.deliverSteer(sessionId, item.id) : current.sendQueuedNow(sessionId, item.id));
    });
  const removeQueued = (item: QueuedMessage) =>
    void runAction("Removing message", async () => {
      if (await host()?.removePrompt(sessionId, item.id)) toast.show("That message was already sent.");
    });
  // Interrupt: poolResume.stop() ("Interrupting"; refused unless writable), then the input
  // takes the focus.
  function interrupt() {
    if (untracked(writable) && !untracked(pending)) {
      commandError.set(undefined);
      const owned = untracked(() => poolResume?.rows().length ?? 0) > 0;
      void runSessionAction(session, "Interrupting", async () => {
        await host()?.stopSession(sessionId);
      }).then((result) => {
        if (result.ok && owned) toast.show(POOL_RESUME_CANCELED);
      });
    }
    input?.focus();
  }
  const backgroundCommand = computed(() => writable() && isRunning() ? timeline?.backgroundCommand() : null);
  const backgroundMoveDisabled = () => !!pending() || draft.submission().kind === "sending";
  function moveToBackground() {
    const current = untracked(host);
    if (!current || !untracked(backgroundCommand) || untracked(backgroundMoveDisabled)) return;
    runAction("Moving to background", () => current.moveToBackground(sessionId));
  }
  effect(() => {
    if (!composerActive()) return;
    setBackgroundCommandAvailable(!!backgroundCommand());
    return () => setBackgroundCommandAvailable(false);
  });
  effect(() => {
    if (!composerActive()) return;
    return untracked(() => registerAction({
      id: "session.background",
      when: () => !!backgroundCommand() && !backgroundMoveDisabled(),
      run: moveToBackground,
    }));
  });

  /** A refused send goes out again as it was (the draft keeps its message id) before anything new does. */
  function retryFailedSend() {
    clearSessionActionError(session);
    commandError.set(undefined);
    void draft.retry();
  }

  function onSend(action: "send" | "queue", dismissKeyboard: boolean) {
    if (!untracked(writable) || untracked(attachments.busy)) return;
    const snapshot = draft.getSnapshot();
    if (snapshot.canRetry) return retryFailedSend();
    if (!snapshot.canSend || untracked(clientCommandPending)) return;
    clearSessionActionError(session);
    commandError.set(undefined);
    if (dismissKeyboard) input?.blur();
    const command = resolveClientSlashCommand({ text: snapshot.text, hasAttachments: snapshot.files.length > 0 });
    if (command) {
      clientCommand(command);
      return;
    }
    void draft.send(action === "queue" ? "queue" : "steer");
  }

  // The session's queue reorder cleanup (shared by every composer of it).
  const queueTask = () => {
    const current = host();
    return current ? queueCleanup(current, hostId, sessionId) : undefined;
  };
  // The meter's window is OpenCode's own reading, read when the session opens and again when a turn or a compaction
  // ends (`core/stores/session-context-window.ts`), not while the app is in the background.
  effect(() => {
    const read = host()?.contextWindow(sessionId);
    // Untracked: retaining reads and writes the resource's own state.
    if (read && appDataActive()) return untracked(() => read.retain());
  });
  const contextUsage = computed(
    () => {
      const reading = host()?.contextWindow(sessionId).state().data;
      return reading ? windowUsage(reading) : NO_CONTEXT_USAGE;
    },
    // The same reading is the same: a streamed delta (new messages) mostly leaves it as it was.
    { equals: (a, b) => a.usedTokens === b.usedTokens && a.maxTokens === b.maxTokens && a.percentage === b.percentage && a.compactionTrigger === b.compactionTrigger },
  );
  const queueCleanupState = (): QueueCleanupSnapshot => queueTask()?.state() ?? { pending: false, running: false, error: undefined };

  /** submitMessage(…, "queue-first"): the button and Alt+Enter. */
  function queueFirst() {
    const current = untracked(host);
    if (!current || !untracked(writable) || untracked(clientCommandPending) || untracked(attachments.busy)) return;
    const snapshot = draft.getSnapshot();
    if (snapshot.canRetry) return retryFailedSend();
    if (!snapshot.canSend) return;
    if (untracked(info)?.revert) {
      commandError.set("Finish the staged rewind before queueing first.");
      return;
    }
    if (untracked(queueCleanupState).pending) {
      commandError.set("Finish the queue reorder before queueing first again.");
      return;
    }
    commandError.set(undefined);
    clearSessionActionError(session);
    const command = resolveClientSlashCommand({ text: snapshot.text, hasAttachments: snapshot.files.length > 0 });
    if (command) {
      clientCommand(command);
      return;
    }
    // A message that begins with /name is a command, known or not: Queue first refuses it before anything is read.
    if (isNativeComposerCommand(snapshot.text)) {
      commandError.set(QUEUE_FIRST_COMMAND_ERROR);
      return;
    }
    const task = untracked(queueTask);
    if (!task) return;
    const first = queueFirstAdmission(current, task);
    void draft.send("queue", undefined, (input, options) => admitWith(input, options, first));
  }

  const sendError = () => {
    const submission = draft.submission();
    const error = commandError() ?? action().error ?? (submission.kind === "failed" ? submission.error : undefined);
    return error === undefined ? undefined : actionErrorMessage(error);
  };

  // A file added to this session moves focus to its input.
  cleanup(
    onAddedToChat((session) => {
      if (session.hostId === hostId && session.sessionId === sessionId) input?.focus();
    }),
  );
  // A reply's `/command` or `$skill` link inserts here (ComposerEditingSession.attachEditor).
  cleanup(
    attachComposerEditor(hostId, sessionId, {
      getText: () => untracked(draft.text),
      replaceText: (text) => input?.replace(text),
      focus: () => input?.focus(),
    }),
  );
  cleanup(
    registerComposerActions({
      // ⌘E (SessionComposerFocusShortcut): the framed main chat at priority 100, always offered
      // except behind the sheet (overlayAbove); a panel session at 200 only while its pane is
      // interactive. Focusing takes the pane's folder focus first (setFocus chat/panel).
      focus: () => {
        pane.focus();
        input?.focus();
      },
      focusWhen: inPanel ? composerActive : () => !sheetUp(),
      focusPriority: inPanel ? 200 : 100,
      active: composerActive,
      toggleModelPicker: () => controls.model.setModelPickerOpen(!untracked(controls.model.modelPickerOpen)),
      modelPickerOpen: controls.model.modelPickerOpen,
      cycleEffort: controls.cycleEffort,
      cycleMode: controls.cycleMode,
      interrupt,
      canInterrupt: () => canStop() && writable() && !pending(),
    }),
  );

  // The dock slot keeps the pills' clearance over the input when it holds a card; an empty dock cancels all of
  // the column's gap, so the input still meets the pills directly.
  const dockHeight = signal(0);
  const dockMargin = () => (dockHeight() > 0 ? COMPOSER_PILL_CLEARANCE - COLUMN_GAP : -COLUMN_GAP);

  return (
    <View
      class={cx("relative w-full items-center", fullscreen() ? "min-h-0 flex-1" : "shrink")}
      style={fullscreen() ? undefined : { minHeight: 75, maxHeight: props.inlineCapacity, paddingHorizontal: chatColumnSidePadding(isCompact()) }}
      testID="session-composer"
    >
      {/* A household chat has no pills but a subagent's way back to its parent. */}
      <If when={!fullscreen() && (householdChrome().codingTools || !!info()?.parentID)}>
        <AgentTracks
          host={host}
          hostId={hostId}
          sessionId={sessionId}
          timeline={timeline}
          backgroundCommandCount={backgroundCommand()?.count ?? 0}
          backgroundMoveDisabled={backgroundMoveDisabled()}
          backgroundMovePending={pending() === "Moving to background"}
          onMoveToBackground={moveToBackground}
          onVisibleChange={(visible) => props.onTracksChange?.(visible)}
          tasksInWork={props.tasksInWork}
          workPill={props.workPill}
          onOpenWork={props.onOpenWork}
        />
      </If>
      {/* Over the pill rail (z-10), so the completion list rising out of the input covers the pills as the
          source's list does from its portal (components/ui/autocomplete-popover, `FloatingPanelPortalHost`). */}
      <View class={cx("z-20 w-full min-h-0", fullscreen() ? "flex-1" : "max-w-(--dock-max-width) shrink gap-3", draft.submission().kind === "sending" && "opacity-60")}>
        <If when={!fullscreen()}>
          <If when={props.dock}>
            {/* The dock slot's cards keep the track pills' clearance over the input (`COMPOSER_PILL_CLEARANCE`),
                canceling the rest of this column's gap; an empty slot cancels all of it, so the input still meets
                the pills directly. It gives up its height before the input does (Yoga shares an overflow by
                flexShrink × size). */}
            <View
              class="min-h-0"
              style={{ flexShrink: DOCK_SHRINK_WEIGHT, marginBottom: dockMargin() }}
              onLayout={(event) => {
                const height = event.bounds.size.height;
                if (height !== untracked(dockHeight)) dockHeight.set(height);
              }}
              testID="composer-dock"
            >
              {props.dock}
            </View>
          </If>
          <QueueControls
            cleanup={queueCleanupState}
            queued={queuedPrompts}
            writable={() => writable() && !attachments.busy() && draft.submission().kind !== "sending"}
            canSend={() => draft.canSend()}
            commandPending={() => clientCommandPending()}
            onRetry={() => void untracked(queueTask)?.retry()}
            onQueueFirst={queueFirst}
          />
          <QueueTrack
            items={queued()}
            disabledReason={queueDisabledReason()}
            onSendNow={sendQueuedNow}
            onRemove={removeQueued}
          />
          <SendError message={sendError()} />
        </If>
        <View class={cx("relative w-full min-h-0", fullscreen() ? "flex-1" : "shrink gap-3")}>
          <MessageInput
            draft={draft}
            completions={completions}
            placeholder={messagePlaceholder(hostId, directory() ?? undefined)}
            connected={connected}
            isRunning={canStop}
            onSend={onSend}
            canQueue
            // ComposerCancelButton: disabled and spinning while any action of the session runs.
            onInterrupt={interrupt}
            interruptDisabled={() => !writable()}
            interruptPending={() => !!pending()}
            onSubmitLoadingPress={canStop() ? interrupt : undefined}
            onQueueFirst={queueFirst}
            steerNextQueued={() => {
              const first = untracked(ownQueued)[0];
              if (first) sendQueuedNow(first);
            }}
            canSteerNextQueued={() => writable() && !pending() && ownQueued().length > 0}
            recallMessages={() => sentMessageTexts(timeline?.messages() ?? [])}
            attachmentMenu={attachments.menu}
            pendingAttachments={attachments.pending()}
            attachmentBusy={attachments.busy()}
            onPaste={attachments.paste}
            controls={householdChrome().codingTools ? <AgentControls model={controls.model} /> : undefined}
            rightContent={householdChrome().codingTools ? <ContextWindowMeter usage={contextUsage()} cost={host()?.sessionCost(sessionId)} /> : undefined}
            fullscreen={fullscreen}
            setFullscreen={props.setFullscreen}
            fullscreenError={<SendError message={sendError()} />}
            inlineCapacity={props.inlineCapacity}
            error={() => errorMessage(draft.attachmentError())}
            submitDisabledReason={() => (!connected() ? "Offline. Send works when the host is back." : undefined)}
            autoFocus={props.autoFocus}
            handle={(handle) => (input = handle)}
            caret={{ get: caret, set: (value) => caret.set(value) }}
            focused={{ get: focused, set: (value) => focused.set(value) }}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * SessionQueueControls: while prompts are queued, Queue first; while a reorder's cleanup is
 * unfinished, its note (and Retry once it failed). Only an actual queue reserves the row: a
 * run-state flip must not move Submit.
 */
function QueueControls(props: {
  cleanup: () => QueueCleanupSnapshot;
  queued: () => number;
  writable: () => boolean;
  canSend: () => boolean;
  commandPending: () => boolean;
  onRetry: () => void;
  onQueueFirst: () => void;
}) {
  return (
    <If when={props.queued() > 0 || props.cleanup().pending}>
      <View class="gap-2" testID="composer-queue-controls">
        <If when={props.cleanup().pending}>
          <View accessibilityLabel="Queue reorder cleanup" testID="composer-queue-cleanup">
            <UiText size="sm" color="foreground-muted">
              Finishing queue reorder…
            </UiText>
            <If when={props.cleanup().error !== undefined}>
              <Button variant="outline" loading={props.cleanup().running} onPress={props.onRetry} testID="composer-queue-cleanup-retry">
                Retry queue reorder
              </Button>
            </If>
          </View>
        </If>
        <If when={props.queued() > 0}>
          <Button
            variant="outline"
            class="self-end"
            disabled={!props.writable() || !props.canSend() || props.cleanup().pending || props.commandPending()}
            onPress={props.onQueueFirst}
            accessibilityHint={isDesktop ? "Puts this follow-up ahead of queued prompts (Alt/Option+Enter)" : "Puts this follow-up ahead of queued prompts"}
            testID="composer-queue-first"
          >
            Queue first
          </Button>
        </If>
      </View>
    </If>
  );
}

/**
 * The queued prompts and agents' messages, each with Edit (unsupported) and Send now; one that was never sent
 * also has Remove.
 */
function QueueTrack(props: {
  items: readonly QueuedMessage[];
  disabledReason: string | undefined;
  onSendNow: (item: QueuedMessage) => void;
  onRemove: (item: QueuedMessage) => void;
}) {
  return (
    <If when={props.items.length}>
      <View class="gap-2" testID="composer-queue-track">
        <Each of={props.items as QueuedMessage[]} key={(item) => item.id}>
          {(item) => (
            <View
              class="flex-row items-center justify-between gap-2 rounded-(--radius-legacy-8) border border-border-over-page bg-surface1 px-3 py-2"
              testID={`composer-queued-message-${item().id}`}
            >
              <View class="flex-1">
                <UiText size="base" numberOfLines={2}>
                  {item().text}
                </UiText>
                <If when={item().from}>
                  <UiText size="sm" color="foreground-muted" numberOfLines={1}>
                    {`From ${item().from}`}
                  </UiText>
                </If>
                <If when={item().unsent}>
                  <UiText size="sm" color="foreground-muted">
                    Not sent yet
                  </UiText>
                </If>
              </View>
              <View class="flex-row items-center gap-2">
                <QueueButton icon="pencil" label="Edit queued message" disabledReason={QUEUE_EDIT_DISABLED_REASON} />
                <If when={item().unsent}>
                  <QueueButton
                    icon="trash"
                    label="Remove message"
                    disabledReason={props.disabledReason}
                    onPress={() => props.onRemove(item())}
                    testID={`composer-queued-remove-${item().id}`}
                  />
                </If>
                <QueueButton
                  icon="arrow-up"
                  accent
                  label="Send queued message now"
                  disabledReason={props.disabledReason}
                  onPress={() => props.onSendNow(item())}
                  testID={`composer-queued-send-${item().id}`}
                />
              </View>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

function QueueButton(props: {
  icon: "pencil" | "arrow-up" | "trash";
  label: string;
  accent?: boolean;
  disabledReason?: string;
  onPress?: () => void;
  testID?: string;
}) {
  const disabled = () => !!props.disabledReason || !props.onPress;
  const edge = () => sizedValue({ touch: TOUCH_TARGET, pointer: 32 });
  return (
    <View
      role="button"
      class={cx("items-center justify-center rounded-(--radius-control)", props.accent ? "bg-accent" : "bg-surface2", disabled() && "opacity-50")}
      style={{ width: edge(), height: edge() }}
      disabled={disabled()}
      accessibilityState={{ disabled: disabled() }}
      accessibilityLabel={props.label}
      accessibilityHint={props.disabledReason}
      testID={props.testID}
      tooltip={!isNative && props.disabledReason ? <TooltipContent label={props.disabledReason} delay={250} /> : undefined}
      onPress={props.onPress}
    >
      <Icon name={props.icon} size={14} color={props.accent ? "accent-foreground" : "foreground"} />
    </View>
  );
}
