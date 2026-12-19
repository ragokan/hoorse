import { afterEach, expect, spyOn, test, vi } from "bun:test";
import { waitFor } from "../../test-utils/bun";
import { makeClient, NativeConnectionError, NativeTransportError } from "./own-service";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function peer(options: { signal?: AbortSignal; types?: readonly string[] } = {}) {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | undefined;
  let canceled = false;
  let reads = 0;
  const reading = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        source = controller;
      },
      pull() {
        reads += 1;
        reading.resolve();
      },
      cancel() {
        canceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (_input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const events = makeClient({ url: "http://native-events.invalid" }).event.subscribe(options);
  const stream = events[Symbol.asyncIterator]();
  return {
    stream,
    reading: reading.promise,
    fetch,
    get reads() {
      return reads;
    },
    get signal() {
      return signal;
    },
    get canceled() {
      return canceled;
    },
    get locked() {
      return body.locked;
    },
    send(chunk: string) {
      source.enqueue(new TextEncoder().encode(chunk));
    },
    end() {
      source.close();
    },
    fail(error: unknown) {
      source.error(error);
    },
    async close() {
      source.error(new Error("Fixture disposed"));
      await stream.return?.();
    },
  };
}

test("a native event stream stalled before its first frame aborts after 45 seconds without reconnecting", async () => {
  vi.useFakeTimers();
  const fixture = peer();
  const next = fixture.stream.next().catch((error: unknown) => ({ error }));
  try {
    await fixture.reading;
    vi.advanceTimersByTime(44_999);
    expect(fixture.signal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    await waitFor(() => expect(fixture.signal?.aborted).toBe(true));
    expect(await next).toMatchObject({ error: expect.any(NativeConnectionError) });
    expect(fixture.canceled).toBe(true);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await fixture.close();
  }
});

test("comment heartbeat chunks keep native events alive without being yielded", async () => {
  vi.useFakeTimers();
  const fixture = peer({ types: ["probe.changed"] });
  // The envelope reaches callers as sent, durable fields included.
  const ready = {
    id: "evt_original",
    created: 1234,
    type: "server.connected",
    durable: { aggregateID: "session:original", seq: 7, version: 1 },
    metadata: { original: true },
    data: {},
  };
  try {
    const first = fixture.stream.next();
    await fixture.reading;
    fixture.send(`data: ${JSON.stringify(ready)}\r\n\r\n`);
    expect(await first).toEqual({ done: false, value: ready });
    const input = fixture.fetch.mock.calls[0][0];
    expect(
      new URL(input instanceof Request ? input.url : input).searchParams.getAll("types"),
    ).toEqual(["probe.changed"]);

    let settled = false;
    const next = fixture.stream.next().then(
      (value) => {
        settled = true;
        return { value };
      },
      (error: unknown) => {
        settled = true;
        return { error };
      },
    );
    await waitFor(() => expect(fixture.reads).toBe(2));
    // No complete frame arrives for a full minute, but every heartbeat chunk is activity.
    for (const [index, chunk] of [": heart", "beat", "\r\n", "\r\n"].entries()) {
      vi.advanceTimersByTime(15_000);
      fixture.send(chunk);
      await waitFor(() => expect(fixture.reads).toBe(index + 3));
      expect(fixture.signal?.aborted).toBe(false);
      expect(settled).toBe(false);
    }

    vi.advanceTimersByTime(44_999);
    expect(fixture.signal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await next).toMatchObject({ error: expect.any(NativeConnectionError) });
    expect(fixture.signal?.aborted).toBe(true);
    expect(fixture.canceled).toBe(true);
    expect(fixture.locked).toBe(false);
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await fixture.close();
  }
});

test("a native event beyond the 16 MiB SDK bound ends the stream as a transport failure", async () => {
  const fixture = peer();
  try {
    const next = fixture.stream.next().catch((error: unknown) => ({ error }));
    await fixture.reading;
    fixture.send(`data: ${"x".repeat(16 * 1024 * 1024 + 1)}\n\n`);
    const result = await next;
    if (!("error" in result)) throw new Error("Expected a transport failure");
    const { error } = result;
    expect(error).toBeInstanceOf(NativeTransportError);
    expect(error).toHaveProperty("message", "Native event exceeds the 16 MiB SDK limit");
    expect(fixture.canceled).toBe(true);
    expect(fixture.locked).toBe(false);
  } finally {
    await fixture.close();
  }
});

test("native event EOF clears the deadline and releases its reader", async () => {
  vi.useFakeTimers();
  const fixture = peer();
  try {
    const next = fixture.stream.next();
    await fixture.reading;
    fixture.end();
    expect(await next).toEqual({ done: true, value: undefined });
    expect(fixture.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await fixture.close();
  }
});

test("returning a native event iterator cancels the request and releases its reader", async () => {
  vi.useFakeTimers();
  const fixture = peer();
  try {
    const next = fixture.stream.next();
    await fixture.reading;
    fixture.send('data: {"type":"server.connected","data":{}}\n\n');
    expect(await next).toMatchObject({ done: false, value: { type: "server.connected" } });
    await fixture.stream.return?.();
    expect(fixture.signal?.aborted).toBe(true);
    expect(fixture.canceled).toBe(true);
    expect(fixture.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await fixture.close();
  }
});

test("a caller abort keeps its own reason rather than becoming an idle timeout", async () => {
  vi.useFakeTimers();
  const caller = new AbortController();
  const fixture = peer({ signal: caller.signal });
  const reason = new Error("Caller left");
  const next = fixture.stream.next().catch((error: unknown) => error);
  try {
    await fixture.reading;
    caller.abort(reason);
    // Fetch rejects outstanding body reads when its request signal is aborted.
    fixture.fail(fixture.signal?.reason);
    expect(await next).toBe(reason);
    expect(fixture.signal?.reason).toBe(reason);
    expect(fixture.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await fixture.close();
  }
});

test.each(["idle deadline", "caller cancellation"] as const)(
  "a native event opening stalled before headers ends on %s without reconnecting",
  async (ending) => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const reason = new Error("Caller left before headers");
    const opening = Promise.withResolvers<AbortSignal>();
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (_input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal) throw new Error("Expected an abortable event request");
            opening.resolve(signal);
            const abort = () => reject(signal.reason);
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          }),
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    const events = makeClient({ url: "http://native-events.invalid" }).event.subscribe({
      signal: caller.signal,
    });
    const stream = events[Symbol.asyncIterator]();
    const next = stream.next().catch((error: unknown) => error);
    try {
      const signal = await opening.promise;
      vi.advanceTimersByTime(44_999);
      expect(signal.aborted).toBe(false);
      if (ending === "idle deadline") vi.advanceTimersByTime(1);
      else caller.abort(reason);
      await waitFor(() => expect(signal.aborted).toBe(true));
      if (ending === "idle deadline") expect(await next).toBeInstanceOf(NativeConnectionError);
      else {
        expect(await next).toBe(reason);
        expect(signal.reason).toBe(reason);
      }
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      caller.abort(new Error("Fixture disposed"));
      await next;
      await stream.return?.();
    }
  },
);
