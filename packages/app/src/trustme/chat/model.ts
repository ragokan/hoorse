// An agent's chats: its folder's top-level sessions. The main conversation is the agent's; every other top-level
// session in the folder is an extra chat, in the order they were started (a new chat lands at the end, like a tab).
import { compareText, type SessionInfo } from "../../core";
import { sameDirectory } from "../agents/types";

/** The label of a chat without a title yet (OpenCode names a chat from its first message). */
export const NEW_CHAT_TITLE = "New chat";

/** A chat's label: its title, or "New chat" until one exists. */
export function chatTitle(session: Pick<SessionInfo, "title"> | undefined): string {
  const title = session?.title?.trim();
  return title ? title : NEW_CHAT_TITLE;
}

/**
 * The extra chats of an agent's folder: its top-level sessions that are not archived and not the main conversation.
 * `current` (the session on screen) is listed too when it belongs to the folder, even if the catalog lags behind it.
 */
export function agentChats(
  sessions: readonly SessionInfo[],
  directory: string,
  options: { mainSessionId?: string; current?: SessionInfo },
): SessionInfo[] {
  const chats = sessions.filter((session) => isExtraChat(session, directory, options.mainSessionId));
  const current = options.current;
  if (current && !chats.some((session) => session.id === current.id) && isExtraChat(current, directory, options.mainSessionId)) {
    chats.push(current);
  }
  return chats.sort((a, b) => a.time.created - b.time.created || compareText(a.id, b.id));
}

function isExtraChat(session: SessionInfo, directory: string, mainSessionId: string | undefined): boolean {
  return (
    sameDirectory(session.location.directory, directory) &&
    !session.parentID &&
    !session.time.archived &&
    session.id !== mainSessionId
  );
}

/**
 * The past chats of an agent's folder: its archived top-level sessions (a closed chat, an imported earlier chat), the
 * latest ended first. `archived` is the host's archive read (`HostStore.archivedSessions()`), undefined until read.
 */
export function pastChats(archived: readonly SessionInfo[] | undefined, directory: string, mainSessionId?: string): SessionInfo[] {
  return (archived ?? [])
    .filter((session) => sameDirectory(session.location.directory, directory) && !session.parentID && session.id !== mainSessionId)
    .sort((a, b) => pastChatEnded(b) - pastChatEnded(a) || compareText(a.id, b.id));
}

/**
 * When a past chat ended: its archive time (a closed chat's close; an imported chat's last message), else its update.
 * Not `time.updated` first: OpenCode sets that to the import's time on an imported chat.
 */
function pastChatEnded(session: Pick<SessionInfo, "time">): number {
  return session.time.archived ?? session.time.updated;
}

/** A past chat's day: "Dec 6", with the year when it is not this year's. */
export function pastChatDate(session: Pick<SessionInfo, "time">, now = Date.now()): string {
  const day = new Date(pastChatEnded(session));
  const thisYear = day.getFullYear() === new Date(now).getFullYear();
  return day.toLocaleDateString("en", thisYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** The folder's name (its last path segment). */
export function folderName(directory: string | null | undefined): string {
  return directory?.replace(/\/+$/, "").split("/").at(-1) ?? "";
}
