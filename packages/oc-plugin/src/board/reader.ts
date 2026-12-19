// The Board's readings, cached process-wide through the Work card's cache: each under its own key for
// BOARD.cacheMs, with in-flight reads shared, so two devices with the Board open cost one gh call a
// minute per source. A failed read serves the previous value, marked stale, and isn't retried at once.
// A read that asks for `reuse` gets a reading up to `reuseMs` past its lifetime at once, and a new read
// starts behind the answer: a view polling once a minute never waits on GitHub after its first read.
// A read that asks to `keep` its reading has the last good one written to plugin storage (one per slot);
// with nothing fresh enough, it is answered the last reading it has, cached or kept, marked stale, while
// GitHub is read behind the answer. So a restarted plugin, or a view opened long after, shows data at once.
// The background refresh (board/refresh.ts) reads a kept slot again with `fresh`: it skips the cached answer,
// joins a read already running, and isn't an ask. A read of a kept slot that isn't `fresh` is a device asking,
// and the reader records when (`askedAt`), so the refresh stops spending once the Board isn't used.
import { isRecord } from "../shared/record";
import type { GhFailure, GhOk } from "../work/gh";
import type { WorkCache } from "../work/cache";
import type { WorkStorage } from "../work/writer";

export type Read<T> =
  | { ok: true; value: T; stale: boolean; failure?: GhFailure }
  | { ok: false; failure: GhFailure };

const REMEMBERED_FAILURES = 64;

/** Plugin storage, where a reading outlives the process. */
export type KeptStorage = Pick<WorkStorage, "get" | "set" | "remove">;

/** The readings kept across a restart, by key prefix: one project and the viewer's items (`board.mine`). */
export const KEPT_SLOTS = ["board:project:", "board:mine:"] as const;

export interface ReaderOptions {
  now?: () => number;
  /** How long past its lifetime a reading is answered while a new read runs; 0 never. */
  reuseMs?: number;
  keep?: { storage: KeptStorage; slots: readonly string[] };
}

const KEPT_PREFIX = "board/kept/v1/";
const ASKED_PREFIX = "board/asked/v1/";
/** A slot's last ask is written to storage at most this often. */
const ASKED_REWRITE_MS = 3_600_000;
/** A kept reading older than this is not shown. */
export const KEPT_MAX_MS = 86_400_000;
/** An unchanged reading is written again after this, so its age stays within KEPT_MAX_MS while it holds. */
export const KEPT_REWRITE_MS = 3_600_000;

interface Kept {
  key: string;
  at: number;
  value: unknown;
  /** `contentHash` of `value`, worked out once. */
  hash?: bigint | number;
}

/** A reading's content without the time it was read: what decides whether storage needs it again. */
function contentHash(value: unknown): bigint | number {
  const content = isRecord(value) ? { ...value, fetched: undefined } : value;
  return Bun.hash(JSON.stringify(content) ?? "");
}

function keptOf(raw: unknown): Kept | null {
  if (!isRecord(raw) || raw.v !== 1 || typeof raw.key !== "string" || typeof raw.at !== "number")
    return null;
  return "value" in raw ? { key: raw.key, at: raw.at, value: raw.value } : null;
}

/**
 * What readers of one cache share: each Location has a reader, and so does the background refresh, and a reading
 * one of them kept or was asked for is the others' as well.
 */
interface Shared {
  /** When each key's current reading started: its age, for reuse, counts from the question, not the answer. */
  started: Map<string, number>;
  /** Each slot's kept reading, read from storage once (null: none), then written through in order. */
  kept: Map<string, Kept | null>;
  writes: Map<string, Promise<void>>;
  loaded?: Promise<void>;
  /** Each kept slot's last ask: remembered at once, written to storage at most hourly (or at once for a new key). */
  lastAsked: Map<string, number>;
  askedWritten: Map<string, { at: number; key: string }>;
}
// One table for the process, like the cache it is keyed by: a Location that loads again evaluates this module again.
const sharedKey = Symbol.for("opencode-improved.board.reader-shared.v1");
const globals = globalThis as typeof globalThis & { [sharedKey]?: WeakMap<WorkCache, Shared> };
function sharedOf(cache: WorkCache): Shared {
  const table = (globals[sharedKey] ??= new WeakMap());
  let shared = table.get(cache);
  if (!shared) {
    shared = {
      started: new Map(),
      kept: new Map(),
      writes: new Map(),
      lastAsked: new Map(),
      askedWritten: new Map(),
    };
    table.set(cache, shared);
  }
  return shared;
}

export function createReader(
  cache: WorkCache,
  // Why a key's last read failed, for callers that waited on a read they didn't start.
  failures: Map<string, GhFailure> = new Map(),
  options: ReaderOptions = {},
) {
  const now = options.now ?? Date.now;
  const reuseMs = options.reuseMs ?? 0;
  const shared = sharedOf(cache);
  const { started, kept, writes, lastAsked, askedWritten } = shared;
  const keep = options.keep;
  const slotOf = (key: string) => keep?.slots.find((slot) => key.startsWith(slot));
  const loaded: Promise<void> = keep
    ? (shared.loaded ??= Promise.all(
        keep.slots.map(async (slot) => {
          const raw = await keep.storage.get(KEPT_PREFIX + slot).catch(() => undefined);
          // A reading or a forget since this started is newer than what storage held.
          if (!kept.has(slot)) kept.set(slot, keptOf(raw));
        }),
      ).then(() => undefined))
    : Promise.resolve();

  function store(slot: string, write: (storage: KeptStorage) => Promise<void>) {
    const storage = keep!.storage;
    const next = (writes.get(slot) ?? Promise.resolve())
      .then(() => write(storage))
      .catch(() => undefined);
    writes.set(slot, next);
  }

  function remember(key: string, value: unknown) {
    const slot = slotOf(key);
    if (!slot) return;
    const entry: Kept = { key, at: now(), value, hash: contentHash(value) };
    // The same reading as the one stored (a project at 1,000 items is about 1.3 MB): written again only hourly.
    const last = kept.get(slot);
    if (last && last.key === key && entry.at - last.at < KEPT_REWRITE_MS) {
      last.hash ??= contentHash(last.value);
      if (last.hash === entry.hash) return;
    }
    kept.set(slot, entry);
    // The host keeps JSON: a field a reading leaves undefined is dropped on the way in, as it is here.
    store(slot, (storage) =>
      storage.set(
        KEPT_PREFIX + slot,
        JSON.parse(JSON.stringify({ v: 1, key, at: entry.at, value })),
      ),
    );
  }

  async function keptValue<T>(key: string, valid: (value: unknown) => value is T) {
    const slot = slotOf(key);
    if (!slot) return undefined;
    await loaded;
    const entry = kept.get(slot);
    if (!entry || entry.key !== key || now() - entry.at >= KEPT_MAX_MS) return undefined;
    return valid(entry.value) ? entry.value : undefined;
  }

  function noteAsked(key: string) {
    const slot = slotOf(key);
    if (!slot || !keep) return;
    const at = now();
    lastAsked.set(slot, at);
    const last = askedWritten.get(slot);
    if (last && last.key === key && at - last.at < ASKED_REWRITE_MS) return;
    askedWritten.set(slot, { at, key });
    void keep.storage.set(ASKED_PREFIX + slot, { v: 1, at }).catch(() => undefined);
  }

  /** When a device last asked for `slot`, or undefined when none did (or the record is unreadable). */
  async function askedAt(slot: string): Promise<number | undefined> {
    const known = lastAsked.get(slot);
    if (known !== undefined || !keep) return known;
    const raw = await keep.storage.get(ASKED_PREFIX + slot).catch(() => undefined);
    // An ask since this started is newer than what storage held.
    if (!lastAsked.has(slot) && isRecord(raw) && raw.v === 1 && typeof raw.at === "number")
      lastAsked.set(slot, raw.at);
    return lastAsked.get(slot);
  }

  /** The kept slots that hold a reading, with its key, whatever its age: what the refresh reads again. */
  async function keptSlots(): Promise<{ slot: string; key: string }[]> {
    if (!keep) return [];
    await loaded;
    return keep.slots.flatMap((slot) => {
      const entry = kept.get(slot);
      return entry ? [{ slot, key: entry.key }] : [];
    });
  }

  async function read<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<GhOk<T> | GhFailure>,
    opts: { reuse?: boolean; keep?: (value: unknown) => value is T; fresh?: boolean } = {},
  ): Promise<Read<T>> {
    // The background refresh's read: no cached answer, a read already running is joined, and it asks nobody.
    if (opts.fresh) return fresh(key, 0, load);
    noteAsked(key);
    if (opts.reuse && reuseMs > 0) {
      const held = cache.peek<T>([key]).get(key);
      const at = started.get(key);
      if (held && !held.stale && at !== undefined) {
        const age = now() - at;
        if (age < ttlMs) return { ok: true, value: held.value, stale: false };
        if (age < ttlMs + reuseMs) {
          // Lifetime 0: read again now, unless a read is already running.
          void fresh(key, 0, load).catch(() => undefined);
          return { ok: true, value: held.value, stale: false };
        }
      }
    }
    if (opts.keep && keep) {
      const held = cache.peek<T>([key]).get(key);
      const last = held ? held.value : await keptValue(key, opts.keep);
      if (last !== undefined) {
        void fresh(key, ttlMs, load).catch(() => undefined);
        const failure = failures.get(key);
        return { ok: true, value: last, stale: true, ...(failure ? { failure } : {}) };
      }
    }
    return fresh(key, ttlMs, load);
  }

  async function fresh<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<GhOk<T> | GhFailure>,
  ): Promise<Read<T>> {
    const got = await cache.read<T>(
      [key],
      async () => {
        const asked = now();
        const result = await load();
        if (result.ok) {
          started.set(key, asked);
          if (keep) remember(key, result.value);
        }
        if (!result.ok) {
          failures.delete(key);
          failures.set(key, result);
          for (const oldest of failures.keys()) {
            if (failures.size <= REMEMBERED_FAILURES) break;
            failures.delete(oldest);
          }
          return new Map();
        }
        failures.delete(key);
        return new Map([[key, result.value]]);
      },
      ttlMs,
    );
    const hit = got.get(key);
    if (hit) {
      const failure = hit.stale ? failures.get(key) : undefined;
      return { ok: true, value: hit.value, stale: hit.stale, ...(failure ? { failure } : {}) };
    }
    return {
      ok: false,
      failure: failures.get(key) ?? {
        ok: false,
        reason: "failed",
        message: "GitHub could not be read",
      },
    };
  }

  /** The reading under `key` without reading GitHub: the cached one (fresh or not), else the kept one. */
  async function peek<T>(
    key: string,
    valid: (value: unknown) => value is T,
  ): Promise<T | undefined> {
    const held = cache.peek<T>([key]).get(key);
    if (held) return held.value;
    return keptValue(key, valid);
  }

  /** Drop the readings whose key starts with `prefix`, kept ones too. */
  function forget(prefix: string) {
    cache.forget(prefix);
    for (const key of started.keys()) if (key.startsWith(prefix)) started.delete(key);
    for (const slot of keep?.slots ?? []) {
      if (!slot.startsWith(prefix) && !prefix.startsWith(slot)) continue;
      const entry = kept.get(slot);
      // Not loaded yet, or this key's reading: gone, in memory before storage.
      if (entry === undefined || (entry !== null && entry.key.startsWith(prefix))) {
        kept.set(slot, null);
        store(slot, (storage) => storage.remove(KEPT_PREFIX + slot));
      }
    }
  }

  return {
    read,
    peek,
    forget,
    askedAt,
    kept: keptSlots,
    /** When the last good read of `key` began in this process, if there was one. */
    readAt: (key: string) => started.get(key),
  };
}

export type BoardReader = ReturnType<typeof createReader>;
