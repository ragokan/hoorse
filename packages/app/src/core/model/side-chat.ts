// Side chats: forks of a session listed in its opencode-improved annotation (`sideChats`), shown in
// the side panel.
import { SideChatAnnotation } from "@hoorse/protocol/session-annotation";
import { SideChatArchived as SideChatArchivedSchema } from "@hoorse/protocol/app-validation";
import { ArkErrors } from "arktype/runtime";
import type { SessionInfo } from "../types";

/** The Side chat a fork is named on open (side-chat/host.ts). */
export const SIDE_CHAT_TITLE = "Side chat";

/** `sessions.archive`'s reply as Side chat's archive reads it; throws unless it is one. */
export function parseSideChatArchived(value: unknown) {
  return SideChatArchivedSchema.assert(value);
}

export interface SideChatTabs {
  rev: number;
  sessionIDs: readonly string[];
}

/** A session's Side chats as a read (the app's `ReadState`): loading until the session is known. */
export type SideChatsState =
  | { phase: "loading"; data: SideChatTabs | undefined }
  | { phase: "ready"; data: SideChatTabs }
  | { phase: "error"; data: SideChatTabs | undefined; error: unknown };

/**
 * One session's Side chats from its record (source.ts `getSnapshot`): its own annotation's list,
 * `{ rev: 0, sessionIDs: [] }` when it has none or carries a copy of another session's, and an
 * error when its own annotation is invalid. `previous` keeps the result's identity while it is
 * unchanged and its data through loading and errors.
 */
export function readSideChats(session: SessionInfo | undefined, sessionID: string, previous?: SideChatsState): SideChatsState {
  if (!session) return { phase: "loading", data: previous?.data };
  const raw = session.metadata?.["opencode-improved"];
  const owned =
    !!raw && typeof raw === "object" && !Array.isArray(raw) && (raw as { sessionID?: unknown }).sessionID === sessionID;
  const result = raw == null ? undefined : SideChatAnnotation(raw);
  if (owned && result instanceof ArkErrors) return { phase: "error", data: previous?.data, error: new Error(result.summary) };
  const data: SideChatTabs =
    result && !(result instanceof ArkErrors) && owned
      ? { rev: result.rev, sessionIDs: result.sideChats ?? [] }
      : { rev: 0, sessionIDs: [] };
  if (previous?.phase === "ready" && JSON.stringify(previous.data) === JSON.stringify(data)) return previous;
  return { phase: "ready", data };
}