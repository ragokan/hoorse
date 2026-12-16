// The turn's author (INTERFACES.md §4): the latest user message's metadata.trustme.author in the
// session. undefined means an automation turn (or any turn no person started). A subagent session
// has no user message of its own with an author, so it inherits its parent's latest author.
import type { Plugin } from "@opencode/plugin";

const AUTHOR = /^[a-z0-9-]{1,32}$/;
const MAX_PARENT_DEPTH = 8;

export function authorFromMetadata(metadata: unknown): string | undefined {
  if (metadata === null || typeof metadata !== "object") return undefined;
  const trustme = (metadata as Record<string, unknown>).trustme;
  if (trustme === null || typeof trustme !== "object") return undefined;
  const author = (trustme as Record<string, unknown>).author;
  return typeof author === "string" && AUTHOR.test(author) ? author : undefined;
}

interface MessageLike {
  type?: unknown;
  metadata?: unknown;
}

export async function resolveAuthor(
  ctx: Plugin.Context,
  sessionID: string,
): Promise<string | undefined> {
  let current: string | undefined = sessionID;
  for (let depth = 0; depth < MAX_PARENT_DEPTH && current !== undefined; depth++) {
    let parentID: string | undefined;
    try {
      parentID = (await ctx.session.get({ sessionID: current })).parentID;
    } catch {
      // A session that cannot be read has no author.
      return undefined;
    }
    let messages: readonly MessageLike[] = [];
    try {
      messages = (await ctx.session.context({
        sessionID: current,
      })) as unknown as readonly MessageLike[];
    } catch {
      // Same as an empty history.
      messages = [];
    }
    const last = messages.toReversed().find((message) => message.type === "user");
    const author = authorFromMetadata(last?.metadata);
    if (author !== undefined) return author;
    // A real user message without an author is an automation (or an agent message): stop there.
    if (last !== undefined && parentID === undefined) return undefined;
    current = parentID;
  }
  return undefined;
}
