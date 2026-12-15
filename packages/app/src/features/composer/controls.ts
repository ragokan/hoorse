// The agent controls' state for a session and for a new session: the shown agent, model, level and mode,
// what a choice changes, and applying the shown level and mode before a send.
import { computed, effect, signal, untracked } from "nsh";
import type { Agent, FolderCatalog, HostStore, ModelRef } from "../../core";
import { isAvailableModel, resolveAvailableModel, visibleAgents } from "../../core";
import type { DraftSelection } from "./draft";
import { composerErrorMessage } from "./error-message";
import {
  composerSelection,
  DEFAULT_PERMISSION_RULES,
  nextEffort,
  pendingSelectionSettled,
  permissionModes,
  resolveComposerAgent,
  resolveModelChoice,
  resolveNextAgentModeId,
  resolvePermissions,
  shownSelection,
  type PendingSelection,
} from "./logic/agent-controls";
import type { AgentControlsModel } from "./ui/agent-controls";

function catalogReads(catalog: () => FolderCatalog | null) {
  return {
    agents: () => visibleAgents(catalog()?.agents() ?? []),
    allAgents: (): readonly Agent[] => catalog()?.agents() ?? [],
    /** Whether the catalog's Agents have been read at all (an Agent can only be dropped once known). */
    knownAgents: () => catalog()?.agents() !== undefined,
    models: () => catalog()?.models() ?? [],
    providers: () => catalog()?.providers() ?? [],
    loading: () => {
      const state = catalog()?.state();
      return state === "loading" || state === "idle";
    },
    error: () => catalog()?.error() ?? null,
    retryCatalog: () => catalog()?.refresh(),
  };
}

export type SessionControls = ReturnType<typeof sessionAgentControls>;

/** A session's controls: each choice goes to the host at once (session.switchAgent / switchModel / update). */
export function sessionAgentControls(input: {
  host: () => HostStore | undefined;
  sessionId: string;
  disabled: () => boolean;
  onError: (message: string) => void;
  /** A picker/select/sheet closed: refocus the editor (desktop), as the source's focusInput. */
  onPickerClose?: () => void;
}) {
  const info = () => input.host()?.session(input.sessionId);
  const catalog = computed(() => {
    const directory = info()?.location.directory;
    const host = input.host();
    return directory && host ? host.catalog(directory) : null;
  });
  const reads = catalogReads(catalog);
  // A pick this composer just sent stays shown until the session shows it; settling is sticky
  // (cleared the first time the session shows the pick), so a later external switch is not
  // overridden by a stale hold.
  const pendingPick = signal<PendingSelection | undefined>(undefined);
  const sessionSelection = () => ({ agent: info()?.agent, model: info()?.model });
  effect(() => {
    const pending = pendingPick();
    if (pending && pendingSelectionSettled(sessionSelection(), pending)) pendingPick.set(undefined);
  });
  const shown = () => {
    const pending = pendingPick();
    const session = sessionSelection();
    return shownSelection(session, pending && !pendingSelectionSettled(session, pending) ? pending : undefined);
  };
  const holdPick = (pick: PendingSelection, task: () => Promise<unknown>) => {
    if (untracked(input.disabled)) return;
    pendingPick.set(pick);
    task()
      .then(() => {
        if (untracked(pendingPick) === pick) pendingPick.set(undefined);
      })
      .catch((error) => {
        if (untracked(pendingPick) === pick) pendingPick.set(undefined);
        input.onError(composerErrorMessage(error));
      });
  };
  const agent = () => resolveComposerAgent(reads.allAgents(), shown().agent);
  const selectedModel = (): ModelRef | null => shown().model ?? agent()?.model ?? catalog()?.defaultModel() ?? null;
  const selection = computed(() =>
    composerSelection({
      agents: reads.allAgents(),
      models: reads.models(),
      agentID: shown().agent,
      loading: reads.loading(),
      error: reads.error() ?? undefined,
      model: selectedModel(),
      permissions: info()?.permissions,
    }),
  );
  const modelPickerOpen = signal(false);
  const run = (task: () => Promise<unknown>) => {
    if (untracked(input.disabled)) return;
    task().catch((error) => input.onError(composerErrorMessage(error)));
  };

  const model: AgentControlsModel = {
    ...reads,
    selectedModel,
    defaultModel: () => catalog()?.defaultModel() ?? null,
    selectedAgent: () => shown().agent ?? agent()?.id,
    modelLabel: () => selection().modelLabel,
    thinking: () => {
      const current = selection();
      return current.model && current.effort && current.thinkingLabel
        ? { model: current.model, value: current.effort, label: current.thinkingLabel }
        : null;
    },
    permission: () => selection().permission,
    disabled: input.disabled,
    showMode: () => true,
    refocusOnClose: input.onPickerClose,
    modelPickerOpen: () => modelPickerOpen(),
    setModelPickerOpen: (open) => {
      if (!open || !untracked(input.disabled)) modelPickerOpen.set(open);
    },
    // The session is re-read inside the held action: setModel/setAgent
    // only POST, so clearing the hold on the response alone flickers new -> old -> new when
    // the response beats the selected event.
    selectModel: (ref) => {
      const pick = resolveModelChoice(ref, untracked(reads.models));
      holdPick({ model: pick }, async () => {
        const host = input.host();
        if (host) {
          await host.setModel(input.sessionId, pick);
          await host.refreshSessionNow(input.sessionId);
        }
      });
    },
    selectAgent: (id) =>
      holdPick({ agent: id }, async () => {
        const host = input.host();
        if (host) {
          await host.setAgent(input.sessionId, id);
          await host.refreshSessionNow(input.sessionId);
        }
      }),
    selectEffort: (variant) => {
      const current = untracked(selectedModel);
      if (!current) return;
      const pick = { ...current, variant };
      holdPick({ model: pick }, async () => {
        const host = input.host();
        if (host) {
          await host.setModel(input.sessionId, pick);
          await host.refreshSessionNow(input.sessionId);
        }
      });
    },
    selectMode: (modeId) =>
      run(async () => {
        const preset = permissionModes.find((mode) => mode.id === modeId);
        const host = input.host();
        if (preset && host) await host.setPermissions(input.sessionId, preset.rules);
      }),
  };

  return {
    model,
    selectedPermissions: () => info()?.permissions ?? agent()?.permissions,
    /** message-input.effort-cycle. */
    cycleEffort() {
      const current = untracked(selection);
      const ref = untracked(selectedModel);
      if (!current.model || !ref) return;
      const next = nextEffort(current.model, ref);
      if (next?.variant) model.selectEffort(next.variant);
    },
    /** message-input.mode-cycle. */
    cycleMode() {
      const next = resolveNextAgentModeId({ modeOptions: permissionModes, selectedMode: untracked(selection).permission.id });
      if (next) model.selectMode(next);
    },
    /**
     * The composer shows an unset level as its resolved level and unset rules as Full access:
     * apply them before a send (resolved-selection.ts), so the run matches what is shown.
     */
    async applyShownSelection() {
      const host = input.host();
      const current = untracked(info);
      if (!host || !current) return;
      const shown = untracked(selection);
      const ref = untracked(selectedModel);
      if (current.model && shown.effort && current.model.variant !== shown.effort)
        await host.setModel(input.sessionId, { ...current.model, variant: shown.effort });
      else if (!current.model && ref && shown.effort && ref.variant !== shown.effort)
        await host.setModel(input.sessionId, { ...ref, variant: shown.effort });
      // Full access only when neither the session nor its Agent has rules of its own
      // (resolved-selection.ts planSelectionApply): an Agent's Ask/custom rules are kept.
      const shownAgent = untracked(agent);
      if (!current.permissions?.length && shownAgent && !shownAgent.permissions?.length)
        await host.setPermissions(input.sessionId, DEFAULT_PERMISSION_RULES);
    },
  };
}

export type NewSessionControls = ReturnType<typeof newSessionAgentControls>;

/**
 * A new session's controls: the choices stay in the draft until the session is created with them
 * (new-workspace form: the draft's agent, model and permissions).
 */
export function newSessionAgentControls(input: {
  host: () => HostStore | undefined;
  directory: () => string | null;
  disabled: () => boolean;
  selection: () => DraftSelection | undefined;
  onSelectionChange: (selection: Omit<DraftSelection, "hostId">) => void;
  /** A picker/select closed: refocus the editor (desktop), as the source's focusInput. */
  onPickerClose?: () => void;
}) {
  const catalog = computed(() => {
    const directory = input.directory();
    const host = input.host();
    return directory && host ? host.catalog(directory) : null;
  });
  const reads = catalogReads(catalog);
  // A saved Agent the host no longer lists is dropped (new-session/model.ts liveAgent):
  // creating with its name fails with Agent not found. Until the catalog is read it is kept.
  const agentID = () => {
    const saved = input.selection()?.agent || undefined;
    if (!saved || !reads.knownAgents()) return saved;
    return reads.allAgents().some((candidate) => candidate.id === saved) ? saved : undefined;
  };
  const chosenModel = () => input.selection()?.model;
  const permissions = () => resolvePermissions(input.selection()?.permissions);
  const choose = (next: Omit<DraftSelection, "hostId">) => {
    if (!untracked(input.disabled)) input.onSelectionChange(next);
  };
  const chooseModel = (model: ModelRef | null, id = untracked(agentID) ?? "") =>
    choose({ agent: id, model, permissions: untracked(permissions) });
  const agent = () => resolveComposerAgent(reads.allAgents(), agentID());
  /**
   * The model the form shows and creates with: a saved alias or retired model resolves against
   * the catalog to the model that will actually run (an alias, the host default, then the first
   * selectable), its thinking level resolved (new-workspace-screen.tsx resolveModel). The saved
   * choice itself is not rewritten here; sending and picking save the resolved one.
   */
  const selectedModel = (): ModelRef | null => {
    const picked = chosenModel() ?? agent()?.model ?? catalog()?.defaultModel() ?? null;
    if (!picked) return null;
    const resolved = resolveAvailableModel({
      model: picked,
      catalog: reads.models(),
      providers: reads.providers(),
      defaultModel: catalog()?.defaultModel(),
    });
    return resolved ? resolveModelChoice(resolved, reads.models()) : picked;
  };
  const selection = computed(() =>
    composerSelection({
      agents: reads.allAgents(),
      models: reads.models(),
      agentID: agentID(),
      loading: reads.loading(),
      error: reads.error() ?? undefined,
      model: selectedModel(),
      permissions: permissions(),
    }),
  );
  const modelPickerOpen = signal(false);
  const model: AgentControlsModel = {
    ...reads,
    selectedModel,
    defaultModel: () => catalog()?.defaultModel() ?? null,
    selectedAgent: () => agentID() ?? agent()?.id,
    modelLabel: () => selection().modelLabel,
    thinking: () => {
      const current = selection();
      return current.model && current.effort && current.thinkingLabel
        ? { model: current.model, value: current.effort, label: current.thinkingLabel }
        : null;
    },
    permission: () => selection().permission,
    disabled: input.disabled,
    showMode: () => true,
    refocusOnClose: input.onPickerClose,
    modelPickerOpen: () => modelPickerOpen(),
    setModelPickerOpen: (open) => {
      if (!open || !untracked(input.disabled)) modelPickerOpen.set(open);
    },
    selectModel: (ref) => chooseModel(resolveModelChoice(ref, untracked(reads.models))),
    selectAgent: (id) => chooseModel(null, id),
    selectEffort: (variant) => {
      const current = untracked(selectedModel);
      if (current) chooseModel({ ...current, variant });
    },
    selectMode: (id) => {
      const mode = permissionModes.find((item) => item.id === id);
      if (mode) choose({ agent: untracked(agentID) ?? "", model: untracked(chosenModel) ?? null, permissions: mode.rules });
    },
  };
  return {
    model,
    /** What the session is created with. `modelVerifiedAt` is when the form's catalog read last found
     * this model selectable (verifiedCatalogRead), so Create need not re-read the catalog first. */
    choice: () => {
      const current = untracked(selection);
      const ref = untracked(selectedModel);
      const model = ref ? { ...ref, ...(current.effort ? { variant: current.effort } : {}) } : undefined;
      const verifiedAt = model && isAvailableModel(model, untracked(reads.models)) ? untracked(catalog)?.modelsVerifiedAt() : null;
      return {
        agent: untracked(agent)?.id,
        model,
        ...(verifiedAt ? { modelVerifiedAt: verifiedAt } : {}),
        permissions: untracked(permissions),
      };
    },
    cycleEffort() {
      const current = untracked(selection);
      const ref = untracked(selectedModel);
      if (!current.model || !ref) return;
      const next = nextEffort(current.model, ref);
      if (next?.variant) model.selectEffort(next.variant);
    },
    cycleMode() {
      const next = resolveNextAgentModeId({ modeOptions: permissionModes, selectedMode: untracked(selection).permission.id });
      if (next) model.selectMode(next);
    },
  };
}
