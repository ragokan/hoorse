import type { SessionInfo, SessionMessageInfo } from "@opencode/client";
import type { OwnServiceClient } from "../runtime/own-service.js";

export interface UserMark {
  id: string;
  at: number;
}

export async function* history(
  client: OwnServiceClient,
  sessionID: string,
  type: "user" | "assistant" | "synthetic",
  signal: AbortSignal,
) {
  let cursor: string | undefined;
  do {
    const page = await client.session.message.list(
      { sessionID, type, limit: 32, ...(cursor ? { cursor } : { order: "desc" }) },
      { signal },
    );
    yield* page.data;
    if (!page.data.length || page.cursor.next === cursor) return;
    cursor = page.cursor.next ?? undefined;
  } while (cursor);
}

/** Grants use live rows, not stored copies of IDs. Forks copy their timestamps. */
function humanText(message: SessionMessageInfo, session: SessionInfo): string | undefined {
  if (message.type !== "user" || !message.text.trim()) return undefined;
  if (session.fork && message.time.created <= session.time.created) return undefined;
  const metadata = message.metadata ?? {};
  if (
    "automation" in metadata ||
    "schedule" in metadata ||
    "opencodeImprovedInput" in metadata ||
    message.text.startsWith("You are a subagent spawned by another session.\n")
  )
    return undefined;
  return message.text;
}

export async function userEvidence(
  client: OwnServiceClient,
  session: SessionInfo,
  target: string | undefined,
  signal: AbortSignal,
) {
  if (session.parentID) return null;
  // Native message listing includes the old tail until the staged rewind commits.
  if (session.revert) return { latest: null, authorized: false };
  // The target has already been validated as a session ID. Match the complete token.
  const pasted = target && new RegExp(`(?<![A-Za-z0-9_])${target}(?![A-Za-z0-9_])`);
  let latest: UserMark | null = null;
  for await (const message of history(client, session.id, "user", signal)) {
    const text = humanText(message, session);
    if (text === undefined) continue;
    latest ??= { id: message.id, at: message.time.created };
    if (!pasted || pasted.test(text)) return { latest, authorized: pasted !== undefined };
  }
  return { latest, authorized: false };
}
