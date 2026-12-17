// The Board's readings, cached process-wide through the Work card's cache: each under its own key for
// BOARD.cacheMs, with in-flight reads shared, so two devices with the Board open cost one gh call a
// minute per source. A failed read serves the previous value, marked stale, and isn't retried at once.
import type { GhFailure, GhOk } from "../work/gh";
import type { WorkCache } from "../work/cache";

export type Read<T> =
  | { ok: true; value: T; stale: boolean; failure?: GhFailure }
  | { ok: false; failure: GhFailure };

const REMEMBERED_FAILURES = 64;

export function createReader(
  cache: WorkCache,
  // Why a key's last read failed, for callers that waited on a read they didn't start.
  failures: Map<string, GhFailure> = new Map(),
) {
  async function read<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<GhOk<T> | GhFailure>,
  ): Promise<Read<T>> {
    const got = await cache.read<T>(
      [key],
      async () => {
        const result = await load();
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
  }

  return { read, forget };
}

export type BoardReader = ReturnType<typeof createReader>;
