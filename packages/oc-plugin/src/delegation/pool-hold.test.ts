import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { holdOrRelease, POOL_HOLD_NAME, recordCooldown } from "./pool-hold.js";

const now = 1_000_000;
const parentID = "ses_parent";
const key = `delegation/pool-hold/${parentID}`;
interface Item {
  id: string;
  type: "user" | "synthetic";
  payload: { text: string; metadata?: Record<string, unknown> };
}
const report = (id: string, state = "error"): Item => ({
  id,
  type: "synthetic",
  payload: {
    text: `<background-result kind="subagent" id="${id}" state="${state}">`,
    metadata: { source: "subagent", childID: id, state },
  },
});

function harness(
  fail: { set?: number; create?: boolean; remove?: string; synthetic?: boolean } = {},
) {
  const storage = new Map<string, unknown>();
  const inbox: Item[] = [];
  const automations = new Map<string, { at: string; name: string }>();
  const interrupts: string[] = [];
  let sets = 0;
  const ctx = {
    storage: {
      get: async (k: string) => storage.get(k),
      set: async (k: string, value: unknown) => {
        if (k === key && ++sets === fail.set) throw new Error("storage write failed");
        storage.set(k, structuredClone(value));
      },
      remove: async (k: string) => void storage.delete(k),
    },
    experimental: {
      automation: {
        create: async (input: { name: string; trigger: { at: string } }) => {
          if (fail.create) throw new Error("automation create failed");
          const id = `aut_${automations.size + 1}`;
          automations.set(id, { at: input.trigger.at, name: input.name });
          return { id };
        },
        delete: async ({ automationID }: { automationID: string }) =>
          void automations.delete(automationID),
      },
    },
  } as unknown as Plugin.Context;
  const client = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        ...(sessionID === parentID ? {} : { parentID }),
        model: { providerID: "claude-agent", id: "sonnet" },
        time: {},
      }),
      inbox: { list: async () => structuredClone(inbox) },
      synthetic: async (input: {
        id: string;
        text: string;
        metadata?: Record<string, unknown>;
      }) => {
        if (fail.synthetic) throw new Error("readmit failed");
        if (inbox.some((item) => item.id === input.id))
          throw { _tag: "SessionSyntheticConflictError" };
        inbox.push({
          id: input.id,
          type: "synthetic",
          payload: { text: input.text, metadata: input.metadata },
        });
      },
      interrupt: async ({ sessionID }: { sessionID: string }) => {
        interrupts.push(sessionID);
        return { interrupted: true };
      },
    },
    request: async (method: string, path: string) => {
      const id = decodeURIComponent(path.split("/").at(-1)!);
      if (method === "DELETE" && id === fail.remove) throw new Error("inbox delete failed");
      const index = inbox.findIndex((item) => item.id === id);
      if (index >= 0) inbox.splice(index, 1);
    },
  } as unknown as OwnServiceClient;
  const deps = { ctx, client, now: () => now };
  return { storage, inbox, automations, interrupts, deps, ids: () => inbox.map((item) => item.id) };
}

const cooling = { until: now + 3_600_000, reports: [] };

test("a report in an active cooldown is stored, scheduled, removed and its run stopped", async () => {
  const h = harness();
  h.storage.set(key, cooling);
  h.inbox.push(report("msg_a"));
  expect(await holdOrRelease(h.deps, parentID)).toBe(true);
  expect(h.ids()).toEqual([]);
  expect(h.interrupts).toEqual([parentID]);
  expect([...h.automations.values()]).toEqual([
    { name: POOL_HOLD_NAME, at: new Date(cooling.until).toISOString() },
  ]);
  expect(h.storage.get(key)).toMatchObject({ automationID: "aut_1", reports: [{ id: "msg_a" }] });

  // A sibling's report in the same cooldown folds into the same wake.
  h.inbox.push(report("msg_b"));
  expect(await holdOrRelease(h.deps, parentID)).toBe(true);
  expect(h.automations.size).toBe(1);
  expect(h.storage.get(key)).toMatchObject({ reports: [{ id: "msg_a" }, { id: "msg_b" }] });
});

for (const [name, fail] of [
  ["the store write", { set: 1 }],
  ["the wake's creation", { create: true }],
  ["the wake's store write", { set: 2 }],
] as const)
  test(`a failure of ${name} delivers normally`, async () => {
    const h = harness(fail);
    h.storage.set(key, cooling);
    h.inbox.push(report("msg_a"));
    expect(await holdOrRelease(h.deps, parentID)).toBe(false);
    expect(h.ids()).toEqual(["msg_a"]);
    expect(h.interrupts).toEqual([]);
    expect(h.automations.size).toBe(0);
    expect(h.storage.get(key)).toEqual(cooling);
  });

test("a failed inbox removal puts back what it removed and delivers normally", async () => {
  const h = harness({ remove: "msg_b" });
  h.storage.set(key, cooling);
  h.inbox.push(report("msg_a"), report("msg_b"));
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids().toSorted()).toEqual(["msg_a", "msg_b"]);
  expect(h.interrupts).toEqual([]);
  expect(h.automations.size).toBe(0);
  expect(h.storage.get(key)).toEqual(cooling);
});

test("a failed readmit keeps what left the inbox in the store for the next step", async () => {
  const fail: { remove?: string; synthetic?: boolean } = { remove: "msg_b", synthetic: true };
  const h = harness(fail);
  h.storage.set(key, cooling);
  h.inbox.push(report("msg_a"), report("msg_b"));
  // msg_a left the inbox, then msg_b's removal failed and msg_a could not be put back either.
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids()).toEqual(["msg_b"]);
  expect(h.storage.get(key)).toMatchObject({
    automationID: "aut_1",
    reports: [{ id: "msg_a" }, { id: "msg_b" }],
  });
  expect(h.automations.size).toBe(1);
  delete fail.remove;
  delete fail.synthetic;
  h.inbox.push({ id: "msg_user", type: "user", payload: { text: "What now?" } });
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids()).toEqual(["msg_user", "msg_a", "msg_b"]);
  expect(h.storage.has(key)).toBe(false);
  expect(h.automations.size).toBe(0);
});

test("a user prompt during the hold goes through with the held reports", async () => {
  const h = harness();
  h.storage.set(key, cooling);
  h.inbox.push(report("msg_a"));
  await holdOrRelease(h.deps, parentID);
  h.inbox.push({ id: "msg_user", type: "user", payload: { text: "What now?" } });
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids()).toEqual(["msg_user", "msg_a"]);
  expect(h.interrupts).toEqual([parentID]);
  expect(h.automations.size).toBe(0);
  expect(h.storage.has(key)).toBe(false);
});

test("a recovered child's report is not held and follows the held reports it brings along", async () => {
  const h = harness();
  h.storage.set(key, cooling);
  h.inbox.push(report("msg_a"));
  await holdOrRelease(h.deps, parentID);
  h.inbox.push(report("msg_done", "completed"));
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids()).toEqual(["msg_a", "msg_done"]);
  expect(h.automations.size).toBe(0);
  expect(h.storage.has(key)).toBe(false);
});

test("a release interrupted while the later reports step out loses none of them", async () => {
  const fail: { remove?: string } = {};
  const h = harness(fail);
  h.storage.set(key, cooling);
  h.inbox.push(report("msg_a"));
  await holdOrRelease(h.deps, parentID);
  h.inbox.push(report("msg_done", "completed"));
  fail.remove = "msg_done";
  await expect(holdOrRelease(h.deps, parentID)).rejects.toThrow("inbox delete failed");
  expect(h.ids()).toEqual(["msg_done"]);
  expect(h.storage.get(key)).toMatchObject({ reports: [{ id: "msg_a" }, { id: "msg_done" }] });
  delete fail.remove;
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids()).toEqual(["msg_a", "msg_done"]);
  expect(h.storage.has(key)).toBe(false);
});

test("the wake replaces its own text with the held reports", async () => {
  const h = harness();
  h.storage.set(key, cooling);
  h.inbox.push(report("msg_a"), report("msg_b"));
  await holdOrRelease(h.deps, parentID);
  h.inbox.push({
    id: "msg_wake",
    type: "synthetic",
    payload: { text: "wake", metadata: { source: "automation", automation: { id: "aut_1" } } },
  });
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids()).toEqual(["msg_a", "msg_b"]);
  expect(h.storage.has(key)).toBe(false);
  expect(h.interrupts).toHaveLength(1);
});

test("without an active cooldown the reports are delivered", async () => {
  const h = harness();
  h.storage.set(key, { until: now - 1, reports: [] });
  h.inbox.push(report("msg_a"));
  expect(await holdOrRelease(h.deps, parentID)).toBe(false);
  expect(h.ids()).toEqual(["msg_a"]);
  expect(h.storage.has(key)).toBe(false);
});

test("only a refusal with a reset time records the parent's cooldown", async () => {
  const refusal = (message: string) => ({ type: "provider.unknown", message });
  const h = harness();
  await recordCooldown(h.deps, "ses_child", refusal("cc-proxy: all accounts are spent"));
  expect(h.storage.has(key)).toBe(false);
  await recordCooldown(h.deps, "ses_child", refusal("Rate limited, try later"));
  expect(h.storage.has(key)).toBe(false);
  await recordCooldown(
    h.deps,
    "ses_child",
    refusal("cc-proxy: all accounts are spent; retry in 30 seconds"),
  );
  const until = (h.storage.get(key) as { until: number }).until;
  expect(until).toBeGreaterThanOrEqual(now + 90_000);
  expect(until).toBeLessThanOrEqual(now + 120_000);
});
