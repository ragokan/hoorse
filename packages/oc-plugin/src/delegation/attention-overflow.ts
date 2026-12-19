import { StoredOverflow } from "#aot/src/delegation/delegation.schema.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import { ArkErrors } from "arktype/runtime";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { automaticInput } from "../runtime/input-provenance.js";
import { delegationUsage } from "./code-mode.js";
import { ownService } from "./service.js";
import { digest, hostID, withEdgePolicy, type Edge } from "./state.js";
import { json } from "./values.js";
import { deleteInboxRow, inboxIDs, noticeExists } from "./attention-inbox.js";
import { MAX_NOTICES, type OverflowIdentity } from "./attention-wire.js";

export const OVERFLOW_PREFIX = "delegation/input-overflow/";

export interface AttentionOverflow {
  parentSessionID: string;
  destinationHostID: string;
  sessionID: string;
  episode: number;
  noticeID: string;
  status: "pending" | "admitted" | "resolved" | "cancelled";
  resume: boolean;
  blocked?: OverflowIdentity;
}

function overflowKey(parent: string, destination: string, root: string) {
  return `${OVERFLOW_PREFIX}${parent}/${destination}/${root}`;
}

export function overflowID(parent: string, destination: string, root: string, episode: number) {
  return `msg_${digest(JSON.stringify(["input-overflow", parent, destination, root, episode])).slice(0, 26)}`;
}

export function overflowRecord(
  value: unknown,
  parent: string,
  destination: string,
  root: string,
): AttentionOverflow | undefined {
  const item = StoredOverflow(value);
  if (item instanceof ArkErrors) return undefined;
  if (
    item.parentSessionID !== parent ||
    item.destinationHostID !== destination ||
    item.sessionID !== root ||
    !Number.isSafeInteger(item.episode) ||
    item.episode < 1 ||
    item.noticeID !== overflowID(parent, destination, root, item.episode)
  )
    return undefined;
  return item;
}

export function activeOverflow(
  record: AttentionOverflow | undefined,
): record is AttentionOverflow & { status: "pending" | "admitted" } {
  return record?.status === "pending" || record?.status === "admitted";
}

/** One validated active episode per delegated root; settled records preserve the watermark. */
export async function attentionOverflow(
  ctx: Context,
  parentSessionID: string,
  destinationHostID: string,
  rootID: string,
) {
  const record = overflowRecord(
    await ctx.storage.get(overflowKey(parentSessionID, destinationHostID, rootID)),
    parentSessionID,
    destinationHostID,
    rootID,
  );
  return activeOverflow(record) ? record : undefined;
}

function overflowText(edge: Edge, blocked: OverflowIdentity | undefined) {
  const lookup =
    blocked?.kind === "question"
      ? ` For this exact form, request the complete native form with ${delegationUsage(
          "subagent_status",
          JSON.stringify({
            sessionID: edge.sessionID,
            formID: blocked.requestID,
            requestSessionID: blocked.sessionID,
          }),
        )}.`
      : " Inspect the native child and its descendants for the complete pending forms and permissions.";
  return `Subagent input notices are incomplete: the outstanding admission cap is ${MAX_NOTICES}, or the pending-input view was limited. No form has been invented, answered or dismissed. Native forms and permissions remain pending; permissions and human-only forms still require the human. The delegated root's capped pendingInput is not a complete inventory.${blocked ? ` One withheld identity: ${JSON.stringify(blocked)}.` : ""}${lookup}`;
}

/** Row first, then the one episode record: a failed retirement remains durably retryable. */
export async function settleOverflow(
  ctx: Context,
  client: OwnServiceClient,
  key: string,
  record: AttentionOverflow,
  inbox: Set<string>,
  status: "resolved" | "cancelled",
  signal?: AbortSignal,
) {
  if (inbox.has(record.noticeID)) {
    await deleteInboxRow(client, record.parentSessionID, record.noticeID, signal);
    inbox.delete(record.noticeID);
  }
  await ctx.storage.set(key, json({ ...record, status }));
}

/** Capacity loss is explicit, not a second per-form queue. An incomplete view cannot clear it. */
function overflowRecovered(
  terminal: boolean,
  complete: boolean,
  limited: boolean,
  blocked: OverflowIdentity | undefined,
) {
  return terminal || (complete && !limited && blocked === undefined);
}

export async function syncOverflow(
  ctx: Context,
  edge: Edge,
  terminal: boolean,
  complete: boolean,
  limited: boolean,
  blocked: OverflowIdentity | undefined,
  signal: AbortSignal | undefined,
  current: () => boolean,
) {
  const localID = await hostID(ctx);
  // A stale observation is skipped before any edge-currency read.
  if (!current()) return;
  await withEdgePolicy(
    ctx,
    edge,
    localID,
    async () => {
      if (!current()) return;
      const key = overflowKey(edge.parentSessionID, localID, edge.sessionID);
      let record = overflowRecord(
        await ctx.storage.get(key),
        edge.parentSessionID,
        localID,
        edge.sessionID,
      );
      if (!activeOverflow(record) && (terminal || (!limited && blocked === undefined))) return;
      const client = await ownService(signal);
      const parent = await client.session.get({ sessionID: edge.parentSessionID }, { signal });
      if (!current()) return;
      const archived = parent.time.archived !== undefined;
      if (archived || overflowRecovered(terminal, complete, limited, blocked)) {
        if (activeOverflow(record)) {
          const inbox = await inboxIDs(client, edge.parentSessionID, signal);
          if (!current()) return;
          await settleOverflow(
            ctx,
            client,
            key,
            record,
            inbox,
            archived ? "cancelled" : "resolved",
            signal,
          );
        }
        return;
      }
      if (!activeOverflow(record)) {
        if (!limited && blocked === undefined) return;
        const episode = (record?.episode ?? 0) + 1;
        record = {
          parentSessionID: edge.parentSessionID,
          destinationHostID: localID,
          sessionID: edge.sessionID,
          episode,
          noticeID: overflowID(edge.parentSessionID, localID, edge.sessionID, episode),
          status: "pending",
          resume: true,
          ...(blocked ? { blocked } : {}),
        };
        await ctx.storage.set(key, json(record));
      }
      await admitOverflow(ctx, client, edge, key, record, blocked, signal, current);
    },
    signal,
  );
}

/** Called under both admission locks; retries reuse the native notice ID. */
async function admitOverflow(
  ctx: Context,
  client: OwnServiceClient,
  edge: Edge,
  key: string,
  record: AttentionOverflow,
  blocked: OverflowIdentity | undefined,
  signal: AbortSignal | undefined,
  current: () => boolean,
) {
  if (
    record.status === "pending" &&
    (await noticeExists(client, edge.parentSessionID, record.noticeID, signal))
  ) {
    record = { ...record, status: "admitted" };
    await ctx.storage.set(key, json(record));
  }
  if (record.status === "admitted") return;
  record = {
    ...record,
    resume: true,
    ...(record.blocked === undefined && blocked ? { blocked } : {}),
  };
  await ctx.storage.set(key, json(record));
  if (!current()) return;
  await client.session.synthetic(
    {
      id: record.noticeID,
      sessionID: edge.parentSessionID,
      text: overflowText(edge, record.blocked),
      description: "Subagent input notices incomplete",
      metadata: {
        ...automaticInput("attention"),
        source: "subagent",
        state: "input-overflow",
        childID: edge.sessionID,
        hostID: record.destinationHostID,
        parentSessionID: edge.parentSessionID,
        operationID: edge.operationID,
      },
      resume: true,
    },
    { signal },
  );
  await ctx.storage.set(key, json({ ...record, status: "admitted" }));
}
