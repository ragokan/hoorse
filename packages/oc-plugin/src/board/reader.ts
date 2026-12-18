// The Board's readings, cached process-wide through the Work card's cache: each under its own key for
// BOARD.cacheMs, with in-flight reads shared, so two devices with the Board open cost one gh call a
// minute per source. A failed read serves the previous value, marked stale, and isn't retried at once.
// A read that asks for `reuse` gets a reading up to `reuseMs` past its lifetime at once, and a new read
// starts behind the answer: a view polling once a minute never waits on GitHub after its first read.
// A read that asks to `keep` its reading has the last good one written to plugin storage (one per slot);
// with nothing fresh enough, it is answered the last reading it has, cached or kept, marked stale, while
// GitHub is read behind the answer. So a restarted plugin, or a view opened long after, shows data at once.
import type { Schema } from "effect";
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

/** The readings kept across a restart, by key prefix: one project and one My work. */
export const KEPT_SLOTS = ["board:project:", "board:mine:"] as const;

export interface ReaderOptions {
  now?: () => number;
  /** How long past its lifetime a reading is answered while a new read runs; 0 never. */
  reuseMs?: number;
  keep?: { storage: KeptStorage; slots: readonly string[] };
}

const KEPT_PREFIX = "board/kept/v1/";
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

export function createReader(
  cache: WorkCache,
  // Why a key's last read failed, for callers that waited on a read they didn't start.
  failures: Map<string, GhFailure> = new Map(),
  options: ReaderOptions = {},
) {
  const now = options.now ?? Date.now;
  const reuseMs = options.reuseMs ?? 0;
  // When each key's current reading started: its age, for reuse, counts from the question, not the answer.
  const started = new Map<string, number>();

  // Each slot's kept reading, read from storage once (null: none), then written through in order.
  const kept = new Map<string, Kept | null>();
  const writes = new Map<string, Promise<void>>();
  const keep = options.keep;
  const slotOf = (key: string) => keep?.slots.find((slot) => key.startsWith(slot));
  const loaded: Promise<void> = keep
    ? Promise.all(
        keep.slots.map(async (slot) => {
          const raw = await keep.storage.get(KEPT_PREFIX + slot).catch(() => undefined);
          // A reading or a forget since this started is newer than what storage held.
          if (!kept.has(slot)) kept.set(slot, keptOf(raw));
        }),
      ).then(() => undefined)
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
    store(slot, (storage) =>
      storage.set(KEPT_PREFIX + slot, { v: 1, key, at: entry.at, value } as Schema.Json),
    );
  }

  async function keptValue(key: string, valid: (value: unknown) => boolean) {
    const slot = slotOf(key);
    if (!slot) return undefined;
    await loaded;
    const entry = kept.get(slot);
    if (!entry || entry.key !== key || now() - entry.at >= KEPT_MAX_MS) return undefined;
    return valid(entry.value) ? entry.value : undefined;
  }

  async function read<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<GhOk<T> | GhFailure>,
    opts: { reuse?: boolean; keep?: (value: unknown) => value is T } = {},
  ): Promise<Read<T>> {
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
        return { ok: true, value: last as T, stale: true, ...(failure ? { failure } : {}) };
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
          while (failures.size > REMEMBERED_FAILURES)
            failures.delete(failures.keys().next().value as string);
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

  return { read, forget };
}

export type BoardReader = ReturnType<typeof createReader>;
