import { delegationUsage } from "./code-mode.js";
import type { SessionInboxInfo } from "@opencode/client";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { automaticInput } from "../runtime/input-provenance.js";
import { observedSubtree } from "./ancestry.js";
import { ownService } from "./service.js";
import { hostID, isCurrentEdge, withEdgePolicy, type Edge, type SessionHop } from "./state.js";
import { recordOrEmpty } from "./values.js";
import {
  boundedAttention,
  boundedFields,
  MAX_NOTICES,
  MAX_TEXT,
  overflowIdentity,
  questionSuffix,
  type PendingAttention,
} from "./attention-wire.js";
import { beginQuestionObservation, recordQuestionTargets } from "./question-targets.js";
import { noticeExists } from "./attention-inbox.js";
import { attentionOverflow, syncOverflow } from "./attention-overflow.js";
import {
  attentionID,
  noticePrefix,
  outstandingPrefix,
  retireResolved,
  retryPendingAnswerCleanup,
} from "./attention-notices.js";

// The attention modules split along their responsibilities; this one keeps the names callers use.
export { pendingAttention, questionIdentity } from "./attention-wire.js";
export type { PendingAttention, QuestionIdentity } from "./attention-wire.js";
export { observedQuestionTarget } from "./question-targets.js";
export { noticeExists } from "./attention-inbox.js";
export { attentionOverflow } from "./attention-overflow.js";
export {
  enqueueAnswerCleanup,
  retireAnsweredQuestion,
  retireAttention,
  retryPendingAnswerCleanup,
} from "./attention-notices.js";

/**
 * Notices mirror a request already holding settlement through its child, so a leftover notice
 * must never independently hold the parent's completion or archive.
 */
export function isAttentionNotice(item: SessionInboxInfo) {
  if (item.type !== "synthetic") return false;
  const metadata = item.payload.metadata;
  return (
    metadata?.source === "subagent" &&
    typeof metadata.hostID === "string" &&
    (metadata.state === "permission-required" ||
      metadata.state === "question-required" ||
      metadata.state === "input-overflow")
  );
}

const UNKNOWN = { pendingInput: [], attentionComplete: false, attentionLimited: false };
const ATTENTION_DEADLINE_MS = 2_000;

/**
 * Receipt-authorized native descendants; no permission or form answers cross this boundary.
 * Attention rides on status and wait, so only the caller's own abort may fail them: any other
 * failure, including this view's own deadline, reports an incomplete view.
 */
export async function observeAttention(
  ctx: Context,
  client: OwnServiceClient,
  rootID: string,
  signal: AbortSignal,
): Promise<{
  pendingInput: PendingAttention[];
  attentionComplete: boolean;
  attentionLimited: boolean;
  attentionCompleteOwners?: SessionHop[];
  nativeSessionIDs?: string[];
}> {
  const view = AbortSignal.any([signal, AbortSignal.timeout(ATTENTION_DEADLINE_MS)]);
  let nativeSessionIDs: string[] | undefined;
  try {
    const generation = await beginQuestionObservation(ctx, rootID);
    const root = await client.session.get({ sessionID: rootID }, { signal: view });
    // Same bound as settlement: more than 256 unfinished sessions are unknown.
    const descendants = await observedSubtree(client, rootID, view, 256);
    const sessions = [root, ...descendants];
    nativeSessionIDs = sessions.map((session) => session.id);
    const native = await nativeAttention(client, sessions, await hostID(ctx), view);
    const { pendingInput, attentionCompleteOwners, attentionLimited } = native;
    const complete = native.complete && !attentionLimited;
    await recordQuestionTargets(ctx, rootID, generation, pendingInput, complete);
    return {
      pendingInput,
      attentionCompleteOwners,
      attentionComplete: complete,
      attentionLimited,
      nativeSessionIDs,
    };
  } catch (error) {
    if (signal.aborted) throw error;
    // Missing metadata means discovery failed, not that the tree contains only its root. Once
    // discovery succeeded, later form failures cannot invalidate the native IDs already read.
    return nativeSessionIDs === undefined ? { ...UNKNOWN } : { ...UNKNOWN, nativeSessionIDs };
  }
}

async function nativeAttention(
  client: OwnServiceClient,
  sessions: Awaited<ReturnType<OwnServiceClient["session"]["get"]>>[],
  localID: string,
  signal: AbortSignal,
) {
  const pending: PendingAttention[] = [];
  const owners: SessionHop[] = [];
  let complete = true;
  for (const session of sessions) {
    if (session.time.archived !== undefined) continue;
    try {
      const permissions = await client.permission.list({ sessionID: session.id }, { signal });
      for (const request of permissions)
        pending.push({
          kind: "permission",
          hostID: localID,
          sessionID: session.id,
          requestID: request.id,
          title: session.title ?? "Subagent",
          action: request.action,
          message: request.message,
          resources: request.resources,
          humanOnly: true,
        });
      const forms = await client.session.form.list({ sessionID: session.id }, { signal });
      for (const form of forms) {
        const detail = boundedFields(form.fields);
        pending.push({
          kind: "question",
          hostID: localID,
          sessionID: session.id,
          requestID: form.id,
          title: form.title,
          sessionTitle: session.title,
          humanOnly: form.metadata?.kind !== "question" || form.metadata?.humanOnly === true,
          ...(detail ? { fields: detail.fields } : {}),
          ...(detail?.truncated ? { detailsTruncated: true } : {}),
        });
      }
      owners.push({ hostID: localID, sessionID: session.id });
    } catch (error) {
      if (signal.aborted) throw error;
      complete = false;
    }
  }
  const bounded = boundedAttention(pending, owners);
  return { ...bounded, complete: complete && bounded.complete };
}

/** A durable ID deduplicates polling, reconnects and overlapping operations on the same child. */
export async function deliverAttention(
  ctx: Context,
  edge: Edge,
  snapshot: Record<string, unknown>,
  signal?: AbortSignal,
  current: () => boolean = () => true,
) {
  if (!current() || !(await isCurrentEdge(ctx, edge))) return;
  const localID = await hostID(ctx);
  await retryPendingAnswerCleanup(ctx, edge.parentSessionID, signal);
  if (!current()) return;
  // A terminal snapshot proves nothing is pending, even when the attention view is incomplete,
  // and its watcher ends: retire every notice and admit none that it could never retire.
  const terminal = snapshot.terminal === true;
  const bounded = boundedAttention(snapshot.pendingInput, snapshot.attentionCompleteOwners);
  const limited = snapshot.attentionLimited === true || bounded.attentionLimited;
  const complete = snapshot.attentionComplete === true && bounded.complete && !limited;
  const inputs = terminal ? [] : bounded.pendingInput;
  let blocked = bounded.omitted;
  await retireResolved(
    ctx,
    edge,
    inputs,
    terminal || complete,
    bounded.attentionCompleteOwners,
    signal,
    current,
  );
  for (const input of inputs) {
    signal?.throwIfAborted();
    if (!current()) return;
    await withEdgePolicy(
      ctx,
      edge,
      localID,
      async () => {
        if (!current()) return;
        if (
          input.kind === "question" &&
          (await ctx.storage.get(
            `delegation/answered-question/${edge.parentSessionID}/${questionSuffix({
              formID: input.requestID,
              requestHostID: input.hostID,
              requestSessionID: input.sessionID,
            })}`,
          )) === true
        )
          return;
        const client = await ownService(signal);
        const parent = await client.session.get({ sessionID: edge.parentSessionID }, { signal });
        if (parent.time.archived !== undefined) return;
        const id = attentionID(edge, input, localID);
        const key = `${noticePrefix(edge, localID)}${id}`;
        const previous = await ctx.storage.get(key);
        const prior = recordOrEmpty(previous);
        if (
          prior.status === "pending" &&
          (await noticeExists(client, edge.parentSessionID, id, signal))
        ) {
          await ctx.storage.set(key, { ...prior, status: "admitted" });
          return;
        }
        if (settledNoticeReceipt(previous)) return;
        const outstandingKey = `${outstandingPrefix(edge, localID)}${id}`;
        // Never evict admitted work, including legacy indexes already over the limit. Only
        // new entries need capacity; retries keep their existing slot under these locks.
        if (
          (await ctx.storage.get(outstandingKey)) === undefined &&
          (
            await ctx.storage.scan({
              prefix: outstandingPrefix(edge, localID),
              limit: MAX_NOTICES,
            })
          ).entries.length >= MAX_NOTICES
        ) {
          blocked ??= overflowIdentity(input);
          return;
        }
        const title = recordOrEmpty(snapshot.session).title;
        const text = attentionText(edge, input);
        // Record before admission; retry the same native ID after any uncertain response.
        const notice = {
          parentSessionID: edge.parentSessionID,
          operationID: edge.operationID,
          noticeID: id,
          resume: true,
          kind: input.kind,
          requestHostID: input.hostID,
          requestSessionID: input.sessionID,
          requestID: input.requestID,
        };
        // Outstanding index first: a pending or admitted receipt always has an entry, so
        // retirement never has to scan historical receipts to find what it owes the inbox.
        await ctx.storage.set(outstandingKey, {
          parentSessionID: edge.parentSessionID,
          sessionID: edge.sessionID,
          noticeID: id,
          kind: input.kind,
          requestHostID: input.hostID,
          requestSessionID: input.sessionID,
          requestID: input.requestID,
        });
        await ctx.storage.set(key, { ...notice, status: "pending" });
        // Storage may outlive a reply or source reset. Check at the native admission
        // commit, not only after this function returns to its observer.
        if (!current()) return;
        await client.session.synthetic(
          {
            id,
            sessionID: edge.parentSessionID,
            text,
            description: typeof title === "string" ? title.slice(0, MAX_TEXT) : input.title,
            metadata: {
              ...automaticInput("child-input"),
              source: "subagent",
              state: input.kind === "permission" ? "permission-required" : "question-required",
              childID: edge.sessionID,
              hostID: localID,
              parentSessionID: edge.parentSessionID,
              operationID: edge.operationID,
              requestHostID: input.hostID,
              requestSessionID: input.sessionID,
              requestID: input.requestID,
            },
            resume: true,
          },
          { signal },
        );
        await ctx.storage.set(key, { ...notice, status: "admitted" });
      },
      signal,
    );
  }
  await syncOverflow(ctx, edge, terminal, complete, limited, blocked, signal, current);
  snapshot.attentionOverflow = await attentionOverflow(
    ctx,
    edge.parentSessionID,
    localID,
    edge.sessionID,
  );
}

function settledNoticeReceipt(value: unknown) {
  return (
    typeof value === "object" && value !== null && "status" in value && value.status !== "pending"
  );
}

export function attentionText(edge: Edge, input: PendingAttention) {
  const child = input.sessionTitle ?? input.title;
  const identity = `Subagent ${JSON.stringify(child)} (sessionID: ${input.sessionID})`;
  if (input.kind === "permission")
    return `${identity} needs permission for ${input.action ?? "a tool"} (requestID: ${input.requestID}).\n${JSON.stringify({ message: input.message, resources: input.resources })}\nPermissions are human-only. Escalate to the user; open this child to approve or deny. Do not answer it with subagent_send.${input.detailsTruncated === true ? " Details above are truncated; open the child for the complete request." : ""}`;
  const truncated = input.detailsTruncated === true;
  const detail = JSON.stringify({
    title: input.title,
    fields: input.fields ?? [],
    ...(truncated ? { detailsTruncated: true } : {}),
  });
  const complete = {
    sessionID: edge.sessionID,
    formID: input.requestID,
    requestSessionID: input.sessionID,
  };
  // Unknown authority is human-only: only an explicit humanOnly:false form may be answered here.
  if (input.humanOnly !== false)
    return `${identity} needs human input (formID: ${input.requestID}).\n${detail}\nThis form is human-only. Escalate the question and options to the user; open the child to answer.${truncated ? ` Details above are truncated; ${delegationUsage("subagent_status", JSON.stringify(complete))} returns the complete form to relay.` : ""}`;
  // A partial or absent field list cannot yield a safe answer template.
  if (truncated || input.fields === undefined)
    return `${identity} needs an answer (formID: ${input.requestID}).\n${detail}\nDetails above are ${truncated ? "truncated" : "unavailable"}, so no answer template is offered. Call ${delegationUsage("subagent_status", JSON.stringify(complete))} for the complete native form, then answer through subagent_send with that form's field keys and option values (arrays for multiselect), addressed with the same sessionID. Retain requestSessionID from the complete form as the same final-owner precondition. If the decision needs the user, escalate the question and options instead.`;
  const reply = {
    sessionID: edge.sessionID,
    formID: input.requestID,
    requestSessionID: input.sessionID,
    answer: Object.fromEntries(
      (input.fields ?? []).map((field) => [
        field.key,
        field.type === "multiselect" ? ["<option value>"] : "<answer>",
      ]),
    ),
  };
  return `${identity} needs an answer (formID: ${input.requestID}).\n${detail}\nAnswer with subagent_send(${JSON.stringify(reply)}), using field keys and option values (arrays for multiselect). If the decision needs the user, escalate the question and options instead.`;
}
