import type { Context } from "@opencode/plugin/promise/plugin";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import type { SessionInfo } from "@opencode/client";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { ownService } from "./service.js";
import { isContextSessionNotFound, isNativeError } from "./native-errors.js";
import { readCatalog } from "./native-catalog.js";

/**
 * The session a tool's `sessionID` names. A model sometimes passes an ID that names no session or a
 * child's title: either is a ToolError that says what to pass, never native's bare not-found or
 * schema error, which reach a caller as "Tool.Error", an empty message or "Schema validation failed".
 */
export async function namedSession(ctx: Pick<Context, "session">, sessionID: string) {
  const hint = "sessionID must be the ID returned by a subagent call (ses_...), not a title";
  try {
    return await ctx.session.get({ sessionID });
  } catch (error) {
    // Native decodes the ID before it looks it up: a title fails there, the Context's only schema.
    if (isNativeError(error, "SchemaError"))
      throw new ToolError({ message: `${JSON.stringify(sessionID)} is not a session ID; ${hint}` });
    if (isContextSessionNotFound(error))
      throw new ToolError({ message: `Session ${sessionID} was not found; ${hint}` });
    throw error;
  }
}

export async function descendant(ctx: Context, callerID: string, sessionID: string) {
  const target = await namedSession(ctx, sessionID);
  let session = target;
  const visited = new Set<string>();
  for (let parentID = session.parentID; parentID !== undefined;) {
    if (parentID === callerID) return target;
    if (visited.has(session.id)) break;
    visited.add(session.id);
    session = await ctx.session.get({ sessionID: parentID });
    parentID = session.parentID;
  }
  throw new ToolError({
    message: `Session ${sessionID} is not a descendant of the current session`,
  });
}

export class SubtreeLimitError extends Error {}

export async function subtree(
  callerID: string,
  signal?: AbortSignal,
  limit = Infinity,
  liveClient?: OwnServiceClient,
) {
  if (liveClient) return liveSubtree(liveClient, callerID, signal, limit);
  return exactSubtree(await ownService(signal), callerID, signal, limit, {
    calls: Infinity,
  });
}

/** Native calls an observer's exact walk may spend before it switches to flat discovery. */
const EXACT_WALK_CALLS = 64;

/** The calls a walk has left; each native call spends one. */
interface CallBudget {
  calls: number;
}

async function exactSubtree(
  client: OwnServiceClient,
  callerID: string,
  signal: AbortSignal | undefined,
  limit: number,
  budget: CallBudget,
) {
  const sessions: SessionInfo[] = [];
  const parents = [callerID];
  const visited = new Set(parents);
  for (const parentID of parents) {
    const children = await childSessions(client, parentID, signal, limit - visited.size, budget);
    for (const session of children) {
      if (visited.has(session.id)) continue;
      visited.add(session.id);
      sessions.push(session);
      parents.push(session.id);
    }
  }
  return sessions;
}

async function childSessions(
  client: OwnServiceClient,
  parentID: string,
  signal: AbortSignal | undefined,
  limit: number,
  budget: CallBudget,
) {
  const sessions: SessionInfo[] = [];
  /** One native call; a walk over budget would otherwise outlast its caller's deadline. */
  const spend = () => {
    signal?.throwIfAborted();
    if (--budget.calls < 0)
      throw new SubtreeLimitError("Native subtree walk exceeds its call budget");
  };
  const add = (session: SessionInfo) => {
    if (sessions.length >= limit)
      throw new SubtreeLimitError("Native subtree exceeds completion observation limit");
    sessions.push(session);
  };
  for (const archived of [false, true])
    await readCatalog(client, archived, signal, add, { parentID, beforePage: spend });
  return sessions;
}

/**
 * The tree status, wait and attention observe. The exact walk, archived members included, is
 * tried first, within a native-call budget. A tree too large or too deep for it is mostly history,
 * and a deep chain of finished sessions costs two sequential calls per parent, enough to outlast
 * attention's own 2 s deadline before the size limit ever trips. Either way it falls back to the
 * live walk, where archived and finished sessions never use the bound: only `limit` unfinished
 * sessions remain observable, and a larger one still throws `SubtreeLimitError`.
 */
export async function observedSubtree(
  client: OwnServiceClient,
  rootID: string,
  signal: AbortSignal | undefined,
  limit: number,
) {
  try {
    return await exactSubtree(client, rootID, signal, limit, { calls: EXACT_WALK_CALLS });
  } catch (error) {
    if (!(error instanceof SubtreeLimitError)) throw error;
  }
  return liveSubtree(client, rootID, signal, limit);
}

/**
 * Notification observation uses the native flat catalog, not one request per historical parent.
 * Finished unarchived sessions are still inspected for pending input, but do not consume the
 * live admission bound. Archive/agent inspection uses the all-history bound above.
 *
 * Archived sessions are connectivity: they are walked so that a live descendant stays under its
 * ancestor when an intermediate was archived on its own. They do not count against the bound.
 * Read the archived catalog only when a live session hangs below a parent that is not unarchived.
 */
async function liveSubtree(
  client: OwnServiceClient,
  rootID: string,
  signal: AbortSignal | undefined,
  limit: number,
) {
  const children = new Map<string, SessionInfo[]>();
  const unarchived = new Set<string>();
  const index = (session: SessionInfo) => {
    const parentID = session.parentID;
    if (!parentID) return;
    const siblings = children.get(parentID) ?? [];
    siblings.push(session);
    children.set(parentID, siblings);
  };
  await readCatalog(client, false, signal, (session) => {
    unarchived.add(session.id);
    index(session);
  });
  const detached = (id: string) => id !== rootID && !unarchived.has(id);
  if ([...children.keys()].some(detached)) await readCatalog(client, true, signal, index);
  const parents = [rootID];
  const visited = new Set(parents);
  const sessions: SessionInfo[] = [];
  let live = 1;
  for (const id of parents)
    for (const session of children.get(id) ?? []) {
      if (visited.has(session.id)) continue;
      visited.add(session.id);
      parents.push(session.id);
      if (!unarchived.has(session.id)) {
        continue;
      }
      if (session.outcome === undefined && ++live > limit)
        throw new SubtreeLimitError("Live native subtree exceeds completion observation limit");
      sessions.push(session);
    }
  return sessions;
}
