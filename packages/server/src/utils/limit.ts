import { OpenCodeReadQueue } from "@hoorse/client/opencode/read-queue";

export type Limit = <T>(task: () => PromiseLike<T> | T) => Promise<T>;

const never = new AbortController().signal;

/**
 * Runs tasks with at most `concurrency` in flight, starting queued tasks in call order.
 * A rejected task frees its slot and rejects only its own caller.
 */
export function createLimit(concurrency: number): Limit {
  const queue = new OpenCodeReadQueue(concurrency, Number.POSITIVE_INFINITY);
  return (task) => queue.run(never, async () => task());
}
