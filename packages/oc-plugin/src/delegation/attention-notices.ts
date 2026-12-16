import type { Context } from "@opencode/plugin/promise/plugin";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { locked } from "../runtime/locks.js";
import { ownService } from "./service.js";
import { digest, hostID, withEdgePolicy, type Edge, type SessionHop } from "./state.js";
import { json, recordOrEmpty } from "./values.js";
import { scanEntries } from "./storage-scan.js";
import { deleteInboxRow, inboxIDs } from "./attention-inbox.js";
import {
  activeOverflow,
  OVERFLOW_PREFIX,
  overflowRecord,
  settleOverflow,
} from "./attention-overflow.js";
import {
  MAX_NOTICES,
  ownerKey,
  questionIdentity,
  questionSuffix,
  validID,
  type PendingAttention,
  type QuestionIdentity,
} from "./attention-wire.js";

export const NOTICE_PREFIX = "delegation/input-notice/";
export const OUTSTANDING_PREFIX = "delegation/input-outstanding/";

/** Receipts stay forever for dedup; this index holds only notices the parent's inbox may still owe. */
interface Outstanding {
  key: string;
  parentSessionID: string;
  noticeID: string;
  requestID: string | undefined;
  kind: "permission" | "question" | undefined;
  requestHostID: string | undefined;
  requestSessionID: string | undefined;
}

function receiptKey(outstandingKey: string) {
  return `${NOTICE_PREFIX}${outstandingKey.slice(OUTSTANDING_PREFIX.length)}`;
}

/** Pages only the outstanding index, never the historical receipts. */
async function outstanding(
  ctx: Context,
  prefix: string,
  localID: string,
  accept: (entry: Outstanding) => boolean,
): Promise<Outstanding[]> {
  const result: Outstanding[] = [];
  for await (const { key, value } of scanEntries(ctx, prefix)) {
    const [parentSessionID, destination, root, noticeID, ...rest] = key
      .slice(OUTSTANDING_PREFIX.length)
      .split("/");
    if (!parentSessionID || destination !== localID || !root || !noticeID || rest.length) continue;
    const item = recordOrEmpty(value);
    const entry: Outstanding = {
      key,
      parentSessionID,
      noticeID,
      requestID: validID(item.requestID) ? item.requestID : undefined,
      kind: item.kind === "permission" || item.kind === "question" ? item.kind : undefined,
      requestHostID: validID(item.requestHostID) ? item.requestHostID : undefined,
      requestSessionID: validID(item.requestSessionID) ? item.requestSessionID : undefined,
    };
    if (entry.requestHostID !== undefined && entry.requestHostID !== localID) continue;
    if (accept(entry)) result.push(entry);
  }
  return result;
}

/**
 * Row first, then the receipt, then the index: a failed or aborted step leaves the entry
 * outstanding, so the next retirement retries it. `inbox` holds the IDs still in the native inbox.
 */
async function settleOutstanding(
  ctx: Context,
  client: OwnServiceClient,
  entry: Outstanding,
  inbox: Set<string>,
  status: "resolved" | "cancelled",
  signal?: AbortSignal,
) {
  if (inbox.has(entry.noticeID)) {
    await deleteInboxRow(client, entry.parentSessionID, entry.noticeID, signal);
    inbox.delete(entry.noticeID);
  }
  const key = receiptKey(entry.key);
  const receipt = recordOrEmpty(await ctx.storage.get(key));
  if (receipt.status === "pending" || receipt.status === "admitted")
    await ctx.storage.set(key, { ...receipt, status });
  await ctx.storage.remove(entry.key);
}

/**
 * Caller holds each parent archive lock. Cancel outstanding inputs before native archival: the
 * inbox row goes first and the index entry only after the cancelled receipt is committed, so a
 * failed pass is retried by the next archive. Returns every notice it retired.
 */
export async function retireAttention(ctx: Context, parents: Set<string>, signal?: AbortSignal) {
  const localID = await hostID(ctx);
  const entries = await outstanding(ctx, OUTSTANDING_PREFIX, localID, (entry) =>
    parents.has(entry.parentSessionID),
  );
  const notices: string[] = [];
  const client = await ownService(signal);
  const inboxes = new Map<string, Set<string>>();
  for (const entry of entries) {
    let inbox = inboxes.get(entry.parentSessionID);
    if (inbox === undefined) {
      inbox = await inboxIDs(client, entry.parentSessionID, signal);
      inboxes.set(entry.parentSessionID, inbox);
    }
    await settleOutstanding(ctx, client, entry, inbox, "cancelled", signal);
    notices.push(entry.noticeID);
  }
  // An overflow episode has no ordinary index entry, including when it is the only notice.
  // Each root keeps one watermark record, not a historical active-entry collection.
  for (const parent of parents)
    for await (const { key, value } of scanEntries(
      ctx,
      `${OVERFLOW_PREFIX}${parent}/${localID}/`,
    )) {
      const [owner, destination, root, ...rest] = key.slice(OVERFLOW_PREFIX.length).split("/");
      if (owner !== parent || destination !== localID || !root || rest.length) continue;
      const record = overflowRecord(value, parent, destination, root);
      if (!activeOverflow(record)) continue;
      let inbox = inboxes.get(parent);
      if (inbox === undefined) {
        inbox = await inboxIDs(client, parent, signal);
        inboxes.set(parent, inbox);
      }
      await settleOverflow(ctx, client, key, record, inbox, "cancelled", signal);
      notices.push(record.noticeID);
    }
  return notices;
}

/**
 * Durable intent to clean up after a reply, with no caller cancellation and no lock wait, so an
 * answered form is never lost to an aborted caller. The marker also blocks re-admission. The
 * queue entry is removed only by a successful cleanup. The marker is kept for good: it is the only
 * record that the reply was admitted, a snapshot read before the reply can reach the source after
 * it, and nothing bounds that delay, so no age or state of the child proves the form cannot come
 * back. It is one small record per answered question and is only ever read by its key, never
 * scanned, so it costs storage and no pass time.
 */
export async function enqueueAnswerCleanup(
  ctx: Context,
  parentSessionID: string,
  identity: QuestionIdentity,
) {
  const parsed = questionIdentity(identity);
  if (parsed === undefined) return;
  const suffix = `${parentSessionID}/${questionSuffix(parsed)}`;
  await ctx.storage.set(`delegation/answer-cleanup/${suffix}`, json(parsed));
  await ctx.storage.set(`delegation/answered-question/${suffix}`, true);
}

/** A successful reply is specific proof even when another descendant is unreadable. */
export async function retireAnsweredQuestion(
  ctx: Context,
  parentSessionID: string,
  identity: QuestionIdentity,
  signal?: AbortSignal,
) {
  const parsed = questionIdentity(identity);
  if (parsed === undefined) return;
  await enqueueAnswerCleanup(ctx, parentSessionID, parsed);
  await cleanupAnswered(ctx, parentSessionID, parsed, signal);
}

async function cleanupAnswered(
  ctx: Context,
  parentSessionID: string,
  identity: QuestionIdentity,
  signal?: AbortSignal,
) {
  await locked(
    `archive/session/${parentSessionID}`,
    async () => {
      // A queue entry that outlived a failed second write in enqueueAnswerCleanup still proves
      // the reply: restore the marker before any step that could drop the queue.
      const suffix = `${parentSessionID}/${questionSuffix(identity)}`;
      await ctx.storage.set(`delegation/answered-question/${suffix}`, true);
      const client = await ownService(signal);
      const inbox = await client.session.inbox.list({ sessionID: parentSessionID }, { signal });
      const rows = new Set(
        inbox
          .filter((item) => {
            if (item.type !== "synthetic") return false;
            const metadata = item.payload.metadata;
            return (
              metadata?.source === "subagent" &&
              metadata.state === "question-required" &&
              metadata.requestHostID === identity.requestHostID &&
              metadata.requestSessionID === identity.requestSessionID &&
              metadata.requestID === identity.formID
            );
          })
          .map((item) => item.id),
      );
      for (const id of rows) {
        await deleteInboxRow(client, parentSessionID, id, signal);
      }
      const entries = await outstanding(
        ctx,
        `${OUTSTANDING_PREFIX}${parentSessionID}/${identity.requestHostID}/`,
        identity.requestHostID,
        (entry) =>
          entry.kind === "question" &&
          entry.requestHostID === identity.requestHostID &&
          entry.requestSessionID === identity.requestSessionID &&
          entry.requestID === identity.formID,
      );
      for (const entry of entries) {
        // Only the native rows matched above may be deleted; an ID alone is never proof.
        await settleOutstanding(ctx, client, entry, new Set(), "resolved", signal);
      }
      await ctx.storage.remove(`delegation/answer-cleanup/${suffix}`);
    },
    signal,
  );
}

export async function retryPendingAnswerCleanup(
  ctx: Context,
  parentSessionID: string,
  signal?: AbortSignal,
) {
  const prefix = `delegation/answer-cleanup/${parentSessionID}/`;
  const localID = await hostID(ctx);
  const localPrefix = `${prefix}${encodeURIComponent(localID)}/`;
  let attempted = 0;
  for await (const { key, value } of scanEntries(ctx, localPrefix, {
    signal,
    limit: MAX_NOTICES,
  })) {
    const pending = questionIdentity(value);
    // A stored queue row proves a reply only under its exact owner key.
    if (pending === undefined || key !== `${prefix}${questionSuffix(pending)}`) continue;
    await cleanupAnswered(ctx, parentSessionID, pending, signal);
    if (++attempted >= MAX_NOTICES) return;
  }
}

export function attentionID(edge: Edge, input: PendingAttention, localID: string) {
  return `msg_${digest(
    JSON.stringify([
      "attention",
      edge.parentSessionID,
      localID,
      input.hostID,
      input.sessionID,
      input.kind,
      input.requestID,
    ]),
  ).slice(0, 26)}`;
}

/** Continuations share a notice identity; unrelated delegated roots retire independently. */
export function noticePrefix(edge: Edge, localID: string) {
  return `${NOTICE_PREFIX}${edge.parentSessionID}/${localID}/${edge.sessionID}/`;
}

export function outstandingPrefix(edge: Edge, localID: string) {
  return `${OUTSTANDING_PREFIX}${edge.parentSessionID}/${localID}/${edge.sessionID}/`;
}

export async function retireResolved(
  ctx: Context,
  edge: Edge,
  inputs: PendingAttention[],
  complete: boolean,
  completeOwners: SessionHop[],
  signal?: AbortSignal,
  current: () => boolean = () => true,
) {
  if (!complete && completeOwners.length === 0) return;
  const localID = await hostID(ctx);
  const remaining = new Set(inputs.map((input) => attentionID(edge, input, localID)));
  const owners = new Set(completeOwners.map(ownerKey));
  const resolved = () =>
    outstanding(
      ctx,
      outstandingPrefix(edge, localID),
      localID,
      (entry) =>
        !remaining.has(entry.noticeID) &&
        (complete ||
          (entry.kind !== undefined &&
            entry.requestID !== undefined &&
            entry.requestHostID !== undefined &&
            entry.requestSessionID !== undefined &&
            owners.has(
              ownerKey({ hostID: entry.requestHostID, sessionID: entry.requestSessionID }),
            ))),
    );
  // Complete and per-owner-proven snapshots pass here; most have nothing to retire.
  if ((await resolved()).length === 0) return;
  await withEdgePolicy(
    ctx,
    edge,
    localID,
    async () => {
      const client = await ownService(signal);
      const inbox = await inboxIDs(client, edge.parentSessionID, signal);
      for (const entry of await resolved()) {
        if (!current()) return;
        await settleOutstanding(ctx, client, entry, inbox, "resolved", signal);
      }
    },
    signal,
  );
}
