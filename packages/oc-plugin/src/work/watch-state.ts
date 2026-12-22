// What the poller keeps per watched (session, ref) in plugin storage under work/watch-state/v1/: the
// last snapshot, the changes waiting for the send window, when the last message went out and the
// send reservation that makes one window send once even with two pollers on one storage. The index
// (watch-index.ts) says what is watched; this says what was seen and sent. Contract: INTERFACES.md
// section 12.3-12.5.
import type { Context } from "@opencode/plugin/promise/plugin";
import { json } from "../delegation/values";
import { locked } from "../runtime/locks";
import { isRecord } from "../shared/record";
import type { ChecksState, LinkKind, ReviewState } from "./shared";
import type {
  ReviewVerdict,
  WatchChanges,
  WatchNote,
  WatchSnapshot,
  WatchTerminal,
} from "./watch-diff";

export const WATCH_STATE_PREFIX = "work/watch-state/v1/";

/** The most rows one read returns: the index holds at most WATCH.total, so more are strays. */
export const MAX_STATE_ROWS = 400;
const PAGE = 100;
const MAX_FAILED = 3;
const MAX_TEXT = 200;
const MAX_URL = 300;
const MAX_NOTES = 20;
const MAX_COUNT = 1_000_000;

/** A send in progress: the message id is fixed up front so a retry or a recovery names the same message. */
export interface WatchClaim {
  /** The poller instance that holds it. */
  owner: string;
  /** The synthetic message's id. */
  id: string;
  /** Epoch ms the claim was written. */
  at: number;
  /** `lastSentAt` before the claim, restored when the send did not happen. */
  previousSentAt: number;
}

export interface WatchState {
  v: 1;
  sessionID: string;
  ref: string;
  kind: LinkKind;
  /** GitHub's URL for the item, from the latest reading. */
  url: string | null;
  /** The last reading; null until the first one (the baseline). */
  snapshot: WatchSnapshot | null;
  /** Changes found since the last send. */
  pending: WatchChanges;
  /** Merged or closed was seen, or the item stayed unreadable: the watch ends once its pending changes are delivered. */
  terminal: WatchTerminal | "gone" | null;
  /** Consecutive polls the repository answered with null for this item. Any good reading resets it. */
  misses: number;
  /** Epoch ms of the last send, or the reservation of one in progress; 0 when nothing was sent. */
  lastSentAt: number;
  claim: WatchClaim | null;
  /** Epoch ms of the last write. */
  updated: number;
}

export type WatchStorage = Pick<Context, "storage">;

function text(value: unknown, max = MAX_TEXT): string | null {
  return typeof value === "string" && value !== "" ? value.slice(0, max) : null;
}

const TERMINALS = ["merged", "closed", "gone"] as const;

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(Math.floor(value), MAX_COUNT)
    : 0;
}

function time(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function names(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((entry) => text(entry) ?? []).slice(0, MAX_FAILED)
    : [];
}

const CHECKS: readonly ChecksState[] = ["pass", "fail", "pending"];
const REVIEWS: readonly ReviewState[] = ["approved", "changes", "required", "none"];

const VERDICTS: readonly ReviewVerdict[] = ["approved", "changes", "commented"];

function verdictOf(value: unknown): ReviewVerdict | undefined {
  return VERDICTS.find((entry) => entry === value);
}

function notes(value: unknown): WatchNote[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(-MAX_NOTES).flatMap((entry): WatchNote[] => {
    if (!isRecord(entry)) return [];
    const id = text(entry.id);
    if (!id) return [];
    const verdict = verdictOf(entry.verdict);
    return [
      {
        id,
        by: text(entry.by, 100),
        made: time(entry.made),
        at: time(entry.at),
        ...(time(entry.edited) ? { edited: time(entry.edited) } : {}),
        ...(verdict ? { verdict } : {}),
      },
    ];
  });
}

function snapshotOf(value: unknown): WatchSnapshot | null {
  if (!isRecord(value)) return null;
  if (value.state !== "open" && value.state !== "merged" && value.state !== "closed") return null;
  const checks = CHECKS.find((entry) => entry === value.checks) ?? null;
  const review = REVIEWS.find((entry) => entry === value.review) ?? null;
  const thread = notes(value.thread);
  const reviews = notes(value.reviews);
  return {
    state: value.state,
    checks,
    failed: names(value.failed),
    review,
    status: text(value.status, 60),
    comments: count(value.comments),
    lastCommentBy: text(value.lastCommentBy, 100),
    passed: count(value.passed),
    total: count(value.total),
    ...(text(value.head) ? { head: text(value.head)! } : {}),
    ...(typeof value.pending === "number" ? { pending: count(value.pending) } : {}),
    ...(thread ? { thread } : {}),
    ...(reviews ? { reviews } : {}),
  };
}

function changesOf(value: unknown): WatchChanges {
  const changes: WatchChanges = {};
  if (!isRecord(value)) return changes;
  const checks = value.checks;
  if (isRecord(checks) && (checks.state === "pass" || checks.state === "fail"))
    changes.checks = {
      state: checks.state,
      failed: names(checks.failed),
      passed: count(checks.passed),
      total: count(checks.total),
    };
  if (value.review === "approved" || value.review === "changes") changes.review = value.review;
  const status = text(value.status, 60);
  if (status) changes.status = status;
  const comments = value.comments;
  if (isRecord(comments) && count(comments.added) > 0)
    changes.comments = { added: count(comments.added), by: text(comments.by, 100) };
  const edited = value.edited;
  if (isRecord(edited) && count(edited.count) > 0)
    changes.edited = { count: count(edited.count), by: text(edited.by, 100) };
  const reviews = value.reviews;
  if (isRecord(reviews) && count(reviews.added) > 0) {
    const verdict = verdictOf(reviews.verdict);
    changes.reviews = {
      added: count(reviews.added),
      by: text(reviews.by, 100),
      ...(verdict ? { verdict } : {}),
    };
  }
  if (value.merged === true) changes.merged = true;
  if (value.closed === true) changes.closed = true;
  if (value.gone === true) changes.gone = true;
  return changes;
}

function claimOf(value: unknown): WatchClaim | null {
  if (!isRecord(value)) return null;
  const owner = text(value.owner);
  const id = text(value.id);
  if (!owner || !id) return null;
  return { owner, id, at: time(value.at), previousSentAt: time(value.previousSentAt) };
}

/** The state a stored value holds, or null when it is not one. Parts that don't parse reset to empty. */
export function readWatchState(value: unknown): WatchState | null {
  if (!isRecord(value) || value.v !== 1) return null;
  const sessionID = text(value.sessionID);
  const ref = text(value.ref);
  if (!sessionID || !ref) return null;
  if (value.kind !== "issue" && value.kind !== "pr") return null;
  const terminal = TERMINALS.find((end) => end === value.terminal) ?? null;
  return {
    v: 1,
    sessionID,
    ref,
    kind: value.kind,
    url: text(value.url, MAX_URL),
    snapshot: snapshotOf(value.snapshot),
    pending: changesOf(value.pending),
    terminal,
    misses: count(value.misses),
    lastSentAt: time(value.lastSentAt),
    claim: claimOf(value.claim),
    updated: time(value.updated),
  };
}

function sessionPrefix(sessionID: string): string {
  return WATCH_STATE_PREFIX + encodeURIComponent(sessionID) + "/";
}

/** Same scheme as the index: refs compare case-insensitively, so one ref has one key. */
export function watchStateKey(sessionID: string, ref: string): string {
  return sessionPrefix(sessionID) + encodeURIComponent(ref.toLowerCase());
}

export interface WatchStateStore {
  get(sessionID: string, ref: string): Promise<WatchState | null>;
  /** Every state, at most MAX_STATE_ROWS. */
  list(): Promise<WatchState[]>;
  remove(sessionID: string, ref: string): Promise<void>;
  removeSession(sessionID: string): Promise<void>;
  /**
   * Read, change and write one state under the process's lock for its key. `change` returns the next
   * state, null to remove it, or undefined to leave it as it is. Returns what is stored afterwards.
   */
  update(
    sessionID: string,
    ref: string,
    change: (current: WatchState | null) => WatchState | null | undefined,
  ): Promise<WatchState | null>;
}

/** Serialises work on one key. The process's lock by default; a test passes another to stand in for a second process. */
export type StateLock = <T>(name: string, run: () => Promise<T>) => Promise<T>;

export function watchStateStore(
  ctx: WatchStorage,
  options: { lock?: StateLock } = {},
): WatchStateStore {
  const lock: StateLock = options.lock ?? ((name, run) => locked(name, () => run()));
  const read = async (key: string) => readWatchState(await ctx.storage.get(key));
  return {
    get: (sessionID, ref) => read(watchStateKey(sessionID, ref)),

    async list() {
      const found: WatchState[] = [];
      let after: string | undefined;
      do {
        const page = await ctx.storage.scan({ prefix: WATCH_STATE_PREFIX, after, limit: PAGE });
        for (const item of page.entries) {
          const state = readWatchState(item.value);
          if (state && found.length < MAX_STATE_ROWS) found.push(state);
        }
        after = found.length >= MAX_STATE_ROWS ? undefined : page.next;
      } while (after !== undefined);
      return found;
    },

    remove: (sessionID, ref) =>
      lock(`work/watch-state:${watchStateKey(sessionID, ref)}`, () =>
        ctx.storage.remove(watchStateKey(sessionID, ref)),
      ),

    async removeSession(sessionID) {
      const prefix = sessionPrefix(sessionID);
      let after: string | undefined;
      do {
        const page = await ctx.storage.scan({ prefix, after, limit: PAGE });
        for (const item of page.entries) await ctx.storage.remove(item.key);
        after = page.next;
      } while (after !== undefined);
    },

    update(sessionID, ref, change) {
      const key = watchStateKey(sessionID, ref);
      return lock(`work/watch-state:${key}`, async () => {
        const current = await read(key);
        const next = change(current);
        if (next === undefined) return current;
        if (next === null) {
          await ctx.storage.remove(key);
          return null;
        }
        await ctx.storage.set(key, json(next));
        return next;
      });
    },
  };
}

/** A fresh state for an entry no reading has been taken of yet. */
export function emptyWatchState(
  entry: { sessionID: string; ref: string; kind: LinkKind },
  now: number,
): WatchState {
  return {
    v: 1,
    sessionID: entry.sessionID,
    ref: entry.ref,
    kind: entry.kind,
    url: null,
    snapshot: null,
    pending: {},
    terminal: null,
    misses: 0,
    lastSentAt: 0,
    claim: null,
    updated: now,
  };
}

export type ClaimResult = "claimed" | "not-due" | "busy" | "gone";

export interface ClaimOptions {
  owner: string;
  /** The id of the message about to be sent. */
  id: string;
  now: number;
  /** Wait for a competing claim's write to land before re-reading. */
  settle(): Promise<void>;
  /** The state qualifies for a send now: something pending and the window passed. */
  due(state: WatchState): boolean;
}

/**
 * Reserve the send of a state's pending changes: write `lastSentAt` and the claim, wait a moment,
 * read them back, and send only when they are still ours. A competing poller that wrote in between
 * reads back its own claim instead, so one window sends once. A state that already holds a claim is
 * "busy": recovering a dead sender's claim is the poller's decision, not this function's.
 */
export async function claimSend(
  store: WatchStateStore,
  sessionID: string,
  ref: string,
  options: ClaimOptions,
): Promise<{ result: ClaimResult; claim: WatchClaim | null }> {
  let verdict: ClaimResult = "claimed";
  await store.update(sessionID, ref, (current) => {
    if (!current) {
      verdict = "gone";
      return undefined;
    }
    if (current.claim) {
      verdict = "busy";
      return undefined;
    }
    if (!options.due(current)) {
      verdict = "not-due";
      return undefined;
    }
    const claim: WatchClaim = {
      owner: options.owner,
      id: options.id,
      at: options.now,
      previousSentAt: current.lastSentAt,
    };
    return { ...current, claim, lastSentAt: options.now, updated: options.now };
  });
  if (verdict !== "claimed") return { result: verdict, claim: null };
  await options.settle();
  const again = await store.get(sessionID, ref);
  if (!again) return { result: "gone", claim: null };
  if (again.claim?.owner !== options.owner || again.claim.id !== options.id)
    return { result: "busy", claim: null };
  return { result: "claimed", claim: again.claim };
}

/** The send happened: the changes it carried are delivered. Only the holder of the claim may finish it. */
export function completeSend(
  store: WatchStateStore,
  sessionID: string,
  ref: string,
  claim: WatchClaim,
  now: number,
): Promise<WatchState | null> {
  return store.update(sessionID, ref, (current) => {
    if (current?.claim?.id !== claim.id) return undefined;
    return { ...current, pending: {}, claim: null, lastSentAt: claim.at, updated: now };
  });
}

/** The send did not happen: give the window back so the next tick sends the same changes again. */
export function releaseClaim(
  store: WatchStateStore,
  sessionID: string,
  ref: string,
  claim: WatchClaim,
  now: number,
): Promise<WatchState | null> {
  return store.update(sessionID, ref, (current) => {
    if (current?.claim?.id !== claim.id) return undefined;
    return { ...current, claim: null, lastSentAt: claim.previousSentAt, updated: now };
  });
}
