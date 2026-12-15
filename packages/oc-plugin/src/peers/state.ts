import type { Context } from "@opencode/plugin/promise/plugin";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { ArkErrors } from "arktype/runtime";
import { SendRow, StoredPair, UserMark as UserMarkShape } from "#aot/src/peers/peers.schema.js";
import { json } from "../delegation/values.js";
import type { UserMark } from "./history.js";

export const PEER_PREFIX = "peers/v2/";
export const PAIR_PREFIX = PEER_PREFIX + "pair/";
export const RATE_PREFIX = PEER_PREFIX + "rate/";
export const MAX_BETWEEN_USER_MESSAGES = 6;
const MAX_PER_MINUTE = 8;
export type Direction = 0 | 1;
export interface Pair {
  count: number;
  users: [UserMark | null, UserMark | null];
  slot: number;
  rotated: boolean;
}

export type Storage = Pick<Context, "storage">;

export function pairKey(sender: string, target: string) {
  return PAIR_PREFIX + (sender < target ? sender + "/" + target : target + "/" + sender);
}

function userMark(value: unknown): UserMark | null {
  const mark = UserMarkShape(value);
  return mark instanceof ArkErrors ? null : mark;
}

export async function readPair(ctx: Storage, key: string): Promise<Pair> {
  const value = await ctx.storage.get(key);
  if (value === undefined) return { count: 0, users: [null, null], slot: 0, rotated: false };
  const pair = StoredPair(value);
  if (pair instanceof ArkErrors) throw new Error("Invalid peer delivery state");
  const { count, users, slot, rotated } = pair;
  return { count, users: [userMark(users[0]), userMark(users[1])], slot, rotated };
}

export function savePair(ctx: Storage, key: string, pair: Pair) {
  return ctx.storage.set(key, json(pair));
}

export function advanceUser(pair: Pair, side: Direction, mark: UserMark | null) {
  const previous = pair.users[side];
  if (
    mark &&
    (!previous || mark.at > previous.at || (mark.at === previous.at && mark.id > previous.id))
  ) {
    pair.users[side] = mark;
    pair.count = 0;
  }
}

export function recentSends(saved: unknown, now: number) {
  if (!Array.isArray(saved)) return [];
  return saved.flatMap((row) =>
    SendRow.allows(row) && row.at > now - 60_000 ? [{ id: row.id, at: row.at }] : [],
  );
}

/** Under the sender lock. Replaying a single operation never consumes a second slot. */
export async function reserveRate(ctx: Storage, key: string, id: string) {
  const now = Date.now();
  const recent = recentSends(await ctx.storage.get(key), now);
  if (recent.some((row) => row.id === id)) return;
  if (recent.length >= MAX_PER_MINUTE)
    throw new ToolError({
      message: "Peer send rate limit reached (8 per minute). Try again in a minute.",
    });
  await ctx.storage.set(key, [...recent, { id, at: now }]);
}
