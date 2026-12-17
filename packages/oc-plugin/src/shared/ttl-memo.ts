/**
 * Remembers an async answer per key for `ttlMs` after it settles. Callers that arrive while it
 * loads share the load; a load that fails is forgotten, so the next caller tries again. Past
 * `max` entries the oldest goes.
 */
export function ttlMemo(ttlMs: number, max = 512, now: () => number = Date.now) {
  const entries = new Map<string, { value: Promise<unknown>; expires: number }>();
  return <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const hit = entries.get(key);
    if (hit && hit.expires > now()) return hit.value as Promise<T>;
    const value = (async () => load())();
    const entry = { value, expires: Number.POSITIVE_INFINITY };
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > max) entries.delete(entries.keys().next().value!);
    void (async () => {
      try {
        await value;
        entry.expires = now() + ttlMs;
      } catch {
        if (entries.get(key) === entry) entries.delete(key);
      }
    })();
    return value;
  };
}
