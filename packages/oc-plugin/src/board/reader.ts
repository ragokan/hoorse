// The Board's readings, cached process-wide through the Work card's cache: each under its own key for
// BOARD.cacheMs, with in-flight reads shared, so two devices with the Board open cost one gh call a
// minute per source. A failed read serves the previous value, marked stale, and isn't retried at once.
// A read that asks for `reuse` gets a reading up to `reuseMs` past its lifetime at once, and a new read
// starts behind the answer: a view polling once a minute never waits on GitHub after its first read.
import type { GhFailure, GhOk } from "../work/gh";
import type { WorkCache } from "../work/cache";

export type Read<T> =
  | { ok: true; value: T; stale: boolean; failure?: GhFailure }
  | { ok: false; failure: GhFailure };

const REMEMBERED_FAILURES = 64;

export interface ReaderOptions {
  now?: () => number;
  /** How long past its lifetime a reading is answered while a new read runs; 0 never. */
  reuseMs?: number;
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

  async function read<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<GhOk<T> | GhFailure>,
    opts: { reuse?: boolean } = {},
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
        if (result.ok) started.set(key, asked);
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

  /** Drop the readings whose key starts with `prefix`. */
  function forget(prefix: string) {
    cache.forget(prefix);
    for (const key of started.keys()) if (key.startsWith(prefix)) started.delete(key);
  }

  return { read, forget };
}

export type BoardReader = ReturnType<typeof createReader>;
