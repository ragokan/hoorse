import { ArkErrors } from "arktype/runtime";
import { StoredEdge } from "#aot/src/delegation/delegation.schema.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { locked } from "../runtime/locks.js";
import { canonical } from "./values.js";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { unarchiveSession } from "./unarchive.js";
import { ownService } from "./service.js";
import { publishEdgesChange } from "./changes.js";
import { scanEntries } from "./storage-scan.js";

export interface Edge {
  version: 1;
  parentSessionID: string;
  messageID: string;
  callID: string;
  sessionID: string;
  operationID: string;
  inputDigest: string;
  inputID: string;
  logicalDepth: number;
  group: string | null;
  kind: "native";
  createdAt: number;
}

/** An attention owner in the local native tree. */
export interface SessionHop {
  hostID: string;
  sessionID: string;
}

export function digest(value: string) {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

const CURRENT_PREFIX = "delegation/current/";

/**
 * The key that names the last committed operation for a parent and local child, written
 * with every edge. It is also the lock the edge's policy changes run under.
 */
export function observationKey(edge: Pick<Edge, "parentSessionID" | "sessionID">, localID: string) {
  return `${CURRENT_PREFIX}${edge.parentSessionID}/${localID}/${edge.sessionID}`;
}

/** Pure read normalization: no scan-time writes can overwrite a concurrent edge update. */
export function readEdge(value: unknown): Edge | undefined {
  const edge = StoredEdge(value);
  return edge instanceof ArkErrors ? undefined : edge;
}

/** Stable local identity for existing operation and attention-notice keys. */
export async function hostID(ctx: Context) {
  return locked("delegation/host-id", async () => {
    const saved = await ctx.storage.get("delegation/host-id");
    if (typeof saved === "string") return saved;
    const id = `host_${crypto.randomUUID()}`;
    await ctx.storage.set("delegation/host-id", id);
    return id;
  });
}

export async function recordEdge(
  ctx: Context,
  context: ToolContext,
  sessionID: string,
  input: Record<string, unknown>,
): Promise<Edge> {
  return locked(`archive/session/${sessionID}`, async () => {
    context.signal.throwIfAborted();
    if ((await ctx.session.get({ sessionID: context.sessionID })).time.archived !== undefined)
      throw new ToolError({ message: "An archived session cannot delegate children" });
    const localID = await hostID(ctx);
    const operationID = digest(
      `${localID}/${context.sessionID}/${context.messageID}/${context.id}`,
    );
    const inputDigest = digest(canonical(input));
    const existing = readEdge(await ctx.storage.get(`delegation/edge/${operationID}`));
    if (existing !== undefined) {
      if (existing.sessionID !== sessionID || existing.inputDigest !== inputDigest)
        throw new ToolError({ message: "Delegation call identity reused with different input" });
      return existing;
    }
    if (typeof input.sessionID === "string") await unarchiveAutomaticChild(ctx, sessionID);
    const edge: Edge = {
      version: 1,
      parentSessionID: context.sessionID,
      messageID: context.messageID,
      callID: context.id,
      sessionID,
      operationID,
      inputDigest,
      inputID: `msg_${digest(operationID + "/prompt").slice(0, 26)}`,
      logicalDepth: (await logicalDepth(ctx, context.sessionID)) + 1,
      group: typeof input.group === "string" ? input.group : null,
      kind: "native",
      createdAt: Date.now(),
    };
    await locked(observationKey(edge, localID), async () => {
      if (typeof input.group !== "string")
        edge.group = (await currentEdgeFor(ctx, edge))?.group ?? null;
      // The pointer first: one that names no edge yet makes readers look at every edge, while an edge no pointer names
      // is one `currentEdgesOf` misses.
      await ctx.storage.set(observationKey(edge, localID), operationID);
      await ctx.storage.set(`delegation/edge/${operationID}`, { ...edge });
    });
    await publishEdgesChange(ctx).catch(() => undefined);
    return edge;
  });
}

/**
 * Older versions archived a finished child on their own and marked it; a follow-up still revives one.
 * Called under archive/session/<id>. Every other archive is final.
 */
export async function unarchiveAutomaticChild(ctx: Context, sessionID: string) {
  const client = await ownService();
  const session = await client.session.get({ sessionID });
  if (session.time.archived === undefined) return;
  const key = `delegation/automatic-archive/${sessionID}`;
  if ((await ctx.storage.get(key)) !== session.time.archived)
    throw new ToolError({ message: "Session was explicitly archived; create a new child" });
  await unarchiveSession(client, session);
  await ctx.storage.remove(key);
}

export async function edges(ctx: Context) {
  const result: Edge[] = [];
  for await (const entry of scanEntries(ctx, "delegation/edge/")) {
    // Inbound peer receipts used the quiet kind but never established a local edge.
    if (entry.key.startsWith("delegation/edge/inbound-")) continue;
    const edge = readEdge(entry.value);
    if (edge !== undefined) result.push(edge);
  }
  return result.toSorted((a, b) => a.createdAt - b.createdAt);
}

/**
 * Current policy belongs to the last committed operation for each parent and destination child:
 * the edge its key's pointer names, else the newest edge recorded for the key. The pointers are
 * read as one paged scan, not one request per child; history is only ever read whole.
 */
export async function currentEdges(ctx: Context, snapshot?: readonly Edge[]) {
  const localID = await hostID(ctx);
  const current = new Map<string, Edge>();
  const byOperation = new Map<string, Edge>();
  for (const edge of snapshot ?? (await edges(ctx))) {
    current.set(observationKey(edge, localID), edge);
    byOperation.set(edge.operationID, edge);
  }
  if (current.size === 0) return [];
  const pointers = new Map<string, unknown>();
  for await (const entry of scanEntries(ctx, CURRENT_PREFIX)) pointers.set(entry.key, entry.value);
  for (const [key] of current) {
    const operationID = pointers.get(key);
    if (typeof operationID !== "string") continue;
    const edge = byOperation.get(operationID);
    if (edge && observationKey(edge, localID) === key) current.set(key, edge);
  }
  return [...current.values()];
}

/**
 * Parents with an edge no pointer names, from a build before pointers or one that wrote the edge first. Looked for
 * once per folder: `recordEdge` writes a pointer before every edge since.
 */
const unindexed = new WeakMap<Context["storage"], Promise<ReadonlySet<string>>>();

async function parentsWithoutPointers(ctx: Context, localID: string) {
  const pointers = new Set<string>();
  for await (const entry of scanEntries(ctx, CURRENT_PREFIX)) pointers.add(entry.key);
  return new Set(
    (await edges(ctx))
      .filter((edge) => !pointers.has(observationKey(edge, localID)))
      .map((edge) => edge.parentSessionID),
  );
}

/**
 * `currentEdges` of one parent, read through its own pointers. Edges are never pruned, so the full read grows
 * with every subagent the host has run.
 */
export async function currentEdgesOf(ctx: Context, parentSessionID: string) {
  const localID = await hostID(ctx);
  let known = unindexed.get(ctx.storage);
  if (!known) {
    known = parentsWithoutPointers(ctx, localID);
    unindexed.set(ctx.storage, known);
    known.catch(() => unindexed.delete(ctx.storage));
  }
  const full = async () =>
    (await currentEdges(ctx)).filter((edge) => edge.parentSessionID === parentSessionID);
  if ((await known).has(parentSessionID)) return full();
  const result: Edge[] = [];
  for await (const { key, value } of scanEntries(ctx, `${CURRENT_PREFIX}${parentSessionID}/`)) {
    const edge =
      typeof value === "string"
        ? readEdge(await ctx.storage.get(`delegation/edge/${value}`))
        : undefined;
    if (!edge || observationKey(edge, localID) !== key) return full();
    result.push(edge);
  }
  return result.toSorted((a, b) => a.createdAt - b.createdAt);
}

/** Resolve the current pointer without scanning history unless it is absent or stale. */
export async function currentEdgeFor(
  ctx: Context,
  edge: Pick<Edge, "parentSessionID" | "sessionID">,
) {
  const localID = await hostID(ctx);
  const key = observationKey(edge, localID);
  const pointer = await ctx.storage.get(key);
  if (typeof pointer === "string" && !pointer.startsWith("inbound-")) {
    const current = readEdge(await ctx.storage.get(`delegation/edge/${pointer}`));
    if (current?.operationID === pointer && observationKey(current, localID) === key)
      return current;
  }
  return (await currentEdges(ctx)).find((candidate) => observationKey(candidate, localID) === key);
}

/**
 * Whether `edge`, an edge read from storage, is still the current edge for its key: the check every
 * watcher repeats. It is `currentEdges(ctx).some(...)` for such an edge, in three requests.
 */
export async function isCurrentEdge(ctx: Context, edge: Edge) {
  return (await currentEdgeFor(ctx, edge))?.operationID === edge.operationID;
}

/**
 * Runs `run` at the policy boundary admission, supersession and delivery share with recordEdge:
 * under the parent's archive lock, then the observation lock, and only while `edge` is still the
 * current edge. Resolves to undefined when it is not. `localID` is read before either lock.
 */
export async function withEdgePolicy<T>(
  ctx: Context,
  edge: Edge,
  localID: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T | undefined> {
  return locked(
    `archive/session/${edge.parentSessionID}`,
    () =>
      locked(
        observationKey(edge, localID),
        async () => ((await isCurrentEdge(ctx, edge)) ? run() : undefined),
        signal,
      ),
    signal,
  );
}

export async function logicalDepth(ctx: Context, sessionID: string) {
  let session = await ctx.session.get({ sessionID });
  let depth = 0;
  const visited = new Set<string>();
  while (session.parentID !== undefined) {
    if (visited.has(session.id)) throw new Error("Cyclic native parent chain");
    visited.add(session.id);
    depth++;
    session = await ctx.session.get({ sessionID: session.parentID });
  }
  return depth;
}
