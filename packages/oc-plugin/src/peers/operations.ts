import { randomBytes } from "node:crypto";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { locked } from "../runtime/locks.js";
import {
  type Direction,
  type Pair,
  PAIR_PREFIX,
  PEER_PREFIX,
  savePair,
  type Storage,
} from "./state.js";

export const RECENT_OPERATIONS = 64;
const MAX_ARCHIVE_REFUSALS = 64;
const SEAL_KEY = PEER_PREFIX + "receipt-key";
export const PEER_SOURCE = "opencode-improved.peer";

export interface Receipt {
  id: string;
  from: string;
  to: string;
}

export function operationPrefix(pairKey: string) {
  return PEER_PREFIX + "operation/" + pairKey.slice(PAIR_PREFIX.length) + "/";
}

async function receiptKey(ctx: Storage) {
  const saved = await ctx.storage.get(SEAL_KEY);
  if (typeof saved === "string") return saved;
  return locked(SEAL_KEY, async () => {
    const existing = await ctx.storage.get(SEAL_KEY);
    if (typeof existing === "string") return existing;
    if (existing !== undefined) throw new Error("Invalid peer receipt key");
    const key = randomBytes(32).toString("hex");
    await ctx.storage.set(SEAL_KEY, key);
    return key;
  });
}

export async function signReceipt(ctx: Storage, receipt: Receipt) {
  return receiptTag(await receiptKey(ctx), receipt);
}

export async function verifyReceipt(ctx: Storage, receipt: Receipt, tag: unknown) {
  if (typeof tag !== "string") return false;
  const key = await ctx.storage.get(SEAL_KEY);
  return typeof key === "string" && receiptTag(key, receipt) === tag;
}

function receiptTag(key: string, receipt: Receipt) {
  return new Bun.CryptoHasher("sha256", key)
    .update(JSON.stringify([PEER_SOURCE, receipt.from, receipt.to, receipt.id]))
    .digest("hex");
}

export async function readOperation(ctx: Storage, key: string, id: string, direction: Direction) {
  const prefix = operationPrefix(key);
  if ((await ctx.storage.get(prefix + "archive/" + id)) === direction) return "archived";
  if ((await ctx.storage.get(prefix + "recent/" + id)) === direction) return "recent";
  return undefined;
}

export async function requireArchiveSpace(ctx: Storage, key: string) {
  const { entries } = await ctx.storage.scan({
    prefix: operationPrefix(key) + "archive/",
    limit: MAX_ARCHIVE_REFUSALS,
  });
  // Do not evict deny evidence to make room. This exceptional limit cannot affect normal sends.
  if (entries.length >= MAX_ARCHIVE_REFUSALS)
    throw new ToolError({
      message: "This peer pair has too many archive refusals to safely admit another message.",
    });
}

export function saveArchiveRefusal(
  ctx: Storage,
  key: string,
  receipt: Receipt,
  direction: Direction,
) {
  return ctx.storage.set(operationPrefix(key) + "archive/" + receipt.id, direction);
}

/** Under the pair lock; FIFO slots bound plugin history, point keys index lookups. */
export async function reserveOperation(
  ctx: Storage,
  key: string,
  pair: Pair,
  receipt: Receipt,
  direction: Direction,
) {
  const prefix = operationPrefix(key);
  const slot = prefix + "slot/" + pair.slot;
  pair.slot = (pair.slot + 1) % RECENT_OPERATIONS;
  pair.rotated ||= pair.slot === 0;
  pair.count++;
  // Keep the pair as the cleanup anchor even if a later write fails before admission.
  await savePair(ctx, key, pair);
  const previous = await ctx.storage.get(slot);
  if (typeof previous === "string") await ctx.storage.remove(prefix + "recent/" + previous);
  // Set the slot before the index so a partial write does not strand an unindexed row.
  await ctx.storage.set(slot, receipt.id);
  await ctx.storage.set(prefix + "recent/" + receipt.id, direction);
}
