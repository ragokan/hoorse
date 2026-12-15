// Running the app's slash commands from the session composer, including /compact (`session.compact`). /btw asks
// through side-question.tsx (btwQuestions.ask); /side forks through side-chat/host.ts
// `bindSideChatActions(...).fork` (HostStore.openSideChat) into a Side chat tab.
import { activeSidePanelScope, chatSessionForScope, navigate, openInSidePanel, scopeKey, shellHosts, type SidePanelScope } from "../../app";
import type { HostStore, ModelRef, PermissionRule, SessionInfo } from "../../core";
import { confirmDialog, toast } from "../../ui";
import { showArchiveToast } from "../history/archive-undo";
import { review, reviewQuestion } from "./archive";
import { composerErrorMessage } from "./error-message";
import { type ComposerDraft, prepareNewSessionDraft } from "./draft";
import { askSideQuestion } from "./side-question";
import { accountSelectionError, type ClientSlashCommand, executeClientSlashCommand, type ResolvedClientSlashCommand } from "./logic/client-commands";

export interface ClientCommandContext {
  host: HostStore;
  hostId: string;
  sessionId: string;
  draft: ComposerDraft;
  /** The composer's committed selection (the source's AgentControlsProps). */
  providerID: string | undefined;
  agent: string | undefined;
  model: ModelRef | null;
  permissions: PermissionRule[] | undefined;
  /** The session is mid-turn: /compact then waits for the turn to end. */
  running: boolean;
  /** Applies the shown level and mode (a compaction runs on the session's model). */
  applyShownSelection: () => Promise<void>;
}

/** resolveClientArchiveLauncher: where the fresh draft opens, the session's project. */
function launcherDirectory(host: HostStore, session: SessionInfo): string {
  // Native shares this fallback identity across empty Git repositories.
  if (session.projectID === "global") return session.location.directory;
  const project = host.projects().find((item) => item.id === session.projectID);
  if (!project?.canonical.trim()) throw new Error("The session project is unavailable.");
  return project.canonical;
}

/**
 * archiveClientSession: inspect, ask when work stops or subagents go with it, archive. /exit stays
 * pending until the archive is done; /clear moves to its fresh draft at acceptance and reports a
 * later failure as a toast.
 */
async function archiveAgent(context: ClientCommandContext, replaceWithDraft: boolean): Promise<void> {
  const { host, sessionId } = context;
  const session = host.session(sessionId);
  if (!session) throw new Error("The session is not loaded.");
  const launcher = replaceWithDraft ? launcherDirectory(host, session) : undefined;
  const checked = await review(host, sessionId);
  if (!checked) return;
  const question = reviewQuestion(checked);
  if (question && !(await confirmDialog(question))) return;
  if (!launcher) {
    await host.archive(sessionId, checked.check);
    showArchiveToast(host, [sessionId]);
    return;
  }
  const route = await prepareNewSessionDraft({
    hostId: context.hostId,
    folder: launcher,
    setup: {
      agent: context.agent ?? session.agent,
      model: context.model ?? session.model,
      permissions: context.permissions ?? session.permissions,
    },
  });
  navigate(route);
  void host.archive(sessionId, checked.check).then(
    () => showArchiveToast(host, [sessionId]),
    (error: unknown) => toast.error(composerErrorMessage(error)),
  );
}

/** The panel the side commands open into: the route's folder, else the session's own (useSessionFolder). */
function sidePanelScopeFor(context: ClientCommandContext): SidePanelScope {
  const active = activeSidePanelScope();
  if (active?.hostId === context.hostId) return active;
  const folder = shellHosts().sessionFolder(context.hostId, context.sessionId);
  if (!folder) throw new Error("The session folder is not available.");
  return { hostId: context.hostId, folder, sessionId: context.sessionId };
}

/**
 * /side (bindSideChatActions `fork`): forks this composer's session into a Side chat tab. The tab is listed
 * under the route's session (the session feature's SyncedSideChats keeps the panel to that list), so a
 * Side chat's composer forks itself under it, as the panel's `session.side-chat` does.
 */
async function forkSideChat(context: ClientCommandContext): Promise<string> {
  const scope = sidePanelScopeFor(context);
  const owner = chatSessionForScope(scope)?.sessionId ?? context.sessionId;
  const id = await context.host.openSideChat({ sessionID: owner, key: scopeKey(scope) }, context.sessionId);
  // side-chat.tsx `sideChatTarget` (the session feature imports the composer, so it is spelled out here).
  openInSidePanel({ scope, target: { kind: "side-chat", hostId: context.hostId, sessionID: id, ownerSessionID: owner } });
  return id;
}

export function runClientCommand(command: ClientSlashCommand | ResolvedClientSlashCommand, context: ClientCommandContext): Promise<void> {
  return executeClientSlashCommand(command, {
    hasAttachments: context.draft.getSnapshot().files.length > 0,
    clear: () => context.draft.discard(),
    ask: (prompt) => {
      askSideQuestion({ scope: sidePanelScopeFor(context), hostId: context.hostId, sessionId: context.sessionId, host: context.host, prompt });
    },
    fork: () => forkSideChat(context),
    compact: async () => {
      await context.applyShownSelection();
      await context.host.compact(context.sessionId);
      // OpenCode accepts it mid-turn and runs it once the turn ends, as it does a steered prompt.
      if (context.running) toast.show("Compaction starts when this turn ends", { variant: "info" });
    },
    selectAccount: () => Promise.reject(accountSelectionError(context.providerID)),
    archive: (replaceWithDraft) => archiveAgent(context, replaceWithDraft),
  });
}
