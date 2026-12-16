// The chat actions the header, tabs and chat list share: start a chat in the agent's folder, go to the main
// conversation, and close (archive) an extra chat.
import { navigate } from "../../app";
import type { HostStore } from "../../core";
import { showArchiveToast } from "../../features/history/archive-undo";
import { confirmSessionArchive } from "../../features/session/side-chat";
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
  const archived = await host.archiveBranch(sessionId, (inspection) => confirmSessionArchive(sessionId, inspection));
  if (!archived) return false;
  showArchiveToast(host, [sessionId]);
  if (onScreen) await openMainChat(host, directory);
  return true;
}
