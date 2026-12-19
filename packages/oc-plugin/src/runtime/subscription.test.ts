import { expect, test } from "bun:test";
import { createCleanup } from "./cleanup";
import { serviceSubscription } from "./subscription";

test("shutdown joins held subscription preparation before admitting a stream", async () => {
  const owner = createCleanup();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let streams = 0;
  const starting = serviceSubscription(
    owner,
    async () => {
      streams++;
    },
    {
      label: "test",
      delay: 1000,
      prepare: async () => {
        entered.resolve();
        await release.promise;
      },
    },
  ).catch((error: unknown) => error);
  await entered.promise;
  const stopping = owner.close();
  try {
    expect(await Promise.race([stopping.then(() => true), Bun.sleep(100).then(() => false)])).toBe(
      false,
    );
    release.resolve();
    await stopping;
    expect(await starting).toMatchObject({ name: "AbortError" });
    expect(streams).toBe(0);
  } finally {
    release.resolve();
    await starting;
    await stopping;
  }
});

test("failed connection startup releases its child and the owner can retry", async () => {
  const owner = createCleanup();
  const failure = new Error("Initial connection failed");
  await expect(
    serviceSubscription(
      owner,
      async () => {
        throw failure;
      },
      { label: "test", delay: 1000 },
    ),
  ).rejects.toBe(failure);
  let cleaned = false;
  try {
    await serviceSubscription(
      owner,
      async (signal, connection) => {
        connection.ready();
        try {
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        } finally {
          cleaned = true;
        }
      },
      { label: "test", delay: 1000 },
    );
    await owner.close();
    expect(cleaned).toBe(true);
  } finally {
    await owner.close();
  }
});

test("successful reconciliation resets the retry delay after earlier failures", async () => {
  const owner = createCleanup();
  const observed = Promise.withResolvers<void>();
  const delays: number[] = [];
  let attempts = 0;
  try {
    await serviceSubscription(
      owner,
      async (signal, connection) => {
        connection.ready();
        if (delays.length === 4) {
          await waitForAbort(signal);
          return;
        }
        if (++attempts === 3) connection.reconciled();
        throw new Error("Stream ended");
      },
      {
        label: "retry test",
        delay: 1,
        nextDelay(delay) {
          delays.push(delay);
          if (delays.length === 4) observed.resolve();
          return delay * 2;
        },
      },
    );
    await observed.promise;
    expect(delays).toEqual([1, 2, 1, 2]);
  } finally {
    await owner.close();
  }
});

test("subscription failures emit one sanitized transition and a coalesced recovery, not a warning per retry", async () => {
  const owner = createCleanup();
  const recovered = Promise.withResolvers<void>();
  const diagnostics: unknown[] = [];
  let attempts = 0;
  try {
    await serviceSubscription(
      owner,
      async (signal, lifecycle) => {
        lifecycle.ready();
        if (++attempts <= 3)
          throw Object.assign(new Error("secret-in-stream-error"), { code: "ECONNRESET" });
        lifecycle.reconciled();
        recovered.resolve();
        await waitForAbort(signal);
      },
      {
        label: "test stream",
        delay: 1,
        diagnostic: (entry) => {
          diagnostics.push(entry);
        },
      },
    );
    await recovered.promise;
    expect(diagnostics).toEqual([
      { label: "test stream", state: "interrupted", reason: "ECONNRESET", attempts: 1 },
      { label: "test stream", state: "recovered", reason: "ECONNRESET", attempts: 3 },
    ]);
    expect(JSON.stringify(diagnostics)).not.toContain("secret-in-stream-error");
  } finally {
    await owner.close();
  }
});

async function waitForAbort(signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
  signal.throwIfAborted();
}
