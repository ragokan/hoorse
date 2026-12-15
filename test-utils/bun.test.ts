import { afterEach, expect, test, vi } from "bun:test";
import { setImmediate } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { advanceTimersByTimeAsync, waitFor } from "./bun";

afterEach(() => vi.useRealTimers());

test("waitFor retries on real event-loop turns while timers are frozen", async () => {
  vi.useFakeTimers();
  let ready = false;
  void setImmediate().then(() => {
    ready = true;
    return ready;
  });
  await waitFor(() => expect(ready).toBe(true));
});

test("waitFor bounds fake-clock retries and retains the assertion failure", async () => {
  vi.useFakeTimers();
  const error = await waitFor(
    () => {
      throw new Error("still waiting");
    },
    { maxTurns: 3 },
  ).catch((reason) => reason);
  expect(error.message).toContain("3 event-loop turns");
  expect(error.cause.message).toBe("still waiting");
});

// Measure outside the fake-timer process. BSD date does not support GNU's %N.
function realClockMs(): number {
  return Number(
    Bun.spawnSync([process.execPath, "-e", "console.log(Date.now())"]).stdout.toString().trim(),
  );
}

test("waitFor gives real work time to finish while timers are frozen", async () => {
  vi.useFakeTimers();
  // A child that exits after 0.8 s stands in for real I/O that a loaded machine finishes late.
  // Spinning on setImmediate alone runs out of turns first.
  const child = Bun.spawn(["sleep", "0.8"]);
  let exited = false;
  void child.exited.then(() => {
    exited = true;
    return exited;
  });
  await waitFor(() => expect(exited).toBe(true), { timeout: 5_000 });
}, 15_000);

test("waitFor still gives up quickly under frozen timers when nothing ever succeeds", async () => {
  vi.useFakeTimers();
  const startedAt = realClockMs();
  const error = await waitFor(() => {
    throw new Error("never");
  }).catch((reason) => reason);
  const elapsedMs = realClockMs() - startedAt;
  expect(error.message).toContain("1000 ms with fake timers");
  expect(error.cause.message).toBe("never");
  expect(elapsedMs).toBeGreaterThanOrEqual(1_000);
  expect(elapsedMs).toBeLessThan(4_000);
});

test("timer advancement interleaves asynchronous timer chains", async () => {
  vi.useFakeTimers();
  const events: number[] = [];
  setTimeout(async () => {
    events.push(1);
    await setImmediate();
    setTimeout(() => events.push(2), 5);
  }, 5);
  await advanceTimersByTimeAsync(9);
  expect(events).toEqual([1]);
  await advanceTimersByTimeAsync(1);
  expect(events).toEqual([1, 2]);
});

test("zero-time advancement flushes timers already due", async () => {
  vi.useFakeTimers();
  let called = false;
  setTimeout(() => {
    called = true;
  }, 0);
  await advanceTimersByTimeAsync(0);
  expect(called).toBe(true);
});

test("waitFor retries asynchronous assertions until they succeed", async () => {
  let attempts = 0;
  await waitFor(async () => {
    await setImmediate();
    attempts++;
    expect(attempts).toBe(3);
  });
  expect(attempts).toBe(3);
});

test("waitFor caps the retry interval at the deadline and reports the last failure", async () => {
  let attempts = 0;
  let lastFailure: Error | undefined;
  const started = performance.now();
  const error = await waitFor(
    () => {
      lastFailure = new Error(`attempt ${++attempts}`);
      throw lastFailure;
    },
    { timeout: 10, interval: 10_000 },
  ).catch((reason) => reason);
  expect(attempts).toBeGreaterThan(0);
  expect(error).toBe(lastFailure);
  expect(performance.now() - started).toBeLessThan(2000);
}, 15_000);

test("waitFor allows Worker messages to arrive between retries", async () => {
  const worker = new Worker("require('node:worker_threads').parentPort.postMessage('ready')", {
    eval: true,
  });
  let message: unknown;
  worker.on("message", (value) => {
    message = value;
  });
  try {
    await waitFor(() => expect(message).toBe("ready"));
  } finally {
    await worker.terminate();
  }
});
