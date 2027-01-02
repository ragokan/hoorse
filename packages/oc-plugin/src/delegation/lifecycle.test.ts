import { memoryContext } from "../runtime/fixtures/storage.js";
import { fakeOwnService } from "./fixture-own-service.js";
import { expect, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Brand } from "effect";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import { standIn } from "../../test-utils/stand-in";
import { currentEdges, hostID, observationKey, recordEdge } from "./state.js";
import { memoryStorage, readOnlySessions } from "./fixture-state.js";
import { holdAdmission } from "./admission.js";
import { createDelegation } from "./tools.js";

const toolContext = (parent: string, call: string) =>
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

test("continuing a grouped child preserves only its own current group", async () => {
  const storage = memoryStorage();
  const ctx: Context = {
    ...memoryContext(),
    storage,
    session: readOnlySessions(),
  };
  const record = (parent: string, call: string, group?: string) =>
    recordEdge(ctx, toolContext(parent, call), "child", group === undefined ? {} : { group });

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

test("a caller that gives up during a launch keeps the parent and child locks until native settles", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const caller = new AbortController();
  const parent = "cancel-tail-parent";
  const child = "cancel-tail-child";
  const service = await fakeOwnService(() => Response.json({ data: [] }));
  let settled = false;
  let outcome: Promise<unknown> | undefined;
  try {
    const delegation = await createDelegation({
      ...memoryContext(),
      location: standIn<Context["location"]>({ directory: "/project" }),
      session: { ...readOnlySessions(), hook: async () => ({ dispose: async () => {} }) },
    });
    const launch = delegation.wrap(
      standIn<Info>({
        description: "native",
        execute: async (_input: unknown, context: ToolContext) => {
          await context.progress({ sessionID: child });
          entered.resolve();
          // Native's admit and wake can finish after the caller stops waiting.
          await release.promise;
          return { content: "running" };
        },
      }),
    );
    outcome = launch
      .execute(
        { agent: "worker", description: "Held", prompt: "Wait" },
        { ...toolContext(parent, "cancel"), signal: caller.signal },
      )
      .then(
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
