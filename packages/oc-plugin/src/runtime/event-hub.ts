import { Effect } from "effect";
import type { NativeEvent } from "./own-service";

/**
 * One native event stream per endpoint and type set, shared by every subscriber in the process.
 *
 * Bun caps a process at 256 in-flight fetches (`BUN_CONFIG_MAX_HTTP_REQUESTS`) and queues the
 * rest, and an open event stream holds its slot. A stream per watched child let a busy host take
 * every slot: then nothing in OpenCode's process could fetch, the plugin's own-service reads
 * included, until a restart. Sharing keeps the cost at one slot per endpoint.
 *
 * A subscriber that joins a connected stream first receives a `server.connected` frame of its own,
 * so it treats the join like a new native subscription: everything after it is observed. When the
 * stream fails or ends, every subscriber ends with the same `SharedEventStreamError`; the next
 * subscriber opens a new stream. The last subscriber to leave closes it.
 */
export class SharedEventStreamError extends Error {
  constructor(
    cause: unknown,
    /** The stream had connected before it ended; an open that never connected is false. */
    readonly connected: boolean,
    /** The stream ended without an error. */
    readonly ended = false,
  ) {
    super(ended ? "Shared native event stream ended" : "Shared native event stream failed", {
      cause,
    });
    this.name = "SharedEventStreamError";
  }
}

interface SharedStreamHooks {
  /** Close an open that has not delivered `server.connected` by then; native sends it first. */
  connectTimeoutMs?: number;
  /** The shared stream received `server.connected`. */
  connected?(): Promise<void> | void;
  /** The shared stream failed or ended; once per stream, not per subscriber. */
  closed?(error: SharedEventStreamError): Promise<void> | void;
}

/** A subscriber that stops reading cannot hold an unbounded backlog; it resubscribes instead. */
const MAX_QUEUED = 4096;

interface Subscriber {
  queue: NativeEvent[];
  done?: { error: unknown };
  wake?: () => void;
}

interface Run {
  controller: AbortController;
  subscribers: Set<Subscriber>;
  connected: boolean;
  /** The last subscriber left: closing is not a failure of the endpoint. */
  left: boolean;
}

class EventStreamConnectTimeoutError extends Error {
  constructor() {
    super("Native event stream did not connect in time");
    this.name = "TimeoutError";
  }
}

const sharedKey = Symbol.for("opencode-improved.event-hub.v1");
const globals = globalThis as typeof globalThis & { [sharedKey]?: Map<string, Run> };
// Every Location and hot reload shares the process's streams, like the locks do.
const runs = (globals[sharedKey] ??= new Map());

function deliver(key: string, subscriber: Subscriber, event: NativeEvent) {
  if (subscriber.done) return;
  if (subscriber.queue.length >= MAX_QUEUED) {
    // The subscriber drains what it has, resubscribes and rereads, so nothing is lost; but it is
    // ended as a shared failure that records no problem, so say once that it fell behind.
    Effect.runSync(
      Effect.logWarning({ code: "event_hub.backlog_overflow", key: key.split(":", 2).join(":") }),
    );
    subscriber.done = { error: new SharedEventStreamError(new Error("event_backlog"), true) };
  } else subscriber.queue.push(event);
  subscriber.wake?.();
}

function start(
  key: string,
  open: (signal: AbortSignal) => AsyncIterable<NativeEvent>,
  hooks: SharedStreamHooks | undefined,
): Run {
  const run: Run = {
    controller: new AbortController(),
    subscribers: new Set(),
    connected: false,
    left: false,
  };
  runs.set(key, run);
  const connectTimer =
    hooks?.connectTimeoutMs === undefined
      ? undefined
      : setTimeout(
          () => run.controller.abort(new EventStreamConnectTimeoutError()),
          hooks.connectTimeoutMs,
        );
  void (async () => {
    let closed: SharedEventStreamError;
    try {
      for await (const event of open(run.controller.signal)) {
        if (event.type === "server.connected") {
          if (run.connected) continue;
          run.connected = true;
          clearTimeout(connectTimer);
          await hooks?.connected?.();
        }
        for (const subscriber of run.subscribers) deliver(key, subscriber, event);
      }
      closed = new SharedEventStreamError(undefined, run.connected, true);
    } catch (error) {
      const reason = run.controller.signal.reason;
      closed = new SharedEventStreamError(
        reason instanceof EventStreamConnectTimeoutError ? reason : error,
        run.connected,
      );
    } finally {
      clearTimeout(connectTimer);
    }
    if (runs.get(key) === run) runs.delete(key);
    for (const subscriber of run.subscribers) {
      subscriber.done ??= { error: closed };
      subscriber.wake?.();
    }
    run.subscribers.clear();
    if (!run.left) await hooks?.closed?.(closed);
  })().catch(() => {
    // Hooks only record diagnostics; their own failures must not become unhandled rejections.
  });
  return run;
}

export async function* sharedEvents(
  key: string,
  open: (signal: AbortSignal) => AsyncIterable<NativeEvent>,
  signal: AbortSignal,
  hooks?: SharedStreamHooks,
): AsyncGenerator<NativeEvent> {
  signal.throwIfAborted();
  const run = runs.get(key) ?? start(key, open, hooks);
  const subscriber: Subscriber = { queue: [] };
  run.subscribers.add(subscriber);
  if (run.connected) subscriber.queue.push({ type: "server.connected", data: {} });
  const leave = () => subscriber.wake?.();
  signal.addEventListener("abort", leave, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const event = subscriber.queue.shift();
      if (event !== undefined) {
        yield event;
        continue;
      }
      if (subscriber.done) throw subscriber.done.error;
      await new Promise<void>((resolve) => {
        subscriber.wake = resolve;
      });
      subscriber.wake = undefined;
    }
  } finally {
    signal.removeEventListener("abort", leave);
    run.subscribers.delete(subscriber);
    if (run.subscribers.size === 0 && runs.get(key) === run) {
      runs.delete(key);
      run.left = true;
      run.controller.abort();
    }
  }
}

/** Open shared streams, for tests and diagnostics. */
export function sharedEventStreams() {
  return [...runs].map(([key, run]) => ({
    key,
    connected: run.connected,
    subscribers: run.subscribers.size,
  }));
}
