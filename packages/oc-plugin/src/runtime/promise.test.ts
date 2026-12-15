import { expect, test } from "bun:test";
import { joined, scopedPromise } from "./promise";
import { createCleanup } from "./cleanup";

test("shutdown joins parallel foreign cleanup and retains failure after an earlier cancellation", async () => {
  const owner = createCleanup();
  const entered = Promise.withResolvers<void>();
  const cleanupEntered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const failure = new Error("second parallel read cleanup failed");
  let resourceReleased = false;
  owner.add(() => {
    resourceReleased = true;
  });
  owner.fork(
    scopedPromise(async (signal) => {
      const first = new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      const second = new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      }).then(async () => {
        cleanupEntered.resolve();
        try {
          await release.promise;
          throw failure;
        } finally {
          finished.resolve();
        }
      });
      entered.resolve();
      await joined([first, second], signal);
    }),
  );
  await entered.promise;
  const stopped = owner.close().catch((error: unknown) => error);
  try {
    await cleanupEntered.promise;
    expect(await Promise.race([stopped.then(() => true), Bun.sleep(25).then(() => false)])).toBe(
      false,
    );
    expect(resourceReleased).toBe(false);
    release.resolve();
    const error = await stopped;
    expect(error).toBeInstanceOf(AggregateError);
    const failures = (value: unknown): unknown[] =>
      value instanceof AggregateError ? value.errors.flatMap(failures) : [value];
    expect(failures(error)).toContain(failure);
    expect(resourceReleased).toBe(true);
  } finally {
    release.resolve();
    await finished.promise;
    await stopped;
  }
});
