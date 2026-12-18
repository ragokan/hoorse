import { afterEach, expect, test } from "bun:test";
import { processLoopRunning, startProcessLoop, stopProcessLoop, unrefSleep } from "./process-loop";

const argv = process.argv;
const key = Symbol.for("opencode-improved.test.process-loop");
const owner = ["bun", "opencode", "serve"];

afterEach(() => {
  process.argv = argv;
  stopProcessLoop(key);
});

/** A loop that records its starts and the context it sees, and ends when it is aborted. */
function loop() {
  const seen = { starts: 0, stopped: 0, current: [] as string[] };
  const run = (current: () => string, signal: AbortSignal) => {
    seen.starts++;
    seen.current.push(current());
    return new Promise<void>((done) =>
      signal.addEventListener(
        "abort",
        () => {
          seen.stopped++;
          done();
        },
        { once: true },
      ),
    );
  };
  return { seen, run };
}

const settle = () => new Promise<void>((done) => setTimeout(done, 20));

test("a service that does not own the process runs nothing", async () => {
  process.argv = ["bun", "opencode", "serve", "--stdio"];
  const { seen, run } = loop();
  const release = startProcessLoop(key, "a", run);
  await settle();
  expect(seen.starts).toBe(0);
  release();
});

test("two Locations hold one loop, which stops when the last of them releases it", async () => {
  process.argv = owner;
  const { seen, run } = loop();
  const releaseA = startProcessLoop(key, "a", run);
  const releaseB = startProcessLoop(key, "b", run);
  await settle();
  expect(seen.starts).toBe(1);
  releaseA();
  await settle();
  expect(seen.stopped).toBe(0);
  releaseB();
  await settle();
  expect(seen.stopped).toBe(1);
  // Released, it can start again.
  const again = startProcessLoop(key, "c", run);
  await settle();
  expect(seen.starts).toBe(2);
  again();
  await settle();
  expect(seen.stopped).toBe(2);
});

test("the loop reads the newest holder's context, and the one before it when that one leaves", async () => {
  process.argv = owner;
  let current!: () => string;
  const releaseA = startProcessLoop(key, "a", (now, signal) => {
    current = now;
    return new Promise<void>((done) =>
      signal.addEventListener("abort", () => done(), { once: true }),
    );
  });
  const releaseB = startProcessLoop(key, "b", () => Promise.resolve());
  await settle();
  expect(current()).toBe("b");
  releaseB();
  expect(current()).toBe("a");
  releaseA();
});

test("loops of different keys are independent", async () => {
  process.argv = owner;
  const one = loop();
  const two = loop();
  const releaseOne = startProcessLoop(key, "a", one.run);
  const releaseTwo = startProcessLoop(
    Symbol.for("opencode-improved.test.process-loop.other"),
    "b",
    two.run,
  );
  await settle();
  expect([one.seen.starts, two.seen.starts]).toEqual([1, 1]);
  releaseOne();
  await settle();
  expect([one.seen.stopped, two.seen.stopped]).toEqual([1, 0]);
  releaseTwo();
});

test("a loop that throws does not reach the caller", async () => {
  process.argv = owner;
  const release = startProcessLoop(key, "a", async () => {
    throw new Error("boom");
  });
  await settle();
  release();
});

test("unrefSleep ends early when its signal aborts, and at once when it already has", async () => {
  const controller = new AbortController();
  const started = performance.now();
  const sleeping = unrefSleep(60_000, controller.signal);
  controller.abort();
  await sleeping;
  await unrefSleep(60_000, controller.signal);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("an outliving loop keeps running after every Location has released it", async () => {
  process.argv = owner;
  const { seen, run } = loop();
  const releaseA = startProcessLoop(key, "a", run, { outlive: true });
  const releaseB = startProcessLoop(key, "b", run, { outlive: true });
  await settle();
  expect(seen.starts).toBe(1);
  releaseA();
  releaseB();
  await settle();
  expect(seen.stopped).toBe(0);
  expect(processLoopRunning(key)).toBe(true);
  stopProcessLoop(key);
  await settle();
  expect(seen.stopped).toBe(1);
  expect(processLoopRunning(key)).toBe(false);
});

test("an outliving loop uses the newest context, and stays on it when that Location unloads", async () => {
  process.argv = owner;
  let current!: () => string;
  startProcessLoop(
    key,
    "a",
    (now, signal) => {
      current = now;
      return new Promise<void>((done) =>
        signal.addEventListener("abort", () => done(), { once: true }),
      );
    },
    { outlive: true },
  );
  startProcessLoop(key, "b", () => Promise.resolve(), { outlive: true })();
  await settle();
  expect(current()).toBe("b");
});
