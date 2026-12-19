import { beforeEach, expect, mock, test } from "bun:test";
import type { JsonValue, SessionInboxSynthetic, SessionSyntheticInput } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { makeClient, type OwnServiceClient } from "../runtime/own-service";
import { Location } from "@opencode/plugin";
import { Schema } from "effect";
import { observationKey, withEdgePolicy, type Edge } from "./state.js";
import { locked } from "../runtime/locks.js";
import { runtime } from "./runtime.js";
import { testEdge } from "./fixture-state.js";

const synthetic: unknown[] = [];
const inbox: SessionInboxSynthetic[] = [];
function inboxItem(id: string, metadata: Record<string, JsonValue>): SessionInboxSynthetic {
  return {
    id,
    sessionID: "parent",
    time: { created: 1 },
    type: "synthetic",
    delivery: "queue",
    payload: { text: "question", metadata },
  };
}
let failure: "list" | "delete" | undefined;
let inboxLists = 0;
let deletes = 0;
const base = makeClient({ url: "http://127.0.0.1:1" });
const client: OwnServiceClient = {
  ...base,
  session: {
    ...base.session,
    get: async () => ({
      id: "parent",
      projectID: "project",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      location: { directory: "/watch-policy" },
      time: { created: 1, updated: 1 },
    }),
    synthetic: async (input: SessionSyntheticInput) => {
      synthetic.push(input);
      return {
        id: input.id ?? "synthetic",
        sessionID: input.sessionID,
        time: { created: 1 },
        type: "synthetic" as const,
        delivery: input.delivery ?? "queue",
        payload: { text: input.text, metadata: input.metadata },
      };
    },
    inbox: {
      ...base.session.inbox,
      list: async () => {
        inboxLists++;
        if (failure === "list") {
          failure = undefined;
          throw new Error("Injected inbox list failure");
        }
        return [...inbox];
      },
      cancel: async ({ inboxID }: { inboxID: string }) => {
        deletes++;
        if (failure === "delete") {
          failure = undefined;
          throw new Error("Injected DELETE failure");
        }
        const index = inbox.findIndex((item) => item.id === inboxID);
        if (index !== -1) inbox.splice(index, 1);
      },
    },
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => client,
  meetsMinimum: () => true,
}));
const { watch } = await import("./wake.js");
const { deliverAttention } = await import("./attention.js");
const { retireAnsweredQuestion } = await import("./attention-notices.js");
const { syncOverflow } = await import("./attention-overflow.js");

beforeEach(() => {
  synthetic.length = 0;
  inbox.length = 0;
  failure = undefined;
  inboxLists = 0;
  deletes = 0;
});

function fixture(onRead?: (key: string) => void) {
  const data = new Map<string, unknown>([["delegation/host-id", "local"]]);
  const baseContext = memoryContext(data);
  const { storage } = baseContext;
  const ctx = {
    ...baseContext,
    location: Schema.decodeUnknownSync(Location.Info)({
      directory: "/watch-policy",
      project: { id: "global", directory: "/watch-policy", canonical: "/watch-policy" },
    }),
    storage: {
      ...storage,
      get: async (key: string) => {
        onRead?.(key);
        return storage.get(key);
      },
    },
  };
  const old = testEdge({
    messageID: "message-old",
    callID: "call-old",
    operationID: "operation-old",
    inputID: "input-old",
  });
  const current: Edge = {
    ...old,
    messageID: "message-new",
    callID: "call-new",
    operationID: "operation-new",
    inputID: "input-new",
    createdAt: 2,
  };
  const key = `delegation/current/${old.parentSessionID}/local/${old.sessionID}`;
  data.set(`delegation/edge/${old.operationID}`, old);
  data.set(`delegation/edge/${current.operationID}`, current);
  return { ctx, data, old, current, key };
}

/** An admitted question notice for `current`'s child, outstanding and in the parent's inbox. */
function answeredNotice(
  data: Map<string, unknown>,
  current: Edge,
  formID: string,
  noticeID: string,
) {
  const identity = {
    formID,
    requestHostID: "local",
    requestSessionID: current.sessionID,
  };
  const noticeKey = `delegation/input-notice/${current.parentSessionID}/local/${current.sessionID}/${noticeID}`;
  const suffix = `${current.parentSessionID}/${identity.requestHostID}/${identity.requestSessionID}/${formID}`;
  data.set(noticeKey, {
    parentSessionID: current.parentSessionID,
    operationID: current.operationID,
    noticeID,
    requestID: formID,
    ...identity,
    kind: "question",
    status: "admitted",
  });
  data.set(noticeKey.replace("/input-notice/", "/input-outstanding/"), {
    requestID: formID,
    ...identity,
    kind: "question",
  });
  inbox.push(
    inboxItem(noticeID, {
      source: "subagent",
      state: "question-required",
      requestID: formID,
      ...identity,
    }),
    inboxItem("unrelated", { requestID: "other-form" }),
  );
  return {
    identity,
    noticeKey,
    queueKey: `delegation/answer-cleanup/${suffix}`,
    answeredKey: `delegation/answered-question/${suffix}`,
  };
}

for (const fault of ["list", "delete"] as const) {
  test(`answered question cleanup retries an inbox ${fault} failure on an incomplete snapshot`, async () => {
    const { ctx, data, current, key } = fixture();
    data.set(key, current.operationID);
    const formID = "form-answered";
    const noticeID = "notice-question";
    const { identity, noticeKey, queueKey, answeredKey } = answeredNotice(
      data,
      current,
      formID,
      noticeID,
    );
    failure = fault;
    await expect(retireAnsweredQuestion(ctx, current.parentSessionID, identity)).rejects.toThrow(
      "Injected",
    );
    expect(data.get(answeredKey)).toBe(true);
    expect(data.has(queueKey)).toBe(true);
    expect(inbox.map((item) => item.id)).toEqual([noticeID, "unrelated"]);
    expect(data.get(noticeKey)).toMatchObject({ status: "admitted" });

    const incomplete = {
      terminal: false,
      pendingInput: [],
      attentionComplete: false,
      session: { title: "Worker" },
    };
    await deliverAttention(ctx, current, incomplete);
    expect(inbox.map((item) => item.id)).toEqual(["unrelated"]);
    expect(data.get(noticeKey)).toMatchObject({ status: "resolved" });
    expect(data.has(queueKey)).toBe(false);
    expect(data.get(answeredKey)).toBe(true);
    expect(synthetic).toHaveLength(0);

    await deliverAttention(ctx, current, {
      ...incomplete,
      pendingInput: [
        {
          kind: "question",
          hostID: "local",
          sessionID: current.sessionID,
          requestID: formID,
          title: "Answered question",
        },
      ],
    });
    expect(inbox.map((item) => item.id)).toEqual(["unrelated"]);
    expect(data.has(queueKey)).toBe(false);
    expect(synthetic).toHaveLength(0);
  });
}

test("watch retries answered cleanup before a stalled native read can block its snapshot", async () => {
  const { ctx, data, current, key } = fixture();
  data.set(key, current.operationID);
  const noticeID = "offline-notice";
  const { identity, noticeKey, queueKey, answeredKey } = answeredNotice(
    data,
    current,
    "offline-answered",
    noticeID,
  );
  failure = "delete";
  await expect(retireAnsweredQuestion(ctx, current.parentSessionID, identity)).rejects.toThrow(
    "Injected DELETE failure",
  );
  expect(data.has(queueKey)).toBe(true);
  expect(inbox.map((item) => item.id)).toEqual([noticeID, "unrelated"]);

  const parentOwner = runtime.owner;
  const owner = parentOwner.child();
  runtime.owner = owner;
  const readStarted = Promise.withResolvers<{
    queuePresent: boolean;
    inboxIDs: string[];
    lists: number;
    deletes: number;
  }>();
  const abortWait = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
  try {
    await watch(
      ctx,
      current,
      async (signal) => {
        readStarted.resolve({
          queuePresent: data.has(queueKey),
          inboxIDs: inbox.map((item) => item.id),
          lists: inboxLists,
          deletes,
        });
        // The service never returns a snapshot; only scope shutdown releases this call.
        await abortWait(signal);
        signal.throwIfAborted();
        throw new Error("Native read stalled");
      },
      async function* (signal) {
        yield { type: "server.connected", data: {} };
        await abortWait(signal);
        signal.throwIfAborted();
        yield undefined;
      },
    );
    const observed = await Promise.race([
      readStarted.promise,
      Bun.sleep(3000).then(() => {
        throw new Error("Watcher did not start its native read");
      }),
    ]);
    expect(observed).toEqual({
      queuePresent: false,
      inboxIDs: ["unrelated"],
      lists: 2,
      deletes: 2,
    });
    expect(data.get(noticeKey)).toMatchObject({ status: "resolved" });
    expect(data.has(queueKey)).toBe(false);
    expect(data.get(answeredKey)).toBe(true);
    expect(synthetic).toHaveLength(0);
  } finally {
    await owner.close();
    runtime.owner = parentOwner;
  }
}, 10_000);

test("registration waits for current policy and cannot install a stale watcher", async () => {
  const { ctx, data, old, current, key } = fixture();
  const parentOwner = runtime.owner;
  const owner = parentOwner.child();
  runtime.owner = owner;
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const newRead = Promise.withResolvers<void>();
  const newStream = Promise.withResolvers<void>();
  let oldReads = 0;
  let oldStreams = 0;
  let newAborted = false;
  let oldWatch: Promise<unknown> | undefined;
  let newWatch: Promise<unknown> | undefined;
  data.set(key, old.operationID);
  const policy = locked(key, async () => {
    held.resolve();
    await release.promise;
  });
  const readOld = async () => {
    oldReads++;
    return { status: "pending", terminal: false, pendingInput: [], attentionComplete: true };
  };
  const readNew = async () => {
    newRead.resolve();
    return { status: "pending", terminal: false, pendingInput: [], attentionComplete: true };
  };
  const stream = (isOld: boolean) =>
    async function* (signal: AbortSignal) {
      if (isOld) oldStreams++;
      else newStream.resolve();
      yield { type: "server.connected", data: {} };
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      if (!isOld) newAborted = true;
      signal.throwIfAborted();
      yield undefined;
    };
  try {
    await held.promise;
    oldWatch = watch(ctx, old, readOld, stream(true));
    // One event-loop checkpoint allows a wrongly unlocked registration to run, without I/O.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(oldReads).toBe(0);
    expect(oldStreams).toBe(0);
    expect(runtime.watchers.has(old.operationID)).toBe(false);

    data.set(key, current.operationID);
    newWatch = watch(ctx, current, readNew, stream(false));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(runtime.watchers.has(current.operationID)).toBe(false);
    release.resolve();
    await Promise.all([policy, oldWatch, newWatch]);
    await Promise.all([newRead.promise, newStream.promise]);
    expect(oldReads).toBe(0);
    expect(oldStreams).toBe(0);
    expect(runtime.watchers.has(old.operationID)).toBe(false);
    expect(runtime.watchers.has(current.operationID)).toBe(true);
    expect(newAborted).toBe(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(runtime.watchers.has(current.operationID)).toBe(true);
    expect(newAborted).toBe(false);
  } finally {
    release.resolve();
    await Promise.allSettled([policy, oldWatch, newWatch]);
    await owner.close();
    runtime.owner = parentOwner;
  }
}, 10_000);

test("withEdgePolicy runs only for the current edge, holding the archive and observation locks", async () => {
  const { ctx, old, current } = fixture();
  expect(await withEdgePolicy(ctx, old, "local", async () => "ran")).toBeUndefined();
  const waiters: Promise<void>[] = [];
  const order: string[] = [];
  const ran = await withEdgePolicy(ctx, current, "local", async () => {
    for (const name of [
      `archive/session/${current.parentSessionID}`,
      observationKey(current, "local"),
    ])
      waiters.push(locked(name, async () => void order.push(name)));
    await Bun.sleep(10);
    order.push("run done");
    return "ran";
  });
  await Promise.all(waiters);
  expect(ran).toBe("ran");
  expect(order[0]).toBe("run done");
  expect(order).toHaveLength(3);
});

test("an overflow sync whose observation is already stale reads no storage past the host id", async () => {
  const reads: string[] = [];
  const { ctx, data, old } = fixture((key) => reads.push(key));
  await syncOverflow(ctx, old, false, false, true, undefined, undefined, () => false);
  expect(reads).toEqual(["delegation/host-id"]);
  reads.length = 0;
  await syncOverflow(ctx, old, false, false, true, undefined, undefined, () => true);
  expect([...data.keys()].filter((key) => key.startsWith("delegation/input-overflow/"))).toEqual(
    [],
  );
});
