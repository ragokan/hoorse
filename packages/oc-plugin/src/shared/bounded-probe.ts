/**
 * A probe with at most `concurrency` runs in flight, each raced against a timeout. A saturated
 * probe or one that times out answers `fallback`; a run that timed out keeps its slot until it
 * actually settles, so a stuck filesystem cannot pile up operations. Each caller maps its own
 * errors inside `run`.
 */
export function boundedProbe<T>(options: { concurrency: number; timeoutMs: number; fallback: T }) {
  let active = 0;
  return async (run: () => Promise<T>, timeoutMs = options.timeoutMs): Promise<T> => {
    if (active >= options.concurrency) return options.fallback;
    active++;
    const pending = Promise.resolve()
      .then(run)
      .finally(() => active--);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(options.fallback), timeoutMs);
    });
    try {
      return await Promise.race([pending, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
}
