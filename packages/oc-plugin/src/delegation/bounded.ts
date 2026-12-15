/**
 * Runs `run` over `items` with at most `limit` calls in flight, resolving in input order. A
 * failure or abort starts no further call and joins the calls already running. By default it
 * throws the first error; a caller can classify all started failures instead. Peer reads share
 * Bun's 256-fetch pool with every other holder in the process, so callers must not use
 * `Promise.all`.
 */
export async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
  signal?: AbortSignal,
  selectFailure?: (errors: readonly unknown[]) => unknown,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const failures: unknown[] = [];
  const worker = async () => {
    while (failures.length === 0) {
      const index = next++;
      if (index >= items.length) return;
      try {
        signal?.throwIfAborted();
        results[index] = await run(items[index]!);
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker));
  if (failures.length > 0) throw selectFailure ? selectFailure(failures) : failures[0];
  return results;
}
