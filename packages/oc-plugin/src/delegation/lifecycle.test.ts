import { OpenCode } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { fakeOwnService } from "./fixture-own-service.js";
import { ownService } from "../runtime/own-service.js";
import { expect, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Brand } from "effect";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { currentEdges, hostID, observationKey, recordEdge } from "./state.js";
import { memoryStorage } from "./fixture-state.js";
import { admitNative } from "./local.js";
import { holdAdmission, withAdmissions } from "./admission.js";

test("continuing a grouped child preserves only its own current group", async () => {
  const storage = memoryStorage();
  const sdk = OpenCode.make({ baseUrl: "http://sessions.invalid" });
  const ctx: Context = {
    ...memoryContext(),
    storage,
    session: {
      ...sdk.session,
      wait: sdk.experimental.session.wait,
      instructions: sdk.experimental.session.instructions,
      hook: async () => {
        throw new Error("Unexpected session hook");
      },
      get: async ({ sessionID }) => ({
        id: sessionID,
        projectID: "project",
        location: { directory: "/fixture" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 0, updated: 0 },
      }),
    },
  };
  const context = (parent: string, call: string) =>
    ({
      tool: {
        call: () => {
          throw new Error("Unexpected nested tool call");
        },
      },
      sessionID: Brand.nominal<ToolContext["sessionID"]>()(parent),
      messageID: Brand.nominal<ToolContext["messageID"]>()(call),
      id: Brand.nominal<ToolContext["id"]>()(call),
      signal: new AbortController().signal,
      agent: Brand.nominal<ToolContext["agent"]>()("worker"),
      progress: async () => {},
    }) satisfies ToolContext;
  const record = (parent: string, call: string, group?: string) =>
    recordEdge(ctx, context(parent, call), "child", group === undefined ? {} : { group });

  const initial = await record("parent", "one", "review");
  const continued = await record("parent", "two");
  expect(continued.group).toBe("review");
  expect(
    (await currentEdges(ctx)).find((edge) => edge.operationID === continued.operationID)?.group,
  ).toBe("review");
  expect((await record("other-parent", "three")).group).toBeNull();
  await Bun.sleep(2);
  const changed = await record("parent", "five", "followup");
  expect(changed.group).toBe("followup");
  // Legacy storage had edges and policy but no current-operation pointer.
  await storage.remove(observationKey(initial, await hostID(ctx)));
  expect((await record("parent", "six")).group).toBe("followup");
});

for (const fails of [false, true])
  test(`native admission joins metadata while foreground execution continues${fails ? " and releases its lease after iterator failure" : ""}`, async () => {
    const enqueued = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const returning = Promise.withResolvers<void>();
    const returned = Promise.withResolvers<void>();
    const foreground = Promise.withResolvers<void>();
    const failure = new Error("Native admission iterator return failed");
    const service = await fakeOwnService(() => Response.json({ data: [] }));
    let execution: Promise<string> | undefined;
    let outcome: Promise<unknown> | undefined;
    let track!: (id: string, metadata?: () => Promise<unknown>) => Promise<void>;
    let done = false;
    let settled = false;
    let returningStarted = false;
    let lateWrites = 0;
    const child = `metadata-child-${fails}`;
    const writeMetadata = async () => {
      entered.resolve();
      await release.promise;
    };
    try {
      const client = await ownService();
      client.event.subscribe = async function* () {
        try {
          yield { type: "server.connected", data: {} };
          await enqueued.promise;
          yield {
            type: "session.inbox.enqueued",
            data: { sessionID: child, inboxID: "new-input", item: { type: "user" } },
          };
        } finally {
          returningStarted = true;
          returning.resolve();
          await returned.promise;
        }
      };
      outcome = admitNative((record) => {
        track = record;
        return (execution = (async () => {
          await track(child, writeMetadata);
          await foreground.promise;
          done = true;
          return "native finished";
        })());
      }).then(
        (value) => {
          settled = true;
          return value;
        },
        (error: unknown) => {
          settled = true;
          return error;
        },
      );
      await entered.promise;
      enqueued.resolve();
      await Bun.sleep(50);
      expect(settled).toBe(false);
      expect(returningStarted).toBe(false);
      release.resolve();
      await returning.promise;
      expect(done).toBe(false);
      if (fails) returned.reject(failure);
      else returned.resolve();
      const result = await outcome;
      if (fails) expect(result).toBeInstanceOf(AggregateError);
      else expect(result).toEqual({ execution });
      expect(done).toBe(false);
      const unlock = await holdAdmission(child, AbortSignal.timeout(1000));
      await unlock();
      await track(child, async () => {
        lateWrites++;
      });
      expect(lateWrites).toBe(0);
      foreground.resolve();
      expect(await execution).toBe("native finished");
    } finally {
      enqueued.resolve();
      release.resolve();
      returned.resolve();
      foreground.resolve();
      await outcome;
      await execution?.catch(() => undefined);
      await service.close();
    }
  });

test("canceling an unproved native admission retains parent and child leases until execution settles", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const caller = new AbortController();
  const parent = "cancel-tail-parent";
  const child = "cancel-tail-child";
  const service = await fakeOwnService(() => Response.json({ data: [] }));
  let settled = false;
  let outcome: Promise<unknown> | undefined;
  try {
    const client = await ownService();
    client.event.subscribe = async function* (options) {
      const signal = options.signal ?? AbortSignal.abort();
      yield { type: "server.connected", data: {} };
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    };
    outcome = withAdmissions(
      [parent],
      () =>
        admitNative(async (track) => {
          await track(child);
          entered.resolve();
          // Native's admit/wake tail can finish after the caller stops waiting.
          await release.promise;
        }, caller.signal),
      caller.signal,
    ).then(
      (value) => {
        settled = true;
        return value;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await entered.promise;
    caller.abort();
    const acquired = await Promise.all(
      [parent, child].map(async (id) => {
        try {
          const unlock = await holdAdmission(id, AbortSignal.timeout(200));
          await unlock();
          return true;
        } catch (error) {
          expect(error).toMatchObject({ name: "TimeoutError" });
          return false;
        }
      }),
    );
    expect({ acquired, settled }).toEqual({ acquired: [false, false], settled: false });
    release.resolve();
    expect(await outcome).toMatchObject({ name: "AbortError" });
    for (const id of [parent, child]) {
      const unlock = await holdAdmission(id, AbortSignal.timeout(1000));
      await unlock();
    }
  } finally {
    release.resolve();
    await outcome;
    await service.close();
  }
});
