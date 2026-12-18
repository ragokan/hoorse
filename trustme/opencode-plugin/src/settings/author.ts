// The turn's author (INTERFACES.md §4): the metadata.trustme.author of the session's latest message that started a
// turn. undefined means an automation turn (or any turn no person started). OpenCode 2.6 records an automation's prompt
// as a synthetic message (metadata.source "automation"), not a user message, so it counts as a turn's start too: a
// schedule prompting a chat a person wrote in must not act as that person. Other synthetic messages (a background job's
// note) start no turn. A subagent session has no message of its own with an author, so it inherits its parent's.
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

/** An automation's prompt: OpenCode 2.6 records it as a synthetic message with metadata.source "automation". */
export function isAutomationPrompt(message: MessageLike): boolean {
  if (message.type !== "synthetic") return false;
  const metadata = message.metadata;
  return (
    metadata !== null &&
    typeof metadata === "object" &&
    (metadata as Record<string, unknown>).source === "automation"
  );
}

/** A message that starts a turn: a user message (a person's or another agent's) or an automation's prompt. */
export function startsTurn(message: MessageLike): boolean {
  return message.type === "user" || isAutomationPrompt(message);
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
    const last = messages.toReversed().find(startsTurn);
    const author = authorFromMetadata(last?.metadata);
    if (author !== undefined) return author;
    // A turn's start without an author is an automation (or an agent message): stop there.
    if (last !== undefined && parentID === undefined) return undefined;
    current = parentID;
  }
  return undefined;
}
