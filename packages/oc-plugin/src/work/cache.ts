import { LINK_CACHE_MS } from "./shared";

/** A cached value and whether the last refresh failed (the value is then the previous good one). */
export interface Cached<T> {
  value: T;
  stale: boolean;
}

interface Entry {
  hasValue: boolean;
  value: unknown;
  /** When the value was last read successfully; a failure leaves it alone so the next read retries. */
  at: number;
  stale: boolean;
  pending?: Promise<void>;
}

export interface WorkCacheOptions {
  now?: () => number;
  ttlMs?: () => number;
}

/** The link cache lifetime; tests shorten it through the environment. */
export function linkCacheMs(): number {
  const override = Number(process.env.OPENCODE_IMPROVED_WORK_CACHE_MS);
  return Number.isFinite(override) && override > 0 ? override : LINK_CACHE_MS;
}

/**
 * A process-wide cache for work.state reads. Keys are namespaced by the caller (links, branch
 * pull requests, checkouts, discovery); each holds at most one value. Only keys that are missing,
 * marked stale, or older than the TTL are passed to load, all in one call; concurrent readers of a
 * key being loaded wait for that load instead of starting another. A failed refresh keeps the last
 * value marked stale, or leaves a key with no value absent. Because a failure does not refresh the
 * value's time, the next read tries again.
 */
export function createWorkCache(options: WorkCacheOptions = {}) {
  const now = options.now ?? Date.now;
  const defaultTtl = options.ttlMs ?? linkCacheMs;
  const entries = new Map<string, Entry>();

  /**
   * Read the values for keys. load returns a value for every key it could read; a key without a
   * value in the returned map keeps its previous value as stale.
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
      const entry = entries.get(key);
      if (entry?.pending) {
        waits.push(entry.pending);
        continue;
      }
      if (entry?.hasValue && !entry.stale && startedAt - entry.at < lifetime) {
        result.set(key, { value: entry.value as T, stale: false });
        continue;
      }
      missing.push(key);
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
          at: startedAt,
          stale: false,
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
        const entry = entries.get(key);
        if (entry?.hasValue) result.set(key, { value: entry.value as T, stale: entry.stale });
      }
    }
    return result;
  }

  function apply(keys: readonly string[], values: Map<string, unknown> | undefined, done: number) {
    for (const key of keys) {
      const entry = entries.get(key);
      if (values?.has(key)) {
        entries.set(key, {
          hasValue: true,
          value: values.get(key),
          at: done,
          stale: false,
        });
        continue;
      }
      if (!entry?.hasValue) {
        entries.delete(key);
        continue;
      }
      // A failed refresh keeps the previous value and its read time, marked stale.
      entry.stale = true;
      delete entry.pending;
      entries.set(key, entry);
    }
  }

  /** Whatever is cached right now, fresh or stale, without reading or waiting. */
  function peek<T>(keys: readonly string[]): Map<string, Cached<T>> {
    const result = new Map<string, Cached<T>>();
    for (const key of new Set(keys)) {
      const entry = entries.get(key);
      if (entry?.hasValue) result.set(key, { value: entry.value as T, stale: entry.stale });
    }
    return result;
  }

  function clear() {
    entries.clear();
  }

  return { read, peek, clear };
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
