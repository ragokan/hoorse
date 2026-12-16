import { expect, test } from "bun:test";
import { awaitLocationPlugins, type ActivationClock } from "./activation";
import { makeClient } from "./own-service";
import { waitFor } from "../../test-utils/bun";

const UNRELATED = { data: [{ id: "other-plugin", state: { status: "active" } }] };
const READY = { data: [{ id: "opencode-improved", state: { status: "active" } }] };

// A peer whose readiness answer the test scripts; it records every request it sees.
function peer(ready: (request: Request) => Response | Promise<Response>) {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(request) {
      const url = new URL(request.url);
      seen.push(`${request.method} ${url.pathname}`);
      if (url.pathname === "/api/plugin") return ready(request);
      return Response.json({ output: { sent: true } });
    },
  });
  return { server, seen, base: new URL(server.url.href) };
}

const call = (url: string) =>
  makeClient({ url, activation: { waitMs: 200 } }).rpc.call({
    rpcID: "opencode-improved",
    method: "probe",
    input: {},
    location: { directory: "/project" },
  });

function controlledClock(registered: (due: number) => void) {
  let now = 0;
  let closed = false;
  const sleepers = new Set<{ due: number; wake(): void; cancel(reason: unknown): void }>();
  return {
    now: () => now,
    sleep(ms: number, signal: AbortSignal) {
      if (signal.aborted) return Promise.reject(signal.reason);
      if (closed) return Promise.reject(new Error("Controlled clock closed"));
      const sleeping = Promise.withResolvers<void>();
      const clear = () => {
        sleepers.delete(sleeper);
        signal.removeEventListener("abort", abort);
      };
      const sleeper = {
        due: now + ms,
        wake() {
          clear();
          sleeping.resolve();
        },
        cancel(reason: unknown) {
          clear();
          sleeping.reject(reason);
        },
      };
      const abort = () => sleeper.cancel(signal.reason);
      sleepers.add(sleeper);
      signal.addEventListener("abort", abort, { once: true });
      registered(sleeper.due);
      return sleeping.promise;
    },
    advance(to: number) {
      if (to < now) throw new Error("Cannot move the controlled clock backwards");
      now = to;
      for (const sleeper of sleepers) if (sleeper.due <= now) sleeper.wake();
    },
    pending: () => [...sleepers].map((sleeper) => sleeper.due),
    close() {
      closed = true;
      for (const sleeper of sleepers) sleeper.cancel(new Error("Controlled clock closed"));
    },
  } satisfies ActivationClock & {
    advance(to: number): void;
    pending(): number[];
    close(): void;
  };
}

test("a wait that runs out throws a named error and the RPC is never sent", async () => {
  const fixture = peer(() => Response.json(UNRELATED));
  try {
    await expect(call(fixture.server.url.href)).rejects.toMatchObject({
      name: "LocationActivationTimeoutError",
      message: "OpenCode is still activating this folder's plugins. Try again in a moment.",
    });
    // Polled while the wait lasted, never the RPC.
    expect(new Set(fixture.seen)).toEqual(new Set(["GET /api/plugin"]));
  } finally {
    await fixture.server.stop(true);
  }
});

test("an anonymous import failure is terminal only for the known plugin source", async () => {
  const failed = (path: string) => ({
    data: [
      {
        source: { type: "local", path },
        state: { status: "failed", error: "Plugin failed to load", ref: "err_fixture" },
        features: { server: true },
      },
    ],
  });
  const local = new URL("../../", import.meta.url).pathname.replace(/\/$/, "");
  const requested = [
    local,
    "/home/peer/coding/hoorse-live/packages/oc-plugin",
    "/home/peer/coding/opencode-improved",
  ].map((path) => peer(() => Response.json(failed(path))));
  const unrelated = peer(() => Response.json(failed(`${local}/other`)));
  try {
    await expect(call(unrelated.server.url.href)).rejects.toMatchObject({
      name: "LocationActivationTimeoutError",
    });
    expect(new Set(unrelated.seen)).toEqual(new Set(["GET /api/plugin"]));
    for (const fixture of requested) {
      await expect(call(fixture.server.url.href)).resolves.toEqual({ output: { sent: true } });
      expect(fixture.seen).toEqual(["GET /api/plugin", "POST /api/rpc/opencode-improved/probe"]);
    }
  } finally {
    await Promise.all([...requested, unrelated].map((fixture) => fixture.server.stop(true)));
  }
});

test("an inventory body that stalls past the bound throws and the RPC is never sent", async () => {
  const fixture = peer(() => {
    // The headers arrive; the body never finishes.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":['));
      },
    });
    return new Response(body, { headers: { "content-type": "application/json" } });
  });
  try {
    await expect(call(fixture.server.url.href)).rejects.toMatchObject({
      name: "LocationActivationTimeoutError",
    });
    expect(fixture.seen).toEqual(["GET /api/plugin"]);
  } finally {
    await fixture.server.stop(true);
  }
});

test("readiness polls for one Location are paced and concurrent waiters share them", async () => {
  type Event =
    | { kind: "request"; folder: string; round: number }
    | { kind: "sleep"; due: number }
    | { kind: "finished"; name: string };
  const events: Event[] = [];
  const finished: string[] = [];
  let waiting: ReturnType<typeof Promise.withResolvers<Event>> | undefined;
  const emit = (event: Event) => {
    if (waiting) {
      waiting.resolve(event);
      waiting = undefined;
    } else events.push(event);
  };
  const unexpected = Promise.withResolvers<never>();
  unexpected.promise.catch(() => {});
  // A real deadline bounds a missing event; it never drives the virtual clock or ordering.
  const bounded = async <T>(pending: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<{ settled: false }>((resolve) => {
      timer = setTimeout(() => resolve({ settled: false }), 1_000);
    });
    try {
      const result = await Promise.race([
        pending.then((value) => ({ settled: true as const, value })),
        unexpected.promise,
        expired,
      ]);
      expect(result.settled).toBe(true);
      if (!result.settled) throw new Error("Activation test barrier did not settle");
      return result.value;
    } finally {
      clearTimeout(timer);
    }
  };
  const next = async () => {
    expect(finished).toEqual([]);
    const event = events.shift();
    const arrived = event
      ? Promise.resolve(event)
      : (waiting = Promise.withResolvers<Event>()).promise;
    const observed = await bounded(arrived);
    expect(finished).toEqual([]);
    return observed;
  };
  const clock = controlledClock((due) => emit({ kind: "sleep", due }));
  const asked = new Map<string, number[]>();
  const responses = new Map(
    ["/project", "default"].map((folder) => [
      folder,
      Array.from({ length: 3 }, () => Promise.withResolvers<Response>()),
    ]),
  );
  let allowedRound = 1;
  const fixture = peer((request) => {
    const folder = new URL(request.url).searchParams.get("location[directory]") ?? "default";
    const times = asked.get(folder) ?? [];
    // Observe arrival before any response gate; early/extra asks must not be hidden by it.
    times.push(clock.now());
    asked.set(folder, times);
    const round = times.length;
    const response = responses.get(folder)?.[round - 1];
    if (!response || round > allowedRound || clock.now() !== (round - 1) * 50) {
      unexpected.reject(
        new Error(`Unexpected readiness ask: ${folder}, round ${round}, at ${clock.now()}`),
      );
      return Response.json({ error: "Unexpected readiness ask" }, { status: 500 });
    }
    emit({ kind: "request", folder, round });
    return response.promise;
  });
  const pending: Promise<void>[] = [];
  const track = (name: string, waiter: Promise<void>) => {
    pending.push(waiter);
    void waiter.then(
      () => {
        finished.push(name);
        return emit({ kind: "finished", name });
      },
      (error) => {
        finished.push(name);
        return unexpected.reject(error);
      },
    );
  };
  const arrivals = async (round: number) => {
    const folders = new Set<string>();
    for (let index = 0; index < 2; index++) {
      const event = await next();
      expect(event.kind).toBe("request");
      if (event.kind !== "request") throw new Error("Expected a readiness request");
      expect(event.round).toBe(round);
      folders.add(event.folder);
    }
    expect(folders).toEqual(new Set(["/project", "default"]));
    expect(fixture.seen).toHaveLength(round * 2);
  };
  const release = (folder: string, round: number, success = false) => {
    const response = responses.get(folder)![round - 1]!;
    response.resolve(Response.json(success ? READY : UNRELATED));
  };
  const sleeping = async (due: number, count: number, time: number, requests: number) => {
    expect(await next()).toEqual({ kind: "sleep", due });
    // Delivering one Location's partial inventory cannot advance the other's observation time.
    expect(clock.now()).toBe(time);
    expect(clock.pending()).toEqual(Array.from({ length: count }, () => due));
    expect(fixture.seen).toHaveLength(requests);
  };
  try {
    const wait = (directory?: string) =>
      awaitLocationPlugins({ base: fixture.base, headers: {}, directory, waitMs: 20_000, clock });
    for (let index = 0; index < 8; index++) track(`project-${index}`, wait("/project"));
    expect(await next()).toEqual({ kind: "request", folder: "/project", round: 1 });
    expect(asked.get("/project")).toEqual([0]);
    expect(asked.has("default")).toBe(false);
    release("/project", 1);
    await sleeping(50, 1, 0, 1);

    // Force the original stagger: the other Location starts only once project is sleeping.
    track("default", wait());
    expect(await next()).toEqual({ kind: "request", folder: "default", round: 1 });
    expect(asked.get("default")).toEqual([0]);
    expect(clock.now()).toBe(0);
    expect(clock.pending()).toEqual([50]);
    expect(fixture.seen).toHaveLength(2);
    release("default", 1);
    await sleeping(50, 2, 0, 2);

    allowedRound = 2;
    clock.advance(50);
    await arrivals(2);
    expect(asked.get("/project")).toEqual([0, 50]);
    expect(asked.get("default")).toEqual([0, 50]);

    // Reverse response order to exercise each Location progressing while the other is held.
    release("default", 2);
    await sleeping(100, 1, 50, 4);
    release("/project", 2);
    await sleeping(100, 2, 50, 4);

    allowedRound = 3;
    clock.advance(100);
    await arrivals(3);
    release("/project", 3, true);
    release("default", 3, true);
    await bounded(Promise.all(pending));
    expect(finished).toHaveLength(9);
    expect(new Set(finished).size).toBe(9);
    // Eight waiters for one folder share its asks; the default Location paces its own.
    expect(asked.get("/project")).toEqual([0, 50, 100]);
    expect(asked.get("default")).toEqual([0, 50, 100]);
    expect(fixture.seen).toHaveLength(6);
  } finally {
    for (const gates of responses.values())
      for (const response of gates) response.resolve(Response.json({ data: null }));
    clock.close();
    await Promise.allSettled(pending);
    await fixture.server.stop(true);
  }
});

test("a caller's own cancel leaves the wait with its reason, and the RPC is never sent", async () => {
  const fixture = peer(() => new Promise<Response>(() => {}));
  const cancel = new AbortController();
  try {
    const pending = makeClient({ url: fixture.server.url.href }).rpc.call(
      { rpcID: "opencode-improved", method: "probe", input: {} },
      { signal: cancel.signal },
    );
    await waitFor(() => expect(fixture.seen).toEqual(["GET /api/plugin"]));
    cancel.abort(new Error("caller left"));
    await expect(pending).rejects.toThrow("caller left");
    expect(fixture.seen).toEqual(["GET /api/plugin"]);
  } finally {
    await fixture.server.stop(true);
  }
});

test("a caller's fetch sends each read, and a null plugin ID settles on any plugin row", async () => {
  const sent: string[] = [];
  const answers = [{ data: [] }, UNRELATED];
  await awaitLocationPlugins({
    base: new URL("http://opencode.invalid/"),
    headers: { authorization: "Basic fixture" },
    directory: "/project",
    pluginID: null,
    waitMs: 5_000,
    fetch: async (url, init) => {
      sent.push(`${url.pathname}${url.search} ${new Headers(init.headers).get("authorization")}`);
      expect(init.redirect).toBe("error");
      return Response.json(answers.shift());
    },
  });
  expect(sent).toEqual([
    "/api/plugin?location%5Bdirectory%5D=%2Fproject Basic fixture",
    "/api/plugin?location%5Bdirectory%5D=%2Fproject Basic fixture",
  ]);
});
