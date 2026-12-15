import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { createCleanup } from "./cleanup";
import { pluginService, shutdownPluginService } from "./service";
import { scopedPromise } from "./promise";

test("all shutdown callers join pending cleanup and every release runs despite failure", async () => {
  const service = createCleanup();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: number[] = [];
  const failure = new Error("Release failed");
  service.add(() => {
    calls.push(1);
  });
  service.add(async () => {
    calls.push(2);
    started.resolve();
    await release.promise;
    throw failure;
  });
  const first = service.close();
  await started.promise;
  const second = service.close();
  expect(second).toBe(first);
  expect(service.closed).toBe(true);
  expect(() => service.add(() => {})).toThrow("closed");
  expect(() => service.fork(Effect.void)).toThrow("closed");
  expect(calls).toEqual([2]);
  release.resolve();
  await expect(first).rejects.toMatchObject({ errors: [failure] });
  await expect(second).rejects.toMatchObject({ errors: [failure] });
  expect(calls).toEqual([2, 1]);
});

test("caller cancellation interrupts its scoped operation before shutdown", async () => {
  const scope = createCleanup();
  const started = Promise.withResolvers<AbortSignal>();
  const abort = new AbortController();
  const pending = scope.run(
    Effect.tryPromise({
      try: (signal) => {
        started.resolve(signal);
        return new Promise<void>(() => {});
      },
      catch: (error) => error,
    }),
    abort.signal,
  );
  const outcome = pending.catch(() => "canceled");
  const signal = await started.promise;
  abort.abort();
  expect(await outcome).toBe("canceled");
  expect(signal.aborted).toBe(true);
  await scope.close();
});

test("the process service remains stopped after explicit shutdown", async () => {
  const service = pluginService();
  await shutdownPluginService();
  expect(pluginService()).toBe(service);
  expect(pluginService().closed).toBe(true);
  expect(() => pluginService().fork(Effect.void)).toThrow("closed");
  await shutdownPluginService();
});

test("worker cleanup failure is retained and does not skip a sibling release", async () => {
  const scope = createCleanup();
  const started = Promise.withResolvers<void>();
  const failure = new Error("Worker cleanup failed");
  let released = false;
  scope.add(() => {
    released = true;
  });
  scope.fork(
    Effect.sync(() => started.resolve()).pipe(
      Effect.andThen(Effect.never),
      Effect.ensuring(Effect.die(failure)),
    ),
  );
  await started.promise;
  await expect(scope.close()).rejects.toMatchObject({ errors: [failure] });
  expect(released).toBe(true);
});

test("raw Effect finalizer failure and callback failure are both retained", async () => {
  const scope = createCleanup();
  const callbackFailure = new Error("Callback cleanup failed");
  const effectFailure = new Error("Effect cleanup failed");
  scope.add(() => {
    throw callbackFailure;
  });
  scope.add(Effect.die(effectFailure));
  await expect(scope.close()).rejects.toMatchObject({
    errors: expect.arrayContaining([callbackFailure, effectFailure]),
  });
});

test("process shutdown interrupts all child scopes before joining either one", async () => {
  const scope = createCleanup();
  const children = [scope.child(), scope.child()];
  const started = children.map(() => Promise.withResolvers<void>());
  const canceled = children.map(() => Promise.withResolvers<void>());
  for (const [index, child] of children.entries()) {
    child.fork(
      Effect.sync(() => started[index].resolve()).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(
          Effect.sync(() => canceled[index].resolve()).pipe(
            Effect.andThen(Effect.promise(() => canceled[1 - index].promise)),
          ),
        ),
      ),
    );
  }
  await Promise.all(started.map((gate) => gate.promise));
  const closing = scope.close();
  try {
    expect(children.every((child) => child.closed)).toBe(true);
    expect(() => children[0].fork(Effect.void)).toThrow("closed");
    expect(
      await Promise.race([closing.then(() => "closed"), Bun.sleep(100).then(() => "deadlocked")]),
    ).toBe("closed");
  } finally {
    for (const gate of canceled) gate.resolve();
    await closing;
  }
});

test("completed background defects are retained while handled operation failures are returned", async () => {
  const scope = createCleanup();
  const failure = new Error("Handled operation failure");
  await expect(scope.run(Effect.fail(failure))).rejects.toBe(failure);
  const defect = new Error("Completed background defect");
  await Effect.runPromise(Fiber.await(scope.fork(Effect.die(defect))));
  await expect(scope.close()).rejects.toMatchObject({ errors: [defect] });
});

test("an already canceled caller cannot start a scoped mutation", async () => {
  const scope = createCleanup();
  const abort = new AbortController();
  abort.abort();
  let entered = false;
  await expect(
    scope.run(
      Effect.sync(() => {
        entered = true;
      }),
      abort.signal,
    ),
  ).rejects.toBe(abort.signal.reason);
  await scope.close();
  expect(entered).toBe(false);
});

test("joining another owned Promise does not turn ordinary shutdown into a cleanup failure", async () => {
  const owner = createCleanup();
  const child = owner.child();
  const childStarted = Promise.withResolvers<void>();
  const parentStarted = Promise.withResolvers<void>();
  const running = child.run(
    scopedPromise(async (signal) => {
      childStarted.resolve();
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      signal.throwIfAborted();
    }),
  );
  const outcome = running.catch((error: unknown) => error);
  owner.fork(
    scopedPromise(async () => {
      parentStarted.resolve();
      await running;
    }),
  );
  await Promise.all([childStarted.promise, parentStarted.promise]);
  await owner.close();
  expect(await outcome).toMatchObject({ name: "AbortError" });
});

test("failed setup retains its error and cleanup failure without skipping other resources", async () => {
  const owner = createCleanup();
  const error = new Error("setup failed");
  const cleanupError = new Error("release failed");
  let released = false;
  owner.add(() => {
    released = true;
  });
  owner.add(() => {
    throw cleanupError;
  });
  const failedClose = owner.close().catch((failure: unknown) => failure);
  const failure = await owner
    .closeOnFailure(error, "Setup and cleanup failed")
    .catch((caught: unknown) => caught);
  expect(failure).toBeInstanceOf(AggregateError);
  expect(failure).toMatchObject({
    message: "Setup and cleanup failed",
    errors: [error, await failedClose],
    cause: await failedClose,
  });
  expect(released).toBe(true);
});
