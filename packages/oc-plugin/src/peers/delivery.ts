import type { SessionInfo, SessionSyntheticInput } from "@opencode/client";
import { deleteInboxRow } from "../delegation/attention-inbox.js";
import { isNativeError, missingSession } from "../delegation/native-errors.js";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { history } from "./history.js";
import { PEER_SOURCE, readOperation, type Receipt, verifyReceipt } from "./operations.js";
import type { Direction, Storage } from "./state.js";

type PeerReceiptState =
  | "delivered"
  | "pending"
  | "not-observed"
  | "unknown"
  | "archived"
  | "not-retained";
type SendStatus = "admitted" | "pending" | "uncertain" | "archived" | "not-admitted";

function matches(metadata: Record<string, unknown> | undefined, { id, from, to }: Receipt) {
  return (
    metadata?.source === PEER_SOURCE &&
    metadata.operationID === id &&
    metadata.fromSessionID === from &&
    metadata.toSessionID === to
  );
}

async function promoted(
  ctx: Storage,
  client: OwnServiceClient,
  receipt: Receipt,
  signal: AbortSignal,
) {
  const message = await client.session.message
    .get({ sessionID: receipt.to, messageID: receipt.id }, { signal })
    .catch((error: unknown) => {
      if (!isNativeError(error, "MessageNotFoundError")) throw error;
    });
  return (
    message?.type === "synthetic" &&
    message.id === receipt.id &&
    matches(message.metadata, receipt) &&
    (await verifyReceipt(ctx, receipt, message.metadata?.receiptTag))
  );
}

async function pendingItem(client: OwnServiceClient, receipt: Receipt, signal: AbortSignal) {
  const found = (await client.session.inbox.list({ sessionID: receipt.to }, { signal })).find(
    (item) =>
      item.id === receipt.id &&
      item.type === "synthetic" &&
      matches(item.payload.metadata, receipt),
  );
  return found?.type === "synthetic" ? found : undefined;
}

async function pending(
  ctx: Storage,
  client: OwnServiceClient,
  receipt: Receipt,
  signal: AbortSignal,
) {
  const found = await pendingItem(client, receipt, signal);
  return (
    found !== undefined && (await verifyReceipt(ctx, receipt, found.payload.metadata?.receiptTag))
  );
}

export async function receiptStatus(
  ctx: Storage,
  client: OwnServiceClient,
  receipt: Receipt,
  saved: Awaited<ReturnType<typeof readOperation>>,
  signal: AbortSignal,
): Promise<PeerReceiptState> {
  if (saved === "archived") return "archived";
  try {
    if (await pending(ctx, client, receipt, signal)) return "pending";
    // Read history after the inbox so promotion between the two reads cannot look like loss.
    if (await promoted(ctx, client, receipt, signal)) return "delivered";
    return saved === "recent" ? "not-observed" : "not-retained";
  } catch {
    return "unknown";
  }
}

export async function received(
  ctx: Storage,
  client: OwnServiceClient,
  receiver: SessionInfo,
  sender: string,
  key: string,
  direction: Direction,
  signal: AbortSignal,
) {
  if (receiver.revert || receiver.time.archived !== undefined) return false;
  for await (const message of history(client, receiver.id, "synthetic", signal)) {
    if (message.type !== "synthetic") continue;
    const receipt = { id: message.id, from: sender, to: receiver.id };
    if (
      !matches(message.metadata, receipt) ||
      !(await verifyReceipt(ctx, receipt, message.metadata?.receiptTag)) ||
      (await readOperation(ctx, key, message.id, direction)) === "archived"
    )
      continue;
    // Even a reservation whose post-write lookup failed can prove delivery. Re-read the
    // receiving session before relying on history, including for records outside the index.
    const live = await client.session
      .get({ sessionID: receiver.id }, { signal })
      .catch(missingSession);
    if (!live || live.time.archived !== undefined || live.revert) return false;
    if (await promoted(ctx, client, receipt, signal)) return true;
  }
  return false;
}

interface Admission {
  ctx: Storage;
  client: OwnServiceClient;
  receipt: Receipt;
  input: SessionSyntheticInput;
  saveRefusal: () => Promise<void>;
  signal: AbortSignal;
}

const unavailable = Symbol("unavailable");

function readAfterWrite(
  client: OwnServiceClient,
  to: string,
): Promise<SessionInfo | undefined | typeof unavailable> {
  // Reconcile even if the write timed out. Never reuse its aborted signal for cancellation.
  return client.session
    .get({ sessionID: to }, { signal: AbortSignal.timeout(2_000) })
    .catch(missingSession)
    .catch((): typeof unavailable => unavailable);
}

async function refuseArchived({ ctx, client, receipt, saveRefusal }: Admission) {
  // Persist the refusal first. A native runner already in flight may have consumed the item.
  await saveRefusal();
  const signal = AbortSignal.timeout(2_000);
  try {
    if (await pending(ctx, client, receipt, signal))
      await deleteInboxRow(client, receipt.to, receipt.id, signal);
    return {
      status: "archived",
      reason: "Target was archived; no wake requested after detecting archive.",
    } as const;
  } catch {
    return {
      status: "archived",
      reason: "Target was archived; cancellation of its pending input could not be confirmed.",
    } as const;
  }
}

/** Pair and plugin archive locks are held. Native archive does not share those locks. */
export async function admitPeer(
  admission: Admission,
): Promise<{ status: SendStatus; reason?: string }> {
  const { ctx, client, receipt, input, signal } = admission;
  const wrote = await client.session.synthetic({ ...input, resume: false }, { signal }).then(
    () => true,
    () => false,
  );
  const fresh = await readAfterWrite(client, receipt.to);
  if (fresh === unavailable) return { status: "uncertain" };
  if (!fresh) return { status: "not-admitted", reason: "Target no longer exists." };
  if (fresh.time.archived !== undefined) return refuseArchived(admission);
  if (!wrote) return { status: "uncertain" };
  if (fresh.revert)
    return { status: "pending", reason: "Target has a staged rewind; no wake requested." };

  // OpenCode 2.4.5 exposes no wake-only API. Reuse the exact native ID after verifying it
  // is still pending, so a promotion between the read and the wake is not another admission.
  const beforeWake = await receiptStatus(ctx, client, receipt, "recent", signal);
  if (beforeWake === "delivered") return { status: "admitted" };
  if (beforeWake !== "pending") return { status: "uncertain" };
  const live = await readAfterWrite(client, receipt.to);
  if (live === unavailable) return { status: "uncertain" };
  if (!live) return { status: "not-admitted", reason: "Target no longer exists." };
  if (live.time.archived !== undefined) return refuseArchived(admission);
  if (live.revert)
    return { status: "pending", reason: "Target has a staged rewind; no wake requested." };

  return wakeIfPending(admission);
}

async function wakeIfPending(
  admission: Admission,
): Promise<{ status: SendStatus; reason?: string }> {
  const { ctx, client, receipt, input, signal } = admission;
  // Avoid re-admission if the item disappeared during the archive/revert read. Native still
  // has no atomic check-and-wake: a cancellation after this read can be undone by the write.
  const item = await pendingItem(client, receipt, signal).catch(() => undefined);
  if (!item || item.payload.metadata?.receiptTag !== input.metadata?.receiptTag) {
    const delivered = await promoted(ctx, client, receipt, signal).catch(() => false);
    return { status: delivered ? "admitted" : "uncertain" };
  }
  const woke = await client.session.synthetic({ ...input, resume: true }, { signal }).then(
    () => true,
    () => false,
  );
  const after = await readAfterWrite(client, receipt.to);
  if (after === unavailable) return { status: "uncertain" };
  if (!after) return { status: "not-admitted", reason: "Target no longer exists." };
  if (after.time.archived !== undefined) return refuseArchived(admission);
  if (after.revert)
    return { status: "pending", reason: "Target has a staged rewind; wake deferred." };
  return { status: woke ? "admitted" : "uncertain" };
}
