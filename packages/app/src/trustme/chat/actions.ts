// The chat actions the header, tabs and chat list share: start a chat in the agent's folder, go to the main
// conversation, close (archive) an extra chat, and clear a chat.
import { navigate } from "../../app";
import { type HostStore, isAutomationWake, sessionIsRunning } from "../../core";
import { showArchiveToast } from "../../features/history/archive-undo";
import { confirmSessionArchive } from "../../features/session/side-chat";
import { confirmDialog } from "../../ui";
import { trustmeAgents } from "../agents/store";

/** Starts a chat in the agent's folder and opens it. */
export async function startChat(host: HostStore, directory: string): Promise<void> {
  const session = await host.createSession({ directory });
  navigate({ kind: "session", hostId: host.id, sessionId: session.id });
}

/** Opens the agent's main conversation (the daemon creates it on first open). */
export async function openMainChat(host: HostStore, directory: string): Promise<void> {
  const sessionId = await trustmeAgents(host).main(directory);
  navigate({ kind: "session", hostId: host.id, sessionId });
}

/**
 * Archives an extra chat (a tab's close). Asks first when work or subagents would stop, and the archive toast offers
 * Undo. Closing the chat on screen goes back to the main conversation. Resolves false when the person declines.
 */
export async function closeChat(host: HostStore, directory: string, sessionId: string, onScreen: boolean): Promise<boolean> {
  const archived = await host.archiveBranch(sessionId, (inspection) => confirmSessionArchive(inspection));
  if (!archived) return false;
  showArchiveToast(host, [sessionId]);
  if (onScreen) await openMainChat(host, directory);
  return true;
}

const CLEAR_RUNNING = "Wait for the reply to finish, then clear the chat.";

/**
 * Deletes every message of a chat for everyone who uses the agent, after asking: OpenCode's revert to the chat's first
 * prompt, committed. The chat itself stays, so its schedules and the agents that message it still reach it, and the
 * agent's memories stay. Resolves false when the person declines or the chat has no prompt to clear from.
 */
export async function clearChat(host: HostStore, sessionId: string, agentName: string): Promise<boolean> {
  if (sessionIsRunning(host.sessionStatus(sessionId))) throw new Error(CLEAR_RUNNING);
  const confirmed = await confirmDialog({
    title: "Clear chat?",
    message: "Every message in this chat is deleted for everyone who uses " + agentName + ". Memories stay. This can't be undone.",
    confirmLabel: "Clear",
    destructive: true,
  });
  if (!confirmed) return false;
  if (sessionIsRunning(host.sessionStatus(sessionId))) throw new Error(CLEAR_RUNNING);
  // The first prompt: a person's or a schedule's (the rewind targets OpenCode accepts, HostStore.rewind).
  const page = await host.api.listMessages(sessionId, { limit: 50, order: "asc" });
  const first = page.data.find((message) => message.type === "user" || isAutomationWake(message));
  if (!first) return false;
  await host.api.revertStage(sessionId, first.id, false);
  try {
    await host.api.revertCommit(sessionId);
  } catch {
    throw new Error("Clearing didn't finish. Clear the chat again to complete it.");
  }
  const timeline = host.timeline(sessionId);
  await (timeline ? timeline.load() : host.refreshSessionNow(sessionId));
  return true;
}
