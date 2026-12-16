import type { Context } from "@opencode/plugin/promise/plugin";
import { json } from "../delegation/values.js";
import { locked } from "../runtime/locks.js";
import { WorkError } from "./ops.js";
import { WATCH, WATCH_EVENTS, watchEventsFor, type LinkKind, type WatchEvent } from "./shared.js";

/** Plugin storage prefix for the watch index: one key per watched (session, ref). */
export const WATCH_PREFIX = "work/watch/v1/";
const INDEX_LOCK = "work/watch/index";

export interface WatchEntry {
  sessionID: string;
  ref: string;
  kind: LinkKind;
  events: WatchEvent[];
  /** Epoch ms the watch was set. */
  since: number;
}

export interface WatchIndex {
  /** Every entry of the host. */
  list(): Promise<WatchEntry[]>;
  /** Replaces the entry for its (session, ref); throws WorkError work_limit past WATCH.perSession / WATCH.total. */
  set(entry: WatchEntry): Promise<void>;
  remove(sessionID: string, ref: string): Promise<void>;
  removeSession(sessionID: string): Promise<void>;
}

function sessionPrefix(sessionID: string): string {
  return WATCH_PREFIX + encodeURIComponent(sessionID) + "/";
}

/** Refs compare case-insensitively everywhere else, so one ref has one key. */
function entryKey(sessionID: string, ref: string): string {
  return sessionPrefix(sessionID) + encodeURIComponent(ref.toLowerCase());
}

function isKind(value: unknown): value is LinkKind {
  return value === "issue" || value === "pr";
}

/** The valid events of a stored watch, unique and in WATCH_EVENTS order; undefined when none remain. */
function normalizeEvents(kind: LinkKind, value: unknown): WatchEvent[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const allowed = watchEventsFor(kind);
  const events = WATCH_EVENTS.filter((event) => allowed.includes(event) && value.includes(event));
  return events.length ? events : undefined;
}

function parseEntry(value: unknown): WatchEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.sessionID !== "string" || !raw.sessionID) return undefined;
  if (typeof raw.ref !== "string" || !raw.ref) return undefined;
  if (!isKind(raw.kind)) return undefined;
  if (typeof raw.since !== "number" || !Number.isFinite(raw.since)) return undefined;
  const events = normalizeEvents(raw.kind, raw.events);
  if (!events) return undefined;
  return { sessionID: raw.sessionID, ref: raw.ref, kind: raw.kind, events, since: raw.since };
}

interface StoredEntry {
  key: string;
  entry: WatchEntry;
}

async function readEntries(ctx: Pick<Context, "storage">): Promise<StoredEntry[]> {
  const found: StoredEntry[] = [];
  let after: string | undefined;
  do {
    const page = await ctx.storage.scan({ prefix: WATCH_PREFIX, after, limit: 200 });
    for (const item of page.entries) {
      const entry = parseEntry(item.value);
      if (entry) found.push({ key: item.key, entry });
    }
    after = page.next;
  } while (after !== undefined);
  return found;
}

/**
 * The storage-backed index of watched refs. It is a cache of the session records: the writer keeps it
 * in step after a record write, and the poller repairs it from the records every tick.
 */
export function watchIndex(ctx: Pick<Context, "storage">): WatchIndex {
  return {
    async list() {
      return (await readEntries(ctx)).map((item) => item.entry);
    },

    async set(entry) {
      if (typeof entry.sessionID !== "string" || !entry.sessionID)
        throw new WorkError("work_invalid", "A watch needs a session");
      if (typeof entry.ref !== "string" || !entry.ref)
        throw new WorkError("work_invalid", "A watch needs an issue or pull request reference");
      if (!isKind(entry.kind))
        throw new WorkError("work_invalid", "A watch must be on an issue or a pull request");
      await locked(INDEX_LOCK, async () => {
        const key = entryKey(entry.sessionID, entry.ref);
        const events = normalizeEvents(entry.kind, entry.events);
        if (!events) {
          await ctx.storage.remove(key);
          return;
        }
        const existing = await readEntries(ctx);
        if (!existing.some((item) => item.key === key)) {
          const forSession = existing.filter(
            (item) => item.entry.sessionID === entry.sessionID,
          ).length;
          if (forSession >= WATCH.perSession)
            throw new WorkError(
              "work_limit",
              `A session can watch at most ${WATCH.perSession} items`,
            );
          if (existing.length >= WATCH.total)
            throw new WorkError(
              "work_limit",
              `At most ${WATCH.total} items can be watched on this host`,
            );
        }
        const next: WatchEntry = {
          sessionID: entry.sessionID,
          ref: entry.ref,
          kind: entry.kind,
          events,
          since: entry.since,
        };
        await ctx.storage.set(key, json(next));
      });
    },

    async remove(sessionID, ref) {
      await locked(INDEX_LOCK, async () => {
        await ctx.storage.remove(entryKey(sessionID, ref));
      });
    },

    async removeSession(sessionID) {
      await locked(INDEX_LOCK, async () => {
        const prefix = sessionPrefix(sessionID);
        let after: string | undefined;
        do {
          const page = await ctx.storage.scan({ prefix, after, limit: 200 });
          for (const item of page.entries) await ctx.storage.remove(item.key);
          after = page.next;
        } while (after !== undefined);
      });
    },
  };
}
