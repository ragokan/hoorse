// The New session screen: the centered heading, optional title, setup row and composer. Create sends
// the first prompt, then the route moves to the created session; the session is created with the
// agent, model and folder (with New worktree on, a worktree OpenCode creates for the project first). The compact form docks at the bottom; fullscreen keeps the same Input mounted.
import { cleanup, computed, effect, Keyboard, resource, Scroll, signal, untracked, View } from "nsh";
import { appDataActive, chatColumnSidePadding, composerLaneToken, isCompact, isDesktop, isNative, KeyboardFillView, MenuHeader, navigate, reportComposerLaneHeight, safeInsets, type ScreenProps, usePageShown, usePaneFocus } from "../../app";
import { errorMessage, type HostStore, isAbsoluteFolder, isFolderMissingError, useCore, worktreeOwner } from "../../core";
import { isModelVerificationFresh } from "../../core/model/catalog";
import { Alert, Button, cx, toast, UiText } from "../../ui";
import {
  AgentControls,
  attachFolderPath,
  attachmentController,
  createCompletions,
  type MessageInputHandle,
  MessageInput,
  newSessionAgentControls,
  newSessionDraft,
  registerComposerActions,
  messagePlaceholder,
  useAgentControlPalette,
  useComposerDock,
} from "../composer";
import { moveHashPicks } from "../composer/hash-links";
import { submitRoutedPrompt } from "../composer/submit";
import type { DraftSelection, Submission } from "../composer/draft";
import { ComposerMcpControl, composerMcpFolder, mcpState, retainComposerMcp } from "../composer/tracks/mcp";
import { householdChrome } from "../../app/layout/household-chrome";
import { sortedHosts } from "../hosts";
import { NewSessionFields } from "./fields";
import { loadNewSessionPreferences, rememberSelection, rememberedSelection, type HostSelection } from "./preferences";
import { destinationReason, newSessionForm } from "./state";
import { NewSessionTitleField } from "./title-field";

const CATALOG_STALE_MS = 5_000;
const CREATE_CATALOG_WAIT_MS = 1_500;

async function waitForCatalog(verification: Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), CREATE_CATALOG_WAIT_MS);
  });
  try {
    return await Promise.race([verification.then(() => true), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function draftSelectionFrom(hostId: string, remembered: HostSelection): DraftSelection {
  return { hostId, agent: remembered.agent ?? "", model: remembered.model ?? null };
}
export function NewSessionScreen(props: ScreenProps<"new">) {
  const core = useCore();
  void loadNewSessionPreferences().catch(() => {});
  const pane = usePaneFocus();
  const pageShown = usePageShown();
  const hostId = props.route.hostId;
  const draftId = props.route.draftId;
  const draftHostId = props.route.draftHostId ?? hostId;
  const host = (): HostStore | undefined => core.host(hostId);
  const form = newSessionForm(host, props.route.folder);
  const connected = () => host()?.connected() ?? false;
  const directory = () => form.folder() || null;
  const caret = signal(0);
  const focused = signal(false);
  const fullscreen = signal(false);
  const centered = () => !isCompact();
  const dock = useComposerDock(centered);
  const headerHeight = signal(0);
  const formHeight = signal(0);
  const composerLane = signal(0);
  const bottomClearance = () => centered() ? dock.centeredClearance(formHeight()) : 0;
  const keyboardGap = () => centered() ? 0 : dock.keyboardGap();
  const laneOwner = composerLaneToken();
  effect(() => {
    const lift = Math.max(0, -(dock.keyboardLayoutOffset(true, bottomClearance(), keyboardGap())?.top ?? 0));
    reportComposerLaneHeight(laneOwner, pageShown() && !fullscreen() ? Math.max(0, composerLane() - safeInsets().bottom + lift) : 0);
  });
  cleanup(() => reportComposerLaneHeight(laneOwner, 0));
  let input: MessageInputHandle | undefined;
  let mounted = true;
  cleanup(() => { mounted = false; });

  const createPrompt = (submission: Submission) => create(submission);
  const drafts = newSessionDraft(draftHostId, createPrompt, draftId);
  const draft = drafts.model;
  // The draft outlives this screen (draft.ts); its prompt must not: createPrompt captures this
  // screen's form and controls. Nothing sends a new-session draft while its screen is unmounted
  // (draft.send/retry are this screen's and the session composer's, both mounted).
  cleanup(draft.mountPrompt(createPrompt));
  const selection = () => {
    const saved = draft.draftSelection();
    if (saved?.hostId === hostId) return saved;
    // No choice saved with this draft: open on the Agent/model last chosen on this host
    // (preferences.ts), applying the form preferences under the draft's.
    const remembered = rememberedSelection(hostId);
    return remembered ? draftSelectionFrom(hostId, remembered) : undefined;
  };
  effect(() => draft.setWritable(connected()));
  effect(() => {
    if (!draft.hydrated()) return;
    // Inline files travel with the draft. Uploaded paths only exist on the host that prepared them.
    for (const file of untracked(draft.files)) {
      if (file.part.uri.startsWith("file:") && (file.hostId ?? draftHostId) !== hostId) draft.removeFile(file.id);
    }
  });

  const catalog = computed(() => {
    const current = host();
    const folder = directory();
    return current && folder ? current.catalog(folder) : null;
  });
  effect(() => {
    if (!connected() || !appDataActive() || !pane.focused()) return;
    const current = catalog();
    if (current) void untracked(() => current.refreshIfStale(CATALOG_STALE_MS));
  });

  function saveSelection(choice: HostSelection) {
    void rememberSelection(hostId, choice).catch((error: unknown) => {
      toast.error(errorMessage(error));
    });
  }

  const controls = newSessionAgentControls({
    host,
    directory,
    disabled: () => !connected() || form.pending(),
    selection,
    onSelectionChange: (choice) => {
      draft.setDraftSelection({ hostId, ...choice });
      form.setError(null);
      saveSelection(choice);
    },
    onPickerClose: () => { if (isDesktop) input?.focus(); },
  });
  // The Command Center's Model/Thinking/Mode rows for the launcher, while focused and connected.
  useAgentControlPalette({
    model: controls.model,
    serverId: hostId,
    ownerKey: `new-session:${draftId ?? "default"}`,
    sourceId: `new-agent:${hostId}`,
    enabled: () => pane.focused() && connected() && !form.pending(),
  });

  // Discovered folders are read after the known projects have loaded (useNewSessionProject).
  const inspectionTarget = computed(() => {
    const current = host();
    const folder = directory();
    if (current?.connected() && appDataActive() && folder && isAbsoluteFolder(folder) && !current.foldersLoading() && !form.project()) {
      return { host: current, folder };
    }
  });
  const projectRead = resource(inspectionTarget, async (target, { signal }) => {
    try {
      const location = await target.host.api.folderLocation(target.folder, signal).catch((failure: unknown) => {
        if (isFolderMissingError(failure)) return null;
        throw failure;
      });
      if (location?.projectID) {
        signal.throwIfAborted();
        await target.host.retryProjects();
        signal.throwIfAborted();
        const projects = target.host.projects();
        const found = projects.some((entry) => entry.id === location.projectID || entry.previousProjectIDs?.includes(location.projectID));
        if (!found && !worktreeOwner(projects, target.folder)) {
          throw new Error("The discovered project is unavailable.");
        }
      }
      // A null location is the folder-missing answer: the folder is gone, so the form falls
      // back instead of targeting it.
      return { target, error: null, missing: location === null };
    } catch (failure) {
      return { target, error: errorMessage(failure), missing: false };
    }
  });
  const inspectionError = () => {
    const read = projectRead();
    return read?.target === inspectionTarget() ? read?.error ?? null : null;
  };
  // The inspected folder is gone: move the form to a fallback project, error cleared.
  effect(() => {
    const read = projectRead();
    if (read?.missing && read.target === inspectionTarget()) form.dropMissingFolder(read.target.folder);
  });
  // The catalog reads fail for a removed folder too: stop targeting it without discarding the draft.
  effect(() => {
    const folder = directory();
    if (folder && catalog()?.missing()) form.dropMissingFolder(folder);
  });

  async function create(submission: Submission | null): Promise<void> {
    const current = host();
    const folder = untracked(directory);
    if (!current || !folder) throw new Error(destinationReason(folder ?? "") ?? "The host is not connected.");
    form.setStatus("pending");
    form.setError(null);
    let created = false;
    let target = folder;
    try {
      const currentCatalog = current.catalog(folder);
      // If opening the launcher already started verification, use that read instead of making
      // Create send a second one. A saved Agent without a catalog also needs verification.
      const verification = untracked(selection)?.agent
        ? currentCatalog.ensureAgents()
        : !isModelVerificationFresh(currentCatalog.modelsVerifiedAt()) ? currentCatalog.pendingRefresh() : undefined;
      const catalogTimedOut = verification && !(await waitForCatalog(verification));
      const choice = controls.choice();
      // Let the host choose if the deadline left us without a verified model; passing a stale
      // pick would make createSession issue another catalog request before posting the session.
      const model = catalogTimedOut && !isModelVerificationFresh(choice.modelVerifiedAt) ? undefined : choice.model;
      const title = untracked(form.title).trim();
      // New worktree: OpenCode makes the checkout (and runs the project's start command) before the session.
      // The new folder's catalog is unread, so createSession checks the model there, which also waits for its
      // Location to activate.
      const worktree = untracked(form.worktreeRequest);
      if (worktree) target = (await current.api.createWorktree(worktree)).directory;
      const creating = current.createSession({
        directory: target,
        ...choice,
        model,
        ...(worktree ? { modelVerifiedAt: null } : {}),
        ...(title ? { title } : {}),
      });
      saveSelection({ ...choice, model });
      const session = await creating;
      created = true;
      form.title.set("");
      form.worktreeName.set("");
      const timeline = submission ? current.openSession(session.id) : undefined;
      // The `#` picks made before the session existed link on its send.
      if (submission) moveHashPicks(submission.sessionID, session.id);
      const sent = submission && submitRoutedPrompt(current, target, { ...submission, sessionID: session.id, delivery: undefined });
      // Open as soon as the first prompt is on its way; the same draft owns any retry.
      drafts.adopt({ hostId, sessionId: session.id });
      if (mounted) navigate({ kind: "session", hostId, sessionId: session.id }, { replace: true });
      try {
        await sent;
      } finally {
        timeline?.release();
      }
      form.setStatus("complete");
    } catch (error) {
      const text = errorMessage(error);
      form.setStatus("failed");
      form.setError(text);
      // The launcher may be gone by now (navigated away while Create was pending): its hidden
      // error never surfaces, so report it as a toast.
      if (!created && (!mounted || !pane.focused())) toast.error(text);
      throw error;
    }
  }

  function selectHost(id: string, folder?: string) {
    if (id === hostId) return;
    // The draft travels: switching host keeps the typed prompt (and inline files), as the
    // source's form does; files uploaded to the old host are removed above. An explicit
    // draftId's draft, and the host default draft, keep their identity the same way.
    navigate({
      kind: "new",
      hostId: id,
      folder,
      draftId,
      draftHostId: draftHostId !== id ? draftHostId : undefined,
    }, { replace: true });
  }

  const completions = createCompletions({
    host,
    directory,
    launcher: true,
    // `#` reads the picked project's folder; its picks are kept under the draft's id until the session exists.
    sessionId: drafts.sourceID,
    text: () => draft.text(),
    caret: () => caret(),
    focused: () => focused() && !fullscreen(),
    replace: (text, at) => input?.replace(text, at),
    // selectFile: a folder by its host path, a file read through the folder service (folderDrop).
    attachPath: attachFolderPath({ draft, host, directory }),
  });
  const attachments = attachmentController({ draft, host, disabled: () => !connected() || form.pending(), directory });
  const mcpFolder = computed(() => {
    const current = host();
    const folder = directory();
    return current && folder && isAbsoluteFolder(folder) ? composerMcpFolder(current, folder) : null;
  });
  effect(() => {
    const folder = mcpFolder();
    if (folder && connected() && appDataActive() && pane.focused() && pageShown()) retainComposerMcp(folder, pageShown);
  });
  const shownMcp = () => {
    const folder = mcpFolder();
    if (!folder || !connected() || !householdChrome().codingTools) return null;
    const state = mcpState(folder);
    return (state.rows ? state.rows.length > 0 : state.phase === "error") ? folder : null;
  };

  function onSend() {
    if (untracked(form.pending) || untracked(attachments.busy) || !untracked(directory) || !untracked(connected)) return;
    const snapshot = draft.getSnapshot();
    if (!snapshot.hydrated || snapshot.submission.kind === "sending") return;
    if (snapshot.canRetry) {
      void draft.retry();
      return;
    }
    if (snapshot.canSend) {
      input?.blur();
      void draft.send();
      return;
    }
    // allowEmptySubmit: Create without a first prompt.
    if (!snapshot.text.trim() && !snapshot.files.length) void create(null).catch(() => {});
  }

  cleanup(
    registerComposerActions({
      focus: () => {
        pane.focus();
        input?.focus();
      },
      toggleModelPicker: () => controls.model.setModelPickerOpen(!untracked(controls.model.modelPickerOpen)),
      modelPickerOpen: controls.model.modelPickerOpen,
      cycleEffort: controls.cycleEffort,
      cycleMode: controls.cycleMode,
    }),
  );
  const title = () => (
    <NewSessionTitleField
      title={form.title()}
      onChange={(title) => {
        form.title.set(title);
        form.setError(null);
      }}
      disabled={form.pending()}
      onNext={() => input?.focus()}
    />
  );
  const error = () => (
    <If when={fullscreen() || form.error() !== inspectionError() ? form.error() : null}>
      {(error) => (
        <Alert
          variant="error"
          size="sm"
          description={<UiText size="base" color="destructive-text" leading="base">{error()}</UiText>}
          testID="new-workspace-error"
        />
      )}
    </If>
  );
  const availability = () => form.pending() || draft.submission().kind === "sending" || !draft.hydrated() || !directory();

  return (
    <View class="flex-1 bg-surface0" testID="new-workspace-screen">
      <View
        class={fullscreen() ? "pointer-events-none absolute inset-x-0 top-0 opacity-0" : "shrink-0"}
        accessibilityElementsHidden={fullscreen()}
        onLayout={(e) => headerHeight.set(e.bounds.size.height)}
      >
        <MenuHeader borderless />
      </View>
      <View
        class="relative min-h-0 flex-1 overflow-hidden"
        testID="new-workspace-form"
        onLayout={(e) => {
          const { width, height } = e.bounds.size;
          dock.measure({ width, height: height - (untracked(fullscreen) ? untracked(headerHeight) : 0) });
        }}
      >
        <If when={isNative && dock.shift() > 0 && !fullscreen()}>
          <View class="absolute inset-0" focusable={false} onPress={() => Keyboard.dismiss()} />
        </If>
        <KeyboardFillView
          fill={fullscreen() || isNative}
          bottomClearance={bottomClearance()}
          keyboardGap={keyboardGap()}
          class={cx("min-h-0 flex-1 items-center", fullscreen() ? "bg-surface1" : centered() ? "justify-center" : "justify-start")}
          style={fullscreen() ? dock.fullscreenPadding() : [
            { paddingHorizontal: chatColumnSidePadding(isCompact()) },
            centered() ? { paddingBottom: dock.balance } : undefined,
            dock.keyboardLayoutOffset(true, bottomClearance(), keyboardGap()),
          ]}
        >
          <View
            class={cx("w-full min-h-0", fullscreen() ? "flex-1" : cx("max-w-(--dock-max-width)", centered() ? "shrink" : "flex-1"))}
            style={!fullscreen() && centered() ? { maxHeight: dock.capacity() } : undefined}
            onLayout={(e) => {
              if (!untracked(fullscreen)) formHeight.set(e.bounds.size.height);
            }}
          >
            <If when={!fullscreen()}>
              <Scroll class="min-h-0 shrink" style={{ flexGrow: centered() ? 0 : 1 }} scrollbar={false} keyboardShouldPersistTaps="handled" keyboardDismissMode={isNative ? "on-drag" : "none"}>
                <View class="mb-8">
                  <UiText size="2xl" testID="new-workspace-title">New session</UiText>
                </View>
                <If when={centered()}>{title()}</If>
                <NewSessionFields
                  hosts={sortedHosts(core)}
                  hostId={hostId}
                  host={host()}
                  form={form}
                  disabled={attachments.busy()}
                  onSelectHost={selectHost}
                />
                <If when={inspectionError()}>
                  {(error) => (
                    <Alert variant="error" size="sm" title="Could not inspect this project" description={error()} testID="new-session-project-error">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={projectRead.loading()}
                        onPress={() => {
                          projectRead.refetch();
                          void controls.model.retryCatalog?.();
                        }}
                      >
                        Retry
                      </Button>
                    </Alert>
                  )}
                </If>
                <If when={shownMcp()}>
                  {(folder) => (
                    <View class="mb-2 flex-row items-center gap-2 md:mb-2.5" testID="new-session-mcp-rail">
                      <ComposerMcpControl hostId={hostId} folder={folder()} readOnly={form.pending() || attachments.busy()} />
                    </View>
                  )}
                </If>
              </Scroll>
              <If when={!centered()}>{title()}</If>
            </If>
            <View
              class={fullscreen() ? "min-h-0 flex-1" : cx("w-full min-h-0 items-center", centered() ? "shrink-0" : "shrink")}
              style={fullscreen() ? undefined : { paddingBottom: centered() ? 0 : dock.padding(), maxHeight: dock.capacity() }}
              onLayout={(e) => composerLane.set(e.bounds.size.height)}
            >
              <View class={cx("w-full min-h-0 gap-3", fullscreen() ? "flex-1" : "shrink")}>
                <If when={!fullscreen()}>{error()}</If>
                <MessageInput
                  draft={draft}
                  completions={completions}
                  placeholder={messagePlaceholder()}
                  connected={connected}
                  isRunning={() => false}
                  onSend={onSend}
                  canQueue={false}
                  attachmentMenu={attachments.menu}
                  attachmentBusy={attachments.busy()}
                  pendingAttachments={attachments.pending()}
                  onPaste={attachments.paste}
                  labelSize="content"
                  controls={<AgentControls model={controls.model} labelSize="content" />}
                  error={() => {
                    const failure = draft.attachmentError();
                    return failure ? errorMessage(failure) : undefined;
                  }}
                  fullscreen={fullscreen}
                  setFullscreen={fullscreen.set}
                  fullscreenError={error()}
                  inlineCapacity={dock.capacity()}
                  submitLabel="Create"
                  submitTestID="workspace-create-submit"
                  submitIcon="corner-down-left"
                  allowEmptySubmit
                  isSubmitDisabled={availability}
                  isSubmitLoading={() => form.pending()}
                  submitDisabledReason={() => !form.pending() && draft.submission().kind === "sending"
                    ? "Another New session is sending this prompt"
                    : destinationReason(form.folder())}
                  autoFocus
                  onTextChange={() => { if (!form.pending()) form.setError(null); }}
                  handle={(handle) => (input = handle)}
                  caret={{ get: caret, set: (value) => caret.set(value) }}
                  focused={{ get: focused, set: (value) => focused.set(value) }}
                />
              </View>
            </View>
          </View>
        </KeyboardFillView>
      </View>
    </View>
  );
}
