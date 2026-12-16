// The newest page of each chat a host opened, one storage entry per chat, so the pages stay on the
// device instead of in memory: a page is read when its chat opens
// (`SessionTimeline`) and trusted only while the host's catalog has the chat at the `time.updated`
// it was stored with; an unchanged chat then shows the page as it is and reads nothing more
// (`SessionTimeline.load`). Up to 20 per host, the least recently used going first, and none older
// than 14 days. Removing a host or changing its password clears its pages (core.ts).
//
// Core keeps them in files on the Mac and the web, and in NSH Storage on phones, where NSH has
// no files (tail-storage.ts). The catalog beside the pages is the replica envelope's job
// (cache/replica-store.ts): seeded at cold start, it confirms a kept page's `time.updated` before
// the host answers, so the page shows offline and on the first frame.
import { isRecord } from "@hoorse/protocol/guards";
import type { InboxItem, MessageInfo, SessionInfo } from "../types";

// Bump when `CachedSession` (core's MessageInfo and InboxItem as stored) changes shape.
const TAIL_FORMAT = "2:nsh";
// Per host. Least recently used go first, the pages the preload kept before any a chat was opened for. Sizes count characters.
export const TAIL_ENTRIES = 20;
export const TAIL_CHARS = 16 * 1024 * 1024;
// A chat that opens parses its entry whole: the largest page size whose parse, validation and
// projection stays under 16 ms median on the fixture runner (measured 4 ms at 1 MB, 10 ms at 2 MB,
// 22 ms at 4 MB and 32 ms at 8 MB). Phones and the web without a data folder keep
// PHONE_TAIL_CHARS per page (tail-storage.ts), since their NSH Storage budget is 1 MB.
export const TAIL_ENTRY_CHARS = 2 * 1024 * 1024;
export const TAIL_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** A budget in characters, or the function that gives it while the backend can change (tail-storage.ts). */
export type Budget = number | (() => number);
export const budgetOf = (value: Budget | undefined, fallback: number): (() => number) => (typeof value === "function" ? value : () => value ?? fallback);
/** The newest messages a page keeps. */
export const CACHE_MESSAGES = 20;
/**
 * A busy stream saves at most this often, and a crash loses at most this much, which the next open's
 * read catches up. Going to the background or quitting saves at once.
 */
export const CACHE_SAVE_INTERVAL_MS = 10_000;
/** A first change saves after this quiet, unless the interval since the last save is longer. */
export const CACHE_SAVE_QUIET_MS = 250;

/** A stored newest page of one chat. */
export interface CachedSession {
  info: SessionInfo;
  messages: MessageInfo[];
  inbox: InboxItem[];
  hasOlder: boolean;
}

/**
 * Whether a page ends at a finished reply: no compaction running
 * since the last turn end, and the newest reply completed or closed by a turn end.
 */
export function isSettledPage(rows: readonly MessageInfo[]): boolean {
  const closed = rows.findLastIndex((row) => row.type === "idle");
  if (rows.slice(closed + 1).some((row) => row.type === "compaction" && row.status === "running")) return false;
  const last = rows.findLastIndex((row) => row.type === "assistant");
  if (last < 0) return true;
  const message = rows[last]!;
  if (rows.slice(last + 1).some((row) => row.type === "idle")) return true;
  return message.type === "assistant" && !!message.time.completed;
}

/** Key-value storage for the pages. */
export interface TailStorage {
  getItem(key: string): Promise<string | null>;
  getAllKeys(): Promise<readonly string[]>;
  setMany(values: Record<string, string>): Promise<void>;
  removeMany(keys: readonly string[]): Promise<void>;
}

const TAIL_PREFIX = "opencode-tails:";

/**
 * Removes the entries with `prefix` of every host `saved` does not name, read after the keys so
 * a host saved meanwhile keeps its own.
 */
export async function sweepStorage(storage: TailStorage, prefix: string, saved: () => readonly string[]) {
  const keys = await storage.getAllKeys();
  const kept = saved().map((key) => `${prefix}${key}:`);
  const gone = keys.filter((key) => key.startsWith(prefix) && !kept.some((entry) => key.startsWith(entry)));
  if (gone.length) await storage.removeMany(gone);
}

/**
 * Removes the pages of every host `saved` does not name, read after the keys so a host saved
 * meanwhile keeps its own (tail-store.ts `sweepTails`).
 */
export async function sweepTails(storage: TailStorage, saved: () => readonly string[]) {
  await sweepStorage(storage, TAIL_PREFIX, saved);
}

function sessionInfo(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.title === undefined || typeof value.title === "string") &&
    isRecord(value.location) &&
    typeof value.location.directory === "string" &&
    isRecord(value.time) &&
    typeof value.time.updated === "number"
  );
}
function cachedMessage(value: unknown): boolean {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.time) || typeof value.time.created !== "number") return false;
  if (["user", "system", "synthetic", "skill"].includes(String(value.type))) return typeof value.text === "string";
  if (value.type === "assistant") return Array.isArray(value.content) && value.content.every((part) => isRecord(part) && typeof part.type === "string");
  return ["idle", "agent-switched", "model-switched", "location-switched", "compaction", "shell"].includes(String(value.type));
}
/** A stored newest page of session `id`. */
export function isCachedSession(value: unknown, id: string): value is CachedSession {
  return (
    isRecord(value) &&
    sessionInfo(value.info) &&
    (value.info as { id: string }).id === id &&
    typeof value.hasOlder === "boolean" &&
    Array.isArray(value.inbox) &&
    Array.isArray(value.messages) &&
    value.messages.length <= CACHE_MESSAGES &&
    value.messages.every(cachedMessage)
  );
}

interface TailEntry {
  updated: number;
  chars: number;
  used: number;
  // What the page's newest end looked like, so an unchanged page is not written again.
  mark: string;
  // Kept by the idle preload for a chat no one has opened: it goes before any page of an opened chat.
  preloaded?: true;
}
interface TailIndex {
  format: string;
  entries: Record<string, TailEntry>;
}

function tailIndex(value: unknown): TailIndex | undefined {
  if (!isRecord(value) || value.format !== TAIL_FORMAT || !isRecord(value.entries)) return undefined;
  for (const entry of Object.values(value.entries)) {
    if (
      !isRecord(entry) ||
      typeof entry.updated !== "number" ||
      typeof entry.used !== "number" ||
      typeof entry.mark !== "string" ||
      !Number.isInteger(entry.chars) ||
      (entry.chars as number) < 0
    )
      return undefined;
  }
  return value as unknown as TailIndex;
}

function parse(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    // An unreadable value is no value: the caller starts over or skips the entry.
    return undefined;
  }
}

// Text deltas and tool progress change the newest message; any other change moves `time.updated`.
function markOf(session: CachedSession) {
  const newest = session.messages.at(-1);
  return [
    session.info.time.updated,
    session.messages.length,
    newest?.id,
    JSON.stringify(newest).length,
    session.hasOlder,
    session.inbox.length,
  ].join(":");
}

export type TailStore = ReturnType<typeof createTailStore>;

/**
 * One host's pages under `key`. `chars` bounds what they take together (default `TAIL_CHARS`; a phone's
 * Storage fallback gives `PHONE_TAIL_CHARS`, since NSH Storage holds 5 MB for the whole app) and one
 * page is at most `TAIL_ENTRY_CHARS` or that budget, whichever is smaller (so the web and phones
 * without a data folder keep no page above `PHONE_TAIL_CHARS`).
 */
export function createTailStore(options: { storage: TailStorage; key: string; now?: () => number; chars?: Budget }) {
  const { storage } = options;
  const now = options.now ?? Date.now;
  const budget = budgetOf(options.chars, TAIL_CHARS);
  const entryLimit = () => Math.min(TAIL_ENTRY_CHARS, budget());
  const prefix = `${TAIL_PREFIX}${options.key}:`;
  const indexKey = prefix + "index";
  const entryKey = (sessionID: string) => prefix + "tail:" + sessionID;
  let index: TailIndex | undefined;
  let opened: Promise<TailIndex> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  function open() {
    opened ??= (async () => {
      const [raw, keys] = await Promise.all([storage.getItem(indexKey), storage.getAllKeys()]);
      const parsed = tailIndex(parse(raw));
      const current: TailIndex = parsed ?? { format: TAIL_FORMAT, entries: {} };
      // A page the index does not name is left by another format or an interrupted write: nothing
      // would ever evict it.
      const named = new Set(Object.keys(current.entries).map(entryKey));
      if (parsed) named.add(indexKey);
      const stray = keys.filter((key) => key.startsWith(prefix) && !named.has(key));
      if (stray.length) await storage.removeMany(stray);
      return (index = current);
    })();
    // A failed open is tried again by the next call.
    opened.catch(() => (opened = undefined));
    return opened;
  }
  async function removeAll() {
    const keys = (await storage.getAllKeys()).filter((key) => key.startsWith(prefix));
    if (keys.length) await storage.removeMany(keys);
  }
  // Writes run one at a time; reads only wait for the index.
  function serialize<Value>(run: (current: TailIndex) => Promise<Value>): Promise<Value> {
    const pending = queue.then(open).then(run);
    queue = pending.catch(() => undefined);
    return pending;
  }
  function evict(current: TailIndex) {
    const cutoff = now() - TAIL_AGE_MS;
    let chars = 0;
    return Object.entries(current.entries)
      .sort(([, left], [, right]) => Number(!!left.preloaded) - Number(!!right.preloaded) || right.used - left.used)
      .filter(([, entry], position) => {
        chars += entry.chars;
        return entry.used < cutoff || position >= TAIL_ENTRIES || chars > budget();
      })
      .map(([id]) => {
        delete current.entries[id];
        return id;
      });
  }
  async function remove(current: TailIndex, ids: readonly string[]) {
    const gone = ids.filter((id) => current.entries[id]);
    if (!gone.length) return;
    for (const id of gone) delete current.entries[id];
    await storage.removeMany(gone.map(entryKey));
    await storage.setMany({ [indexKey]: JSON.stringify(current) });
  }

  return {
    open,
    /** The `time.updated` of the page stored for the session, once the index is read. */
    stored: (sessionID: string): number | undefined => index?.entries[sessionID]?.updated,
    /** The characters of the page stored for the session, once the index is read. */
    size: (sessionID: string): number | undefined => index?.entries[sessionID]?.chars,
    /** The stored page, only when it was stored at `updated`. */
    async get(sessionID: string, updated: number): Promise<CachedSession | null> {
      const current = await open();
      const entry = current.entries[sessionID];
      if (entry?.updated !== updated) return null;
      const raw = await storage.getItem(entryKey(sessionID));
      const value = parse(raw);
      if (!isCachedSession(value, sessionID) || value.info.time.updated !== updated) {
        // Missing, truncated, corrupt or another chat's page: the entry is removed and the caller
        // reads the chat fresh, as if nothing was kept.
        if (current.entries[sessionID] === entry) await serialize((latest) => remove(latest, [sessionID]));
        return null;
      }
      entry.used = now();
      if (entry.preloaded) {
        // Opened now, so no preload evicts it. Saved at once: an unchanged chat writes nothing else.
        delete entry.preloaded;
        serialize((latest) => storage.setMany({ [indexKey]: JSON.stringify(latest) })).catch(() => undefined);
      }
      return value;
    },
    /** How many pages a preload may keep: the slots no opened chat holds. */
    room: () => TAIL_ENTRIES - Object.values(index?.entries ?? {}).filter((entry) => !entry.preloaded).length,
    /**
     * Stores each page with messages, unless a newer one is stored or it is unchanged. `preloaded` pages
     * are of chats no one opened, and take only free slots or those of other such pages.
     */
    put(sessions: readonly CachedSession[], preloaded = false) {
      return serialize(async (current) => {
        const writes: Record<string, string> = {};
        for (const session of sessions) {
          const id = session.info.id;
          const updated = session.info.time.updated;
          const stored = current.entries[id];
          if (!session.messages.length || (stored && stored.updated > updated)) continue;
          const mark = markOf(session);
          if (stored?.mark === mark) {
            stored.used = now();
            continue;
          }
          const raw = JSON.stringify(session);
          if (raw.length > entryLimit()) continue;
          writes[entryKey(id)] = raw;
          current.entries[id] = { updated, chars: raw.length, used: now(), mark, ...(preloaded && (stored?.preloaded ?? !stored) && { preloaded: true as const }) };
        }
        if (!Object.keys(writes).length) return;
        const evicted = evict(current);
        for (const id of evicted) delete writes[entryKey(id)];
        // Removed first: a failure between the two leaves the index naming a missing page, which a
        // read skips, never a page the index does not name.
        if (evicted.length) await storage.removeMany(evicted.map(entryKey));
        await storage.setMany({ ...writes, [indexKey]: JSON.stringify(current) });
      });
    },
    drop(sessionIDs: readonly string[]) {
      return serialize((current) => remove(current, sessionIDs));
    },
    /** Drops the pages of sessions the catalog no longer lists, or lists as updated since. */
    prune(catalog: readonly SessionInfo[]) {
      const listed = new Map(catalog.map((info) => [info.id, info.time.updated]));
      return serialize((current) =>
        remove(
          current,
          Object.entries(current.entries)
            .filter(([id, entry]) => !(entry.updated >= (listed.get(id) ?? Infinity)))
            .map(([id]) => id),
        ),
      );
    },
    clear() {
      return serialize(async (current) => {
        current.entries = {};
        await removeAll();
      });
    },
  };
}