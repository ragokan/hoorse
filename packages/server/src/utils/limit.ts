export type Limit = <T>(task: () => PromiseLike<T> | T) => Promise<T>;

/**
 * Runs tasks with at most `concurrency` in flight, starting queued tasks in call order.
 * A rejected task frees its slot and rejects only its own caller.
 */
export function createLimit(concurrency: number): Limit {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`Expected concurrency to be a positive integer, got ${concurrency}`);
  }
  let active = 0;
  const waiting: Array<() => void> = [];

  const release = (): void => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  };

  return <T>(task: () => PromiseLike<T> | T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = (): void => {
        active += 1;
        void (async () => {
          try {
            resolve(await task());
          } catch (error) {
            reject(error);
          } finally {
            release();
          }
        })();
      };
      if (active < concurrency) run();
      else waiting.push(run);
    });
}
