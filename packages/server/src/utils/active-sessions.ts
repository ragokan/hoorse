import type { OpenCodeClient, SessionInfo } from "@opencode/client";

/**
 * Every unarchived session, read page by page. A failed, malformed or looping read throws,
 * so nothing is pruned from a partial inventory: unreachable is not deleted.
 */
export async function sessionInventory(opencode: OpenCodeClient, pageSignal?: () => AbortSignal) {
  const sessions: SessionInfo[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await opencode.session.list(
      { archived: false, limit: 200, cursor },
      pageSignal ? { signal: pageSignal() } : undefined,
    );
    if (!Array.isArray(page.data)) throw new Error("OpenCode returned a malformed session page");
    sessions.push(...page.data);
    cursor = page.cursor.next ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("OpenCode repeated a session page");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return sessions;
}
