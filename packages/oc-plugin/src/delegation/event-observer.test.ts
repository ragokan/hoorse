import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Location } from "@opencode/plugin";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { isRecord } from "../shared/record.js";
import { Clock, Duration, Effect, Schema } from "effect";
import { observationKey, type Edge } from "./state.js";
import { runtime } from "./runtime.js";
import { testEdge } from "./fixture-state.js";

interface NativeSession {
  id: string;
  parentID?: string;
  time: { archived?: number };
  title: string;
  outcome?: string;
}

let nativeEvents: ReturnType<typeof source>;
let nativeTitle = "Child";
let nativeActive = true;
let nativeForms: { id: string; sessionID: string; title: string; fields: unknown[] }[] = [];
let nativePermissions: { id: string; sessionID: string; action: string }[] = [];
const nativeSessions = new Map<string, NativeSession>();
const notices: Record<string, unknown>[] = [];
const client = {
  session: {
    get: async ({ sessionID }: { sessionID: string }) => ({
      ...nativeSessions.get(sessionID),
      id: sessionID,
      time: nativeSessions.get(sessionID)?.time ?? {},
      title: nativeTitle,
    }),
    list: async ({ parentID, archived }: { parentID?: string; archived?: boolean }) => ({
      data: [...nativeSessions.values()].filter(
        (session) =>
          (parentID === undefined || session.parentID === parentID) &&
          (session.time.archived !== undefined) === (archived === true),
      ),
      cursor: {},
    }),
    active: async () => (nativeActive ? { child: {} } : {}),
    form: {
      list: async ({ sessionID }: { sessionID: string }) =>
        nativeForms.filter((form) => form.sessionID === sessionID),
    },
    inbox: { list: async (): Promise<{ id: string }[]> => [] },
    synthetic: async (notice: Record<string, unknown>) => void notices.push(notice),
  },
  permission: {
    list: async ({ sessionID }: { sessionID: string }) =>
      nativePermissions.filter((permission) => permission.sessionID === sessionID),
  },
  experimental: { job: { list: async () => [] } },
  event: {
    subscribe: ({ signal, types }: { signal: AbortSignal; types: readonly string[] }) =>
      nativeEvents.subscribe(signal, types),
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => client,
  meetsMinimum: () => true,
}));
const { watch } = await import("./wake.js");
const { localInputSnapshot, waitForInput, watchLocalInput } = await import("./input.js");
const { nativeEventTypes } = await import("./changes.js");

async function readObservation(
  observation: Awaited<ReturnType<typeof watch>>,
  signal: AbortSignal,
) {
  if (!observation) throw new Error("Missing observation");
  while (!observation.latest && !observation.closed)
    await observation.changed(observation.version, signal);
  return observation.latest;
}

interface Event {
  type: string;
  data: Record<string, unknown>;
}
function source() {
  const queued: (Event | null)[] = [];
  let changed = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  let received = 0;
  const push = (event: Event | null) => {
    queued.push(event);
    changed.resolve();
  };
  return {
    started: started.promise,
    push,
    signals,
    get received() {
      return received;
    },
    async *subscribe(this: void, signal: AbortSignal, types?: readonly string[]) {
      signals.push(signal);
      started.resolve();
      const abort = () => changed.resolve();
      signal.addEventListener("abort", abort, { once: true });
      try {
        while (!signal.aborted) {
          const next = queued.shift();
          if (next === null) return;
          if (next !== undefined) {
            if (next.type !== "server.connected" && types && !types.includes(next.type)) continue;
            received++;
            yield next;
            continue;
          }
          changed = Promise.withResolvers<void>();
          await changed.promise;
        }
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
  };
}

const connected = { type: "server.connected", data: {} };
const running = {
  status: "running",
  terminal: false,
  attentionComplete: true,
  nativeSessionIDs: ["child"],
  pendingInput: [],
  session: { id: "child", time: {}, outcome: undefined },
};
const question = {
  kind: "question",
  hostID: "local",
  sessionID: "child",
  requestID: "form",
  title: "Decision",
  humanOnly: false,
};

const owners: { owner: typeof runtime.owner; previous: typeof runtime.owner }[] = [];
afterEach(async () => {
  for (const { owner, previous } of owners.splice(0).toReversed()) {
    await owner.close();
    runtime.owner = previous;
  }
});

function fixture(kind: Edge["kind"] = "native", clock?: Clock.Clock) {
  const data = new Map<string, unknown>();
  const previous = runtime.owner;
  const owner = previous.child();
  runtime.owner = clock
    ? { ...owner, fork: (effect) => owner.fork(Effect.provideService(effect, Clock.Clock, clock)) }
    : owner;
  owners.push({ owner, previous });
  nativeEvents = source();
  nativeTitle = "Child";
  nativeActive = true;
  nativeForms = [];
  nativePermissions = [];
  notices.length = 0;
  nativeSessions.clear();
  nativeSessions.set("child", { id: "child", parentID: "parent", time: {}, title: "Child" });
  const directory = "/event-observer-test";
  const location = Schema.decodeUnknownSync(Location.Info)({
    directory,
    project: { id: "fixture", directory, canonical: directory },
  });
  const ctx = { ...memoryContext(data), location };
  const edge = testEdge({
    kind,
  });
  data.set(`delegation/edge/${edge.operationID}`, edge);
  data.set(observationKey(edge, "local"), edge.operationID);
  data.set("delegation/host-id", "local");
  return { ctx, edge, owner };
}

test("local settlement uses its certified session when completion lands during the active read", async () => {
  const { ctx, edge } = fixture();
  const active = spyOn(client.session, "active").mockImplementation(async () => {
    nativeActive = false;
    nativeSessions.get("child")!.outcome = "succeeded";
    return {};
  });
  try {
    expect(await localInputSnapshot(ctx, edge, new AbortController().signal)).toMatchObject({
      status: "completed",
      terminal: true,
      running: false,
      session: { outcome: "succeeded" },
    });
  } finally {
    active.mockRestore();
  }
});

function manualClock() {
  let now = 0;
  const sleeps = new Set<{ at: number; wake: () => void }>();
  const nanos = () => BigInt(now) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => now,
    currentTimeNanosUnsafe: nanos,
    monotonicTimeNanosUnsafe: nanos,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) =>
      Effect.callback<void>((resume) => {
        const sleep = { at: now + Duration.toMillis(duration), wake: () => resume(Effect.void) };
        sleeps.add(sleep);
        return Effect.sync(() => void sleeps.delete(sleep));
      }),
  };
  return {
    clock,
    sleeps,
    advance(ms: number) {
      now += ms;
      for (const sleep of sleeps)
        if (sleep.at <= now) {
          sleeps.delete(sleep);
          sleep.wake();
        }
    },
  };
}

async function until(check: () => boolean) {
  const deadline = performance.now() + 3000;
  while (!check()) {
    if (performance.now() >= deadline) throw new Error("Observer did not reach the expected state");
    await Bun.sleep(5);
  }
}

test("subscribe before the initial authoritative snapshot", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  let reads = 0;
  await watch(
    ctx,
    edge,
    async () => {
      reads++;
      return running;
    },
    events.subscribe,
  );
  await events.started;
  await Bun.sleep(50);
  expect(reads).toBe(0);
  events.push(connected);
  await until(() => reads === 1);
});

test("a restarted source waits for readiness and resnapshots without a native change", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  let reads = 0;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => ({ ...running, read: ++reads }),
    events.subscribe,
  );
  await until(() => observation?.latest?.read === 1);
  const generation = observation?.generation ?? 0;

  events.push(null);
  await until(() => events.signals.length === 2);
  expect(observation?.latest).toBeUndefined();
  expect(observation?.generation).toBeGreaterThan(generation);
  events.push({ type: "session.execution.started", data: { sessionID: "child" } });
  await Bun.sleep(30);
  expect(reads).toBe(1);

  events.push(connected);
  const signal = new AbortController();
  expect(await readObservation(observation, signal.signal)).toMatchObject({ read: 2 });
  expect(events.signals).toHaveLength(2);
});

test("a generation reset drops an in-flight stale input snapshot", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stop = new AbortController();
  let reads = 0;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => {
      if (++reads === 1) {
        entered.resolve();
        await release.promise;
        return { ...running, pendingInput: [question], generation: "stale" };
      }
      return { ...running, generation: "current" };
    },
    events.subscribe,
  );
  const current = readObservation(observation, stop.signal);
  void current.catch(() => undefined);
  try {
    await entered.promise;
    events.push(null);
    await until(() => events.signals.length === 2);
    expect(observation?.latest).toBeUndefined();
    events.push(connected);
    await until(() => events.received === 2);
    release.resolve();

    expect(await current).toMatchObject({ generation: "current", pendingInput: [] });
    expect(reads).toBe(2);
    expect(notices).toHaveLength(0);
  } finally {
    release.resolve();
    stop.abort();
    await Promise.allSettled([current]);
  }
});

test("child and group waiters reuse one observer and one source subscription", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  let reads = 0;
  let subscriptions = 0;
  let pending = false;
  events.push(connected);
  const read = async () => {
    reads++;
    return { ...running, pendingInput: pending ? [question] : [] };
  };
  const subscribe = (signal: AbortSignal) => {
    subscriptions++;
    return events.subscribe(signal);
  };
  const first = await watch(ctx, edge, read, subscribe);
  const second = await watch(ctx, edge, read, subscribe);
  expect(first).toBeDefined();
  expect(second).toBe(first);
  const abort = new AbortController();
  const foreground = waitForInput(first, abort.signal);
  const group = waitForInput(second, abort.signal);
  void foreground.catch(() => undefined);
  void group.catch(() => undefined);
  try {
    await until(() => reads === 1);
    await Bun.sleep(550);
    expect({ reads, subscriptions }).toEqual({ reads: 1, subscriptions: 1 });
    pending = true;
    events.push({ type: "form.created", data: { form: { sessionID: "child", id: "form" } } });
    const values = await Promise.all([foreground, group]);
    for (const value of values) expect(value.status).toBe("pending-input");
    expect(reads).toBe(2);
  } finally {
    abort.abort();
    await Promise.allSettled([foreground, group]);
  }
});

test("cancelling one waiter leaves the shared observer and another waiter running", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  let reads = 0;
  let pending = false;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => {
      reads++;
      return { ...running, pendingInput: pending ? [question] : [] };
    },
    events.subscribe,
  );
  await until(() => observation?.latest !== undefined);
  const first = new AbortController();
  const second = new AbortController();
  const cancelled = waitForInput(observation, first.signal);
  const remaining = waitForInput(observation, second.signal);
  void cancelled.catch(() => undefined);
  void remaining.catch(() => undefined);
  try {
    const reason = new Error("Only the first waiter stopped");
    first.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    expect(observation?.closed).toBe(false);
    expect(events.signals).toHaveLength(1);
    expect(events.signals[0]?.aborted).toBe(false);
    expect(runtime.watchers.get(edge.operationID)?.observation).toBe(observation);

    pending = true;
    events.push({ type: "form.created", data: { form: { sessionID: "child", id: "form" } } });
    expect(await remaining).toMatchObject({ status: "pending-input", pendingInput: [question] });
    expect(reads).toBe(2);
    expect(events.signals).toHaveLength(1);
  } finally {
    first.abort();
    second.abort();
    await Promise.allSettled([cancelled, remaining]);
  }
});

test.each([
  { type: "session.inbox.enqueued", reads: 2 },
  { type: "form.replied", reads: 3 },
  { type: "form.cancelled", reads: 3 },
  { type: "permission.replied", reads: 3 },
])(
  "$type invalidations during a read coalesce with bounded follow-up",
  async ({ type, reads: expectedReads }) => {
    const { ctx, edge } = fixture();
    const events = source();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let reads = 0;
    events.push(connected);
    try {
      await watch(
        ctx,
        edge,
        async () => {
          if (++reads === 1) {
            entered.resolve();
            await release.promise;
          }
          return running;
        },
        events.subscribe,
      );
      await entered.promise;
      for (let index = 0; index < 100; index++) events.push({ type, data: { sessionID: "child" } });
      await new Promise<void>((resolve) => setImmediate(resolve));
      release.resolve();
      await until(() => reads === expectedReads);
      await Bun.sleep(550);
      expect(reads).toBe(expectedReads);
    } finally {
      release.resolve();
    }
  },
);

test("an unrelated session event cannot trigger a child snapshot", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  let reads = 0;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => {
      reads++;
      return running;
    },
    events.subscribe,
  );
  await until(() => observation?.latest !== undefined);
  events.push({ type: "form.created", data: { form: { sessionID: "unrelated", id: "other" } } });
  await Bun.sleep(100);
  expect(reads).toBe(1);
});

test("only ancestry expansion bypasses the known-session filter for unrelated native events", async () => {
  const time = manualClock();
  const { ctx, edge } = fixture("native", time.clock);
  const events = source();
  let reads = 0;
  let pending = false;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => ({ ...running, read: ++reads, pendingInput: pending ? [question] : [] }),
    (signal) => events.subscribe(signal, nativeEventTypes),
  );
  await until(() => observation?.latest !== undefined);
  const unrelated = nativeChanges
    .filter(([type]) => type !== "location.shutdown" && type !== "session.unarchived")
    .map(([type]) => ({
      type,
      data: {
        sessionID: "unrelated",
        parentID: "unrelated-parent",
        form: { sessionID: "unrelated", id: "other" },
      },
    }));
  for (const event of unrelated) events.push(event);
  await until(() => events.received === unrelated.length + 1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(reads).toBe(1);

  // Unarchive has no parentID: any such event must reconcile, not authorize its session.
  events.push({ type: "session.unarchived", data: { sessionID: "unrelated" } });
  await until(() => events.received === unrelated.length + 2);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(reads).toBe(2);
  expect(observation?.sessionIDs).toEqual(new Set(["child"]));
  expect(observation?.nativeTreeKnown).toBe(true);
  expect(notices).toHaveLength(0);

  events.push({ type: "form.created", data: { form: { sessionID: "unrelated", id: "other" } } });
  await until(() => events.received === unrelated.length + 3);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(reads).toBe(2);

  pending = true;
  events.push({ type: "form.created", data: { form: { sessionID: "child", id: "form" } } });
  await until(() => observation?.latest?.read === 3);
  expect(notices).toHaveLength(1);
  expect(time.sleeps.size).toBe(0);
});

const nativeChanges: [string, Record<string, unknown>][] = [
  ["location.shutdown", {}],
  ["form.created", { form: { sessionID: "child", id: "form" } }],
  ["form.replied", { sessionID: "child", formID: "form" }],
  ["form.cancelled", { sessionID: "child", formID: "form" }],
  ["permission.asked", { sessionID: "child", id: "permission" }],
  ["permission.replied", { sessionID: "child", requestID: "permission" }],
  ["session.created", { sessionID: "child", parentID: "parent" }],
  ["session.forked", { sessionID: "child", parentID: "parent" }],
  ["session.archived", { sessionID: "child" }],
  ["session.unarchived", { sessionID: "child" }],
  ["session.deleted", { sessionID: "child" }],
  ["session.synthetic", { sessionID: "child" }],
  ["session.execution.started", { sessionID: "child" }],
  ["session.execution.succeeded", { sessionID: "child" }],
  ["session.execution.failed", { sessionID: "child" }],
  ["session.execution.interrupted", { sessionID: "child" }],
  ["session.inbox.enqueued", { sessionID: "child" }],
  ["session.inbox.delivered", { sessionID: "child" }],
  ["session.inbox.cancelled", { sessionID: "child" }],
  ["session.inbox.delivery.changed", { sessionID: "child" }],
  ["rpc.opencode-improved.delegation.changed", { sessionID: "child" }],
];

test.each(nativeChanges)("the native hook resnapshots for %s", async (type, data) => {
  const { ctx, edge } = fixture();
  nativeEvents.push(connected);
  const observation = await watchLocalInput(ctx, edge);
  await until(() => observation?.latest?.session !== undefined);

  nativeTitle = type;
  nativeEvents.push({ type, data });
  await until(() => {
    const session = observation?.latest?.session;
    return isRecord(session) && session.title === type;
  });
  expect(nativeEvents.signals).toHaveLength(1);
});

test.each(["session.created", "session.forked"])(
  "%s learns a new native descendant before the next catalog snapshot",
  async (type) => {
    const { ctx, edge } = fixture();
    const events = source();
    const release = Promise.withResolvers<void>();
    const stop = new AbortController();
    let reads = 0;
    let pending = false;
    events.push(connected);
    const observation = await watch(
      ctx,
      edge,
      async () => {
        const snapshot = {
          ...running,
          nativeSessionIDs: pending ? ["child", "grandchild"] : ["child"],
          pendingInput: pending ? [{ ...question, sessionID: "grandchild" }] : [],
        };
        if (++reads === 2) {
          await release.promise;
        }
        return snapshot;
      },
      (signal) => events.subscribe(signal, nativeEventTypes),
    );
    const waiting = waitForInput(observation, stop.signal);
    void waiting.catch(() => undefined);
    try {
      await until(() => observation?.latest !== undefined);
      events.push({ type, data: { sessionID: "grandchild", parentID: "child" } });
      await until(() => reads === 2);
      pending = true;
      events.push({
        type: "form.created",
        data: { form: { sessionID: "grandchild", id: "form" } },
      });
      await until(() => events.received === 3);
      release.resolve();

      expect(await waiting).toMatchObject({
        status: "pending-input",
        pendingInput: [{ ...question, sessionID: "grandchild" }],
      });
      expect(reads).toBe(3);
    } finally {
      release.resolve();
      stop.abort();
      await Promise.allSettled([waiting]);
    }
  },
);

test.each(["question", "permission"] as const)(
  "unarchiving a dropped native grandchild discovers its %s without a root event or polling",
  async (kind) => {
    const time = manualClock();
    const { ctx, edge } = fixture("native", time.clock);
    const stop = new AbortController();
    nativeSessions.set("grandchild", {
      id: "grandchild",
      parentID: "child",
      time: {},
      title: "Grandchild",
    });
    nativeEvents.push(connected);
    const observation = await watchLocalInput(ctx, edge);
    await until(() => observation?.latest !== undefined);
    expect(observation?.sessionIDs.has("grandchild")).toBe(true);

    nativeSessions.get("grandchild")!.time = { archived: 1 };
    nativeEvents.push({ type: "session.archived", data: { sessionID: "grandchild" } });
    await until(() => observation?.sessionIDs.has("grandchild") === false);
    expect(observation?.latest?.nativeSessionIDs).toEqual(["child"]);
    expect(observation?.nativeTreeKnown).toBe(true);
    const archivedVersion = observation!.version;
    const waiting = waitForInput(observation, stop.signal);
    void waiting.catch(() => undefined);
    try {
      nativeSessions.get("grandchild")!.time = {};
      nativeEvents.push({ type: "session.unarchived", data: { sessionID: "grandchild" } });
      await until(() => nativeEvents.received === 3);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(observation?.version).toBeGreaterThan(archivedVersion);
      expect(observation?.sessionIDs.has("grandchild")).toBe(true);
      expect(observation?.latest?.pendingInput).toEqual([]);

      const form = {
        id: "grandchild-form",
        sessionID: "grandchild",
        title: "Decision",
        fields: [],
        metadata: { kind: "question" },
      };
      const permission = { id: "grandchild-permission", sessionID: "grandchild", action: "edit" };
      if (kind === "question") nativeForms = [form];
      else nativePermissions = [permission];
      const event =
        kind === "question"
          ? { type: "form.created", data: { form } }
          : { type: "permission.asked", data: permission };
      nativeEvents.push(event);
      await until(() => nativeEvents.received === 4);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(observation?.latest?.pendingInput).toMatchObject([
        {
          kind,
          sessionID: "grandchild",
          requestID: kind === "question" ? form.id : permission.id,
          humanOnly: kind === "permission",
        },
      ]);
      expect(await waiting).toMatchObject({
        status: "pending-input",
        pendingInput: [{ kind, sessionID: "grandchild" }],
      });
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        sessionID: "parent",
        metadata: { state: kind === "question" ? "question-required" : "permission-required" },
      });

      const inputVersion = observation!.version;
      for (let index = 0; index < 10; index++) nativeEvents.push(event);
      await until(() => nativeEvents.received === 14 && observation!.version > inputVersion);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(notices).toHaveLength(1);
      expect(nativeEvents.signals).toHaveLength(1);
      expect(time.sleeps.size).toBe(0);
    } finally {
      stop.abort();
      await Promise.allSettled([waiting]);
    }
  },
);

test("the local snapshot preserves known-running proof through an incomplete form read", async () => {
  const time = manualClock();
  const { ctx, edge } = fixture("native", time.clock);
  const stop = new AbortController();
  const list = client.session.form.list;
  let failing = true;
  client.session.form.list = async (input) => {
    if (failing) throw new Error("Transient native form read failure");
    return list(input);
  };
  let waiting: ReturnType<typeof waitForInput> | undefined;
  try {
    nativeEvents.push(connected);
    const observation = await watchLocalInput(ctx, edge);
    waiting = waitForInput(observation, stop.signal);
    void waiting.catch(() => undefined);
    await until(() => observation?.latest !== undefined);
    expect(observation?.latest).toMatchObject({ status: "running", attentionComplete: false });
    expect(time.sleeps.size).toBe(1);
    failing = false;
    nativeForms = [{ id: "form", sessionID: "child", title: "Decision", fields: [] }];
    time.advance(250);
    expect(await waiting).toMatchObject({
      status: "pending-input",
      pendingInput: [{ requestID: "form" }],
    });
    expect(notices).toHaveLength(1);
  } finally {
    failing = false;
    client.session.form.list = list;
    stop.abort();
    await Promise.allSettled(waiting ? [waiting] : []);
  }
});

test("a stopped local child without a native outcome returns unknown instead of stranding a wait", async () => {
  const { ctx, edge } = fixture();
  nativeActive = false;
  nativeEvents.push(connected);
  const observation = await watchLocalInput(ctx, edge);
  await until(() => observation?.latest !== undefined);
  expect(observation?.latest).toMatchObject({
    status: "unknown",
    terminal: false,
    attentionComplete: true,
  });
  expect(await waitForInput(observation, new AbortController().signal)).toMatchObject({
    status: "unknown",
    terminal: false,
  });
  expect(notices).toHaveLength(0);
});

test("the local snapshot retains a later certified terminal proof after an incomplete attention read", async () => {
  const { ctx, edge } = fixture();
  nativeActive = false;
  nativeSessions.set("child", {
    id: "child",
    parentID: "parent",
    time: {},
    title: "Child",
    outcome: "succeeded",
  });
  const list = client.session.form.list;
  let reads = 0;
  client.session.form.list = async (input) => {
    if (++reads === 1)
      throw new Error("Attention read failed before complete native settlement reads");
    return list(input);
  };
  try {
    nativeEvents.push(connected);
    const observation = await watchLocalInput(ctx, edge);
    await until(() => observation?.latest !== undefined);
    expect(observation?.latest).toMatchObject({ terminal: true, attentionComplete: false });
    expect(await waitForInput(observation, new AbortController().signal)).toMatchObject({
      terminal: true,
    });
    await until(() => observation?.closed === true);
    expect(reads).toBeGreaterThan(1);
    expect(notices).toHaveLength(0);
  } finally {
    client.session.form.list = list;
  }
});

test("intentional terminal teardown retains the last shared snapshot", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => ({ ...running, status: "completed", terminal: true }),
    events.subscribe,
  );
  await until(() => observation?.closed === true);
  expect(await waitForInput(observation, new AbortController().signal)).toMatchObject({
    status: "completed",
    terminal: true,
  });
});

test("a source reset during result storage cannot publish or close a stale terminal snapshot", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const set = ctx.storage.set;
  let writes = 0;
  let reads = 0;
  const guarded: Context = {
    ...ctx,
    storage: {
      ...ctx.storage,
      set: async (key, value) => {
        if (key === `delegation/result/${edge.operationID}` && ++writes === 1) {
          entered.resolve();
          await release.promise;
        }
        await set(key, value);
      },
    },
  };
  events.push(connected);
  const observation = await watch(
    guarded,
    edge,
    async () => {
      reads++;
      return {
        ...running,
        status: reads === 1 ? "completed" : "running",
        terminal: reads === 1,
        read: reads,
      };
    },
    events.subscribe,
  );
  try {
    await entered.promise;
    events.push(connected);
    await until(() => (observation?.generation ?? 0) >= 2);
    release.resolve();
    await until(() => observation?.closed === true || observation?.latest?.read === 2);
    expect(observation?.closed).toBe(false);
    expect(observation?.latest).toMatchObject({ read: 2, terminal: false });
  } finally {
    release.resolve();
  }
});

test("unrelated invalidation bursts cannot starve initial authoritative publication", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  let reads = 0;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => {
      if (++reads < 10) {
        events.push({
          type: "form.created",
          data: { form: { sessionID: "unrelated", id: "other" } },
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return running;
    },
    events.subscribe,
  );
  await until(() => observation?.latest !== undefined);
  expect(reads).toBeLessThanOrEqual(2);
});

test("a reply during a read cannot publish the just-settled request", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stop = new AbortController();
  let reads = 0;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => {
      if (++reads === 2) {
        entered.resolve();
        await release.promise;
        return { ...running, pendingInput: [question] };
      }
      return { ...running, cache: "settled" };
    },
    events.subscribe,
  );
  let handedOff = false;
  const waiting = waitForInput(observation, stop.signal).then((snapshot) => {
    handedOff = true;
    return snapshot;
  });
  void waiting.catch(() => undefined);
  try {
    await until(() => observation?.latest !== undefined);
    events.push({ type: "form.created", data: { form: { sessionID: "child", id: "form" } } });
    await entered.promise;
    events.push({ type: "form.replied", data: { sessionID: "child", formID: "form" } });
    await until(() => events.received === 3);
    release.resolve();
    await until(() => reads >= 3 && observation?.latest?.cache === "settled");
    expect(handedOff).toBe(false);
    expect(notices).toHaveLength(0);
  } finally {
    release.resolve();
    stop.abort();
    await Promise.allSettled([waiting]);
  }
});

test.each([
  ["form.replied", { sessionID: "child", formID: "form" }, true],
  ["form.cancelled", { sessionID: "child", formID: "form" }, true],
  ["permission.replied", { sessionID: "child", requestID: "permission" }, true],
  ["server.connected", {}, true],
  ["location.shutdown", {}, true],
  ["session.execution.started", { sessionID: "child" }, false],
] as const)(
  "%s during pending-notice storage retains only current attention admission",
  async (type, data, invalidated) => {
    const { ctx, edge } = fixture();
    const events = source();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const set = ctx.storage.set;
    let gated = false;
    let pending = true;
    let reads = 0;
    const guarded: Context = {
      ...ctx,
      storage: {
        ...ctx.storage,
        set: async (key, value) => {
          if (
            !gated &&
            key.startsWith("delegation/input-notice/") &&
            typeof value === "object" &&
            value !== null &&
            "status" in value &&
            value.status === "pending"
          ) {
            gated = true;
            entered.resolve();
            await release.promise;
          }
          await set(key, value);
        },
      },
    };
    events.push(connected);
    const observation = await watch(
      guarded,
      edge,
      async () => ({
        ...running,
        read: ++reads,
        pendingInput: pending ? [question] : [],
      }),
      events.subscribe,
    );
    try {
      await entered.promise;
      pending = !invalidated;
      events.push({ type, data });
      await until(() => events.received === 2);
      release.resolve();
      await until(() => Number(observation?.latest?.read) >= 2);
      expect(notices).toHaveLength(invalidated ? 0 : 1);
      if (!invalidated)
        expect(notices[0]).toMatchObject({
          resume: true,
          metadata: { state: "question-required" },
        });
      expect(observation?.latest?.pendingInput).toEqual(invalidated ? [] : [question]);
    } finally {
      release.resolve();
    }
  },
);

test("finished native ancestry beyond the live-child bound remains observable", async () => {
  const { ctx, edge } = fixture();
  const events = source();
  const stop = new AbortController();
  const nativeSessionIDs = [
    "child",
    ...Array.from({ length: 300 }, (_, index) => `finished-${index}`),
  ];
  let pending = false;
  let reads = 0;
  events.push(connected);
  const observation = await watch(
    ctx,
    edge,
    async () => {
      reads++;
      return {
        ...running,
        nativeSessionIDs,
        pendingInput: pending ? [{ ...question, sessionID: "finished-299" }] : [],
      };
    },
    events.subscribe,
  );
  const waiting = waitForInput(observation, stop.signal);
  void waiting.catch(() => undefined);
  try {
    await until(() => observation?.latest !== undefined);
    pending = true;
    events.push({
      type: "form.created",
      data: { form: { sessionID: "finished-299", id: "form" } },
    });
    await until(() => reads === 2);
    expect(await waiting).toMatchObject({
      status: "pending-input",
      pendingInput: [{ ...question, sessionID: "finished-299" }],
    });
  } finally {
    stop.abort();
    await Promise.allSettled([waiting]);
  }
});

test.each(["form.replied", "form.cancelled", "permission.replied"])(
  "%s rereads after the native cache update without publishing the settled input",
  async (type) => {
    const { ctx, edge } = fixture();
    const events = source();
    const stop = new AbortController();
    let reads = 0;
    let cacheSettled = false;
    events.push(connected);
    const observation = await watch(
      ctx,
      edge,
      async () => {
        reads++;
        if (reads === 1) return running;
        const snapshot = {
          ...running,
          cache: cacheSettled ? "settled" : "stale",
          pendingInput: cacheSettled ? [] : [question],
        };
        if (reads === 2) {
          queueMicrotask(() => {
            cacheSettled = true;
          });
        }
        return snapshot;
      },
      events.subscribe,
    );
    let returnedInput = false;
    const waiting = waitForInput(observation, stop.signal).then((value) => {
      returnedInput = true;
      return value;
    });
    void waiting.catch(() => undefined);
    try {
      await until(() => observation?.latest !== undefined);
      events.push({
        type,
        data: { sessionID: "child", formID: "form", requestID: "permission" },
      });
      await until(() => observation?.latest?.cache === "settled");
      await Bun.sleep(30);

      expect(returnedInput).toBe(false);
      expect(notices).toHaveLength(0);
      expect(observation?.latest?.pendingInput).toEqual([]);
      expect(reads).toBe(3);
    } finally {
      stop.abort();
      await Promise.allSettled([waiting]);
    }
  },
);
