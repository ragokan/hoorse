import { expect, test } from "bun:test";
import { locked, tryLocked } from "./locks";

test("a canceled waiter leaves its storage lock without entering the mutation", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = locked("test/cancel", () => {
    started.resolve();
    return release.promise;
  });
  await started.promise;
  const abort = new AbortController();
  let entered = false;
  const queued = locked(
    "test/cancel",
    async () => {
      entered = true;
    },
    abort.signal,
  );
  const outcome = queued.then(
    () => "entered",
    () => "canceled",
  );
  abort.abort();
  try {
    expect(await Promise.race([outcome, Bun.sleep(100).then(() => "still waiting")])).toBe(
      "canceled",
    );
  } finally {
    release.resolve();
    await held;
    await outcome;
  }
  expect(entered).toBe(false);
  expect(await locked("test/cancel", async () => "fresh mutation")).toBe("fresh mutation");
});

test("canceling an admitted mutation retains exclusion until its Promise settles", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const abort = new AbortController();
  let signal: AbortSignal | undefined;
  const holding = locked(
    "test/admitted-cancel",
    async (current) => {
      signal = current;
      started.resolve();
      await release.promise;
    },
    abort.signal,
  ).catch(() => {});
  await started.promise;
  abort.abort();
  const queued = locked("test/admitted-cancel", async () => {
    entered.resolve();
  });
  try {
    expect(
      await Promise.race([
        entered.promise.then(() => "overlapping mutation"),
        Bun.sleep(100).then(() => "still held"),
      ]),
    ).toBe("still held");
    expect(signal?.aborted).toBe(true);
  } finally {
    release.resolve();
    await holding;
    await queued;
  }
});

test("queued cancellation retains its caller's reason", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holding = locked("test/reason", async () => {
    started.resolve();
    await release.promise;
  });
  await started.promise;
  const abort = new AbortController();
  const reason = new Error("Caller stopped waiting");
  const queued = locked("test/reason", async () => {}, abort.signal);
  const outcome = queued.catch((error: unknown) => error);
  abort.abort(reason);
  try {
    expect(await outcome).toBe(reason);
  } finally {
    release.resolve();
    await holding;
  }
});

test("an admitted mutation's failure remains observable after cancellation", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const abort = new AbortController();
  const failure = new Error("Write cleanup failed");
  const holding = locked(
    "test/late-failure",
    async () => {
      started.resolve();
      await release.promise;
      throw failure;
    },
    abort.signal,
  ).catch((error: unknown) => error);
  await started.promise;
  abort.abort();
  release.resolve();
  expect(await holding).toBe(failure);
  expect(await locked("test/late-failure", async () => "released")).toBe("released");
});

test("maintenance skips a held lock without queueing, then can acquire it after release", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holding = locked("test/maintenance", async () => {
    started.resolve();
    await release.promise;
  });
  await started.promise;
  let entered = false;
  try {
    expect(
      await tryLocked("test/maintenance", async () => {
        entered = true;
      }),
    ).toBeUndefined();
    expect(entered).toBe(false);
  } finally {
    release.resolve();
    await holding;
  }
  expect(await tryLocked("test/maintenance", async () => undefined)).toEqual({ value: undefined });
  expect(entered).toBe(false);
});

test("a maintenance reservation excludes simultaneous callers and preserves failure release", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const failure = new Error("Maintenance failed");
  const holding = tryLocked("test/maintenance-reservation", async () => {
    started.resolve();
    await release.promise;
    throw failure;
  });
  const outcome = holding.catch((error: unknown) => error);
  expect(await tryLocked("test/maintenance-reservation", async () => "overlap")).toBeUndefined();
  await started.promise;
  release.resolve();
  expect(await outcome).toBe(failure);
  expect(await locked("test/maintenance-reservation", async () => "released")).toBe("released");
});

test("an aborted maintenance caller retains its reason and never enters", async () => {
  const abort = new AbortController();
  const reason = new Error("Maintenance canceled");
  abort.abort(reason);
  let entered = false;
  await expect(
    tryLocked(
      "test/maintenance-abort",
      async () => {
        entered = true;
      },
      abort.signal,
    ),
  ).rejects.toBe(reason);
  expect(entered).toBe(false);
  expect(await tryLocked("test/maintenance-abort", async () => 42)).toEqual({ value: 42 });
});

test("cancellation during nested maintenance acquisition releases earlier reservations", async () => {
  const started = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  const abort = new AbortController();
  const reason = new Error("Tree maintenance canceled");
  let innerEntered = false;
  const holding = tryLocked(
    "test/maintenance-tree/root",
    async () => {
      started.resolve();
      await proceed.promise;
      return tryLocked(
        "test/maintenance-tree/child",
        async () => {
          innerEntered = true;
        },
        abort.signal,
      );
    },
    abort.signal,
  );
  const outcome = holding.catch((error: unknown) => error);
  await started.promise;
  try {
    abort.abort(reason);
    expect(await tryLocked("test/maintenance-tree/root", async () => "overlap")).toBeUndefined();
  } finally {
    proceed.resolve();
  }
  expect(await outcome).toBe(reason);
  expect(innerEntered).toBe(false);
  expect(await tryLocked("test/maintenance-tree/root", async () => "released")).toEqual({
    value: "released",
  });
  expect(await tryLocked("test/maintenance-tree/child", async () => "released")).toEqual({
    value: "released",
  });
});
