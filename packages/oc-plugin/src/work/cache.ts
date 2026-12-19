import { LINK_CACHE_MS } from "./shared.js";

/** A cached value and whether the last refresh failed (the value is then the previous good one). */
export interface Cached<T> {
  value: T;
  stale: boolean;
}

/** How long a failed read is not retried; the stale value (or absence) is served meanwhile. */
export const FAILURE_BACKOFF_MS = 15_000;

/** How many keys the cache keeps before dropping the oldest settled ones. */
export const WORK_CACHE_MAX_ENTRIES = 2_000;

interface Entry<T = unknown> {
  hasValue: boolean;
  value: T;
  /** When the value was last read successfully; 0 when it has never had a value. */
  at: number;
  /** The last attempt failed: the value, if any, is the previous good one. */
  stale: boolean;
  /** When the last attempt failed; undefined after a success. */
  failedAt?: number;
  pending?: Promise<void>;
  /** Monotonic settle order: the smallest settled entries are evicted first. */
  order: number;
}

export interface WorkCacheOptions {
  now?: () => number;
  ttlMs?: () => number;
  maxEntries?: number;
}

/** The link cache lifetime; tests shorten it through the environment. */
export function linkCacheMs(): number {
  const override = Number(process.env.OPENCODE_IMPROVED_WORK_CACHE_MS);
  return Number.isFinite(override) && override > 0 ? override : LINK_CACHE_MS;
}

/**
 * A process-wide cache for work.state reads. Keys are namespaced by the caller (links, branch
 * pull requests, checkouts, discovery); each holds at most one value, and a key that failed
 * holds a negative entry until it succeeds. Only keys that are missing or older than the TTL
 * are passed to load, all in one call; concurrent readers of a key being loaded wait for that
 * load instead of starting another. A failed refresh keeps the last value marked stale, or
 * leaves a key with no value absent, and neither is retried for FAILURE_BACKOFF_MS. The cache
 * holds at most WORK_CACHE_MAX_ENTRIES keys: the oldest settled entries are dropped first, and
 * an entry that is loading is never dropped.
 */
type Decision<T> =
  | { kind: "wait"; pending: Promise<void> }
  | { kind: "answer"; cached?: Cached<T> }
  | { kind: "due" };

/**
 * Whether a key can be answered from the cache: wait for an in-flight load, answer with a fresh or
 * stale value (none for a failed key with no value inside the backoff), or load it again.
 */
function decide<T>(entry: Entry<T> | undefined, startedAt: number, lifetime: number): Decision<T> {
  if (entry?.pending) return { kind: "wait", pending: entry.pending };
  if (entry?.failedAt !== undefined && startedAt - entry.failedAt < FAILURE_BACKOFF_MS)
    return entry.hasValue
      ? { kind: "answer", cached: { value: entry.value, stale: true } }
      : { kind: "answer" };
  if (entry?.hasValue && !entry.stale && startedAt - entry.at < lifetime)
    return { kind: "answer", cached: { value: entry.value, stale: false } };
  return { kind: "due" };
}

export function createWorkCache(options: WorkCacheOptions = {}) {
  // Looked up on each read, so a test that stubs Date.now moves the process-wide cache too.
  const now = options.now ?? (() => Date.now());
  const defaultTtl = options.ttlMs ?? linkCacheMs;
  const maxEntries = options.maxEntries ?? WORK_CACHE_MAX_ENTRIES;
  const entries = new Map<string, Entry>();
  let nextOrder = 0;

  // Each key belongs to one loader. Reads and peeks of that key share its value type.
  function lookup<T>(key: string): Entry<T> | undefined;
  function lookup(key: string) {
    return entries.get(key);
  }

  /**
   * Read the values for keys. load returns a value for every key it could read; a key without a
   * value in the returned map keeps its previous value as stale, or is remembered as failed.
   */
  async function read<T>(
    keys: readonly string[],
    load: (missing: string[]) => Promise<Map<string, T>>,
    ttlMs?: number,
  ): Promise<Map<string, Cached<T>>> {
    const unique = [...new Set(keys)];
    const startedAt = now();
    const lifetime = ttlMs ?? defaultTtl();
    const result = new Map<string, Cached<T>>();
    const waits: Promise<void>[] = [];
    const missing: string[] = [];
    for (const key of unique) {
      const decision = decide(lookup<T>(key), startedAt, lifetime);
      if (decision.kind === "wait") waits.push(decision.pending);
      else if (decision.kind === "due") missing.push(key);
      else if (decision.cached) result.set(key, decision.cached);
    }
    if (missing.length > 0) {
      let pendingLoad: Promise<Map<string, T>>;
      try {
        pendingLoad = load(missing);
      } catch (error) {
        pendingLoad = Promise.reject(error);
      }
      const settle = pendingLoad.then(
        (values) => {
          apply(missing, values, now());
          return undefined;
        },
        () => {
          apply(missing, undefined, now());
          return undefined;
        },
      );
      for (const key of missing) {
        const entry = entries.get(key) ?? {
          hasValue: false,
          value: undefined,
          at: 0,
          stale: false,
          order: 0,
        };
        entry.pending = settle;
        entries.set(key, entry);
      }
      waits.push(settle);
    }
    if (waits.length > 0) {
      await Promise.all(waits);
      for (const key of unique) {
        if (result.has(key)) continue;
        const entry = lookup<T>(key);
        if (entry?.hasValue) result.set(key, { value: entry.value, stale: entry.stale });
      }
    }
    return result;
  }

  function apply(keys: readonly string[], values: Map<string, unknown> | undefined, done: number) {
    for (const key of keys) {
      if (values?.has(key)) {
        entries.set(key, {
          hasValue: true,
          value: values.get(key),
          at: done,
          stale: false,
          order: nextOrder++,
        });
        continue;
      }
      const entry = entries.get(key);
      if (entry?.hasValue) {
        // A failed refresh keeps the previous value and its read time, marked stale.
        entry.stale = true;
        entry.failedAt = done;
        delete entry.pending;
        entry.order = nextOrder++;
        entries.set(key, entry);
      } else {
        // No value yet: a negative entry, so the failed key is not asked for again within the backoff.
        entries.set(key, {
          hasValue: false,
          value: undefined,
          at: 0,
          stale: false,
          failedAt: done,
          order: nextOrder++,
        });
      }
    }
    enforceCap();
  }

  /** Drop the oldest settled entries while the cache is over its cap; loading entries stay. */
  function enforceCap() {
    while (entries.size > maxEntries) {
      let victimKey: string | undefined;
      let victimOrder = Number.POSITIVE_INFINITY;
      for (const [key, entry] of entries) {
        if (entry.pending !== undefined) continue;
        if (entry.order < victimOrder) {
          victimOrder = entry.order;
          victimKey = key;
        }
      }
      if (victimKey === undefined) return;
      entries.delete(victimKey);
    }
  }

  /** Whatever is cached right now, fresh or stale, without reading or waiting. */
  function peek<T>(keys: readonly string[]): Map<string, Cached<T>> {
    const result = new Map<string, Cached<T>>();
    for (const key of new Set(keys)) {
      const entry = lookup<T>(key);
      if (entry?.hasValue) result.set(key, { value: entry.value, stale: entry.stale });
    }
    return result;
  }

  function clear() {
    entries.clear();
  }

  /** Drop the settled entries whose key starts with `prefix`; a load in flight finishes and settles as usual. */
  function forget(prefix: string) {
    for (const [key, entry] of entries)
      if (key.startsWith(prefix) && entry.pending === undefined) entries.delete(key);
  }

  return { read, peek, clear, forget };
}

export type WorkCache = ReturnType<typeof createWorkCache>;

const cacheKey = Symbol.for("opencode-improved.work.cache.v1");
const globals = globalThis as typeof globalThis & { [cacheKey]?: WorkCache };

/** The one cache every Location and hot reload shares. */
export function workCache(): WorkCache {
  return (globals[cacheKey] ??= createWorkCache({ ttlMs: linkCacheMs }));
}

/** Test hook: forget every cached link, branch pull request, discovery and checkout status. */
export function clearWorkCache() {
  globals[cacheKey]?.clear();
}
