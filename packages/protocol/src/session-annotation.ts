import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import { SideChatAnnotation, UnreadAnnotation } from "./session-annotation-records.js";

export { SideChatAnnotation, UnreadAnnotation };

interface AnnotatedSession {
  id: string;
  metadata?: Readonly<Record<string, unknown>>;
}

/** The session's own record. A record copied from a parent or fork names another owner. */
export function sessionAnnotation(session: AnnotatedSession) {
  const annotation = session.metadata?.["opencode-improved"];
  // Most native sessions have no marker; schema failures allocate an Error for each tree read.
  if (annotation == null) return null;
  const parsed = UnreadAnnotation(annotation);
  if (parsed instanceof type.errors || parsed.sessionID !== session.id) return null;
  return parsed;
}

/** The Side chats a session's own record lists. A copy of another session's record counts for nothing. */
export function ownedSideChats(session: AnnotatedSession): readonly string[] {
  const marker = session.metadata?.["opencode-improved"];
  if (marker == null) return [];
  const result = SideChatAnnotation(marker);
  return !(result instanceof type.errors) && result.sessionID === session.id
    ? (result.sideChats ?? [])
    : [];
}
