import { expect, test } from "bun:test";
import { sharedEvents, sharedEventStreams, SharedEventStreamError } from "./event-hub";
import type { NativeEvent } from "./own-service";

/** A native stream the test drives: one per `open`, with its own abort signal. */
function source() {
  const opened: {
    signal: AbortSignal;
    push(event: NativeEvent): void;
    fail(error: unknown): void;
  }[] = [];
  return {
    opened,
    open(signal: AbortSignal): AsyncIterable<NativeEvent> {
      const queue: NativeEvent[] = [];
      let wake: (() => void) | undefined;
      let failure: { error: unknown } | undefined;
      opened.push({
        signal,
        push(event) {
          queue.push(event);
          wake?.();
        },
        fail(error) {
          failure = { error };
          wake?.();
        },
      });
      signal.addEventListener("abort", () => wake?.(), { once: true });
      return (async function* () {
        for (;;) {
          signal.throwIfAborted();
          const event = queue.shift();
          if (event) yield event;
          else if (failure) throw failure.error;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      })();
    },
  };
}

const connected: NativeEvent = { type: "server.connected", data: {} };
const created = (sessionID: string): NativeEvent => ({
  type: "session.created",
  data: { sessionID },
});

async function take(iterator: AsyncIterator<NativeEvent>) {
  const next = await iterator.next();
  if (next.done) throw new Error("Stream ended");
  return next.value;
}

test("subscribers share one native stream; a late joiner gets its own connected frame", async () => {
  const native = source();
  const first = new AbortController();
  const second = new AbortController();
  const a = sharedEvents("share", (signal) => native.open(signal), first.signal)[
    Symbol.asyncIterator
  ]();
  const pendingA = take(a);
  await Bun.sleep(0);
  expect(native.opened).toHaveLength(1);
  native.opened[0]!.push(connected);
  expect(await pendingA).toEqual(connected);
  const b = sharedEvents("share", (signal) => native.open(signal), second.signal)[
    Symbol.asyncIterator
  ]();
  expect(await take(b)).toEqual({ type: "server.connected", data: {} });
  native.opened[0]!.push(created("ses_1"));
  expect(await take(a)).toEqual(created("ses_1"));
  expect(await take(b)).toEqual(created("ses_1"));
  expect(native.opened).toHaveLength(1);
  expect(sharedEventStreams()).toEqual([{ key: "share", connected: true, subscribers: 2 }]);

  first.abort();
  await expect(take(a)).rejects.toThrow();
  expect(native.opened[0]!.signal.aborted).toBe(false);
  second.abort();
  await expect(take(b)).rejects.toThrow();
  // The last subscriber to leave closes the native stream.
  expect(native.opened[0]!.signal.aborted).toBe(true);
  expect(sharedEventStreams()).toEqual([]);
});

test("one failure ends every subscriber and is reported once; the next subscriber reopens", async () => {
  const native = source();
  const closed: SharedEventStreamError[] = [];
  const hooks = { closed: (error: SharedEventStreamError) => void closed.push(error) };
  const subscribers = [new AbortController(), new AbortController(), new AbortController()].map(
    (controller) =>
      sharedEvents("fail", (signal) => native.open(signal), controller.signal, hooks)[
        Symbol.asyncIterator
      ](),
  );
  const first = subscribers.map(take);
  await Bun.sleep(0);
  native.opened[0]!.push(connected);
  await Promise.all(first);
  native.opened[0]!.fail(new Error("socket closed"));
  for (const subscriber of subscribers) {
    const error = await take(subscriber).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SharedEventStreamError);
    expect((error as SharedEventStreamError).connected).toBe(true);
  }
  await Bun.sleep(0);
  expect(closed).toHaveLength(1);
  const again = sharedEvents("fail", (signal) => native.open(signal), new AbortController().signal)[
    Symbol.asyncIterator
  ]();
  const reconnected = take(again);
  await Bun.sleep(0);
  expect(native.opened).toHaveLength(2);
  native.opened[1]!.push(connected);
  expect(await reconnected).toEqual(connected);
  await again.return?.(undefined);
  expect(native.opened[1]!.signal.aborted).toBe(true);
});

test("an open that never connects ends at the connect bound as a failure that never connected", async () => {
  const native = source();
  const closed: SharedEventStreamError[] = [];
  const iterator = sharedEvents(
    "silent",
    (signal) => native.open(signal),
    new AbortController().signal,
    {
      connectTimeoutMs: 20,
      closed: (error) => void closed.push(error),
    },
  )[Symbol.asyncIterator]();
  const error = await take(iterator).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(SharedEventStreamError);
  expect((error as SharedEventStreamError).connected).toBe(false);
  expect((error as SharedEventStreamError).cause).toMatchObject({ name: "TimeoutError" });
  await Bun.sleep(0);
  expect(closed).toHaveLength(1);
  expect(native.opened[0]!.signal.aborted).toBe(true);
});

test("a subscriber that stops reading is ended instead of buffering without bound", async () => {
  const native = source();
  const slow = sharedEvents(
    "backlog",
    (signal) => native.open(signal),
    new AbortController().signal,
  )[Symbol.asyncIterator]();
  const fast = sharedEvents(
    "backlog",
    (signal) => native.open(signal),
    new AbortController().signal,
  )[Symbol.asyncIterator]();
  const pending = [take(slow), take(fast)];
  await Bun.sleep(0);
  native.opened[0]!.push(connected);
  await Promise.all(pending);
  for (let index = 0; index < 5000; index++) native.opened[0]!.push(created(`ses_${index}`));
  // Drain the fast subscriber as events arrive; the slow one never reads.
  for (let index = 0; index < 5000; index++) await take(fast);
  let drained = 0;
  const error = await (async () => {
    for (;;) {
      await take(slow);
      drained++;
    }
  })().catch((cause: unknown) => cause);
  expect(drained).toBe(4096);
  expect(error).toBeInstanceOf(SharedEventStreamError);
  native.opened[0]!.push(created("after"));
  expect(await take(fast)).toEqual(created("after"));
  await fast.return?.(undefined);
});
