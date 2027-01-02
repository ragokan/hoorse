import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { Schema } from "effect";
import { memoryContext } from "../runtime/fixtures/storage";
import type { SessionInfo } from "@opencode/client";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { Edge } from "./state";
import { testEdge, testSession } from "./fixture-state";
import { fakeClient } from "./fixture-client.js";
// Shared scratch root under /tmp; mkdtemp does not create parents (GitHub runners lack it).
await mkdir("/tmp/opencode", { recursive: true });

// Exercise the real traversal, admission locks, revision and commit. Only external
// native/storage boundaries are doubled, with deterministic await gates.
const scratch = await mkdtemp("/tmp/opencode/archive-confirmation-");
const now = 1_000_000;
const sessions = new Map<string, SessionInfo>();
const recorded: Edge[] = [];
const values = new Map<string, Schema.Json>();
const active: Record<string, object> = {};
const pending = new Map<string, unknown[]>();
const mutations: string[] = [];
let onPermissionRead: ((id: string) => Promise<void>) | undefined;
let jobFailure: Error | undefined;
let readCount: { inFlight: number; peak: number } | undefined;
async function nativeRead<T>(read: () => T | Promise<T>) {
  const count = readCount;
  if (!count) return read();
  count.peak = Math.max(count.peak, ++count.inFlight);
  try {
    return await read();
  } finally {
    count.inFlight--;
  }
}
const listPending = (kind: string, sessionID: string) =>
  nativeRead(async () => {
    if (kind === "permission") await onPermissionRead?.(sessionID);
    return structuredClone(pending.get(`${kind}/${sessionID}`) ?? []);
  });
const client = fakeClient(sessions, {
  session: {
    get: ({ sessionID }) => nativeRead(async () => structuredClone(sessions.get(sessionID))),
    active: async () => structuredClone(active),
    form: { list: async ({ sessionID }) => listPending("form", sessionID) },
    inbox: { list: async ({ sessionID }) => listPending("inbox", sessionID) },
    interrupt: async ({ sessionID }) => {
      mutations.push(`interrupt/${sessionID}`);
      return { interrupted: false };
    },
    update: async ({ sessionID }) => {
      sessions.get(sessionID)!.time.archived = now;
      mutations.push(`archive/${sessionID}`);
    },
  },
  permission: { list: async ({ sessionID }) => listPending("permission", sessionID) },
  experimental: {
    job: {
      list: async () => {
        if (jobFailure) throw jobFailure;
        return [];
      },
    },
  },
});
await mock.module("./service.js", () => ({ ownService: async () => client }));
await mock.module("./wake.js", () => ({
  retireInputNotices: async (_ctx: unknown, ids: string[]) => {
    for (const id of ids) mutations.push(`retire/${id}`);
  },
}));
const { archive } = await import("./archive-tree");
const base = memoryContext();
const ctx = {
  ...base,
  storage: {
    ...base.storage,
    scan: async ({ prefix }: { prefix: string }) => ({
      entries: recorded
        .map((edge) => ({ key: `delegation/edge/${edge.operationID}`, value: { ...edge } }))
        .filter((entry) => entry.key.startsWith(prefix)),
    }),
    get: async (key: string) => structuredClone(values.get(key)),
    set: async (key: string, value: Schema.Json) => {
      values.set(key, structuredClone(value));
    },
    remove: async (key: string) => {
      values.delete(key);
    },
  },
};
function seed(id = "root", parentID = "parent") {
  const session = testSession({
    id,
    parentID,
    location: { directory: scratch },
    outcome: "failed",
    time: { idle: now - 1 },
  });
  sessions.set(id, session);
  recorded.push(
    testEdge({
      sessionID: id,
      parentSessionID: parentID,
      operationID: `op-${id}`,
      callID: `call-${id}`,
      inputID: `input-${id}`,
      kind: "native",
    }),
  );
  return session;
}
async function confirm(arm: () => void) {
  const invoke = (expectedTreeRevision?: string) =>
    archive({ ctx, target: sessions.get("root")!, expectedTreeRevision });
  const inspected = await invoke();
  if (inspected.status !== "confirmation-required") throw new Error("Expected inspection");
  arm();
  return invoke(inspected.expectedTreeRevision);
}
beforeEach(() => {
  sessions.clear();
  recorded.length = 0;
  values.clear();
  values.set("delegation/host-id", "host");
  pending.clear();
  mutations.length = 0;
  onPermissionRead = undefined;
  jobFailure = undefined;
  readCount = undefined;
  for (const id of Object.keys(active)) delete active[id];
});
afterAll(() => rm(scratch, { recursive: true, force: true }));

const root = () => sessions.get("root")!;

test("large manual archive inspection bounds native reads and includes every session", async () => {
  seed();
  for (let index = 0; index < 90; index++) seed(`child-${index}`, "root");
  const count = (readCount = { inFlight: 0, peak: 0 });
  const inspected = await archive({ ctx, target: root() });
  if (inspected.status !== "confirmation-required") throw new Error("Expected inspection");
  expect(inspected.inspection.sessions.map(({ session }) => session.id).sort()).toEqual(
    [...sessions.keys()].sort(),
  );
  expect(count.peak).toBeLessThanOrEqual(16);
  expect(mutations).toEqual([]);
});

test("a failed native permission read still refuses manual archive confirmation", async () => {
  seed();
  seed("child", "root");
  const failure = new Error("Native API transport failed");
  await expect(
    confirm(() => {
      onPermissionRead = async (id) => {
        if (id === "child") throw failure;
      };
    }),
  ).rejects.toBe(failure);
  expect(mutations).toEqual([]);
});

test("manual archive interrupts each member it archives, over a leftover notice", async () => {
  seed();
  pending.set("inbox/root", [{ notice: true }]);
  expect(await confirm(() => {})).toMatchObject({ status: "archived", sessionIDs: ["root"] });
  expect(mutations).toContain("interrupt/root");
  expect(mutations).toContain("archive/root");
});

test("a changed revision still refuses before mutation", async () => {
  seed();
  await expect(
    confirm(() => {
      sessions.get("root")!.title = "Changed during confirmation";
    }),
  ).rejects.toMatchObject({ code: "stale_revision" });
  expect(mutations).toEqual([]);
});

test("a manual inspection that cannot read the job list is unknown, not running or idle", async () => {
  seed();
  jobFailure = new Error("connection reset");
  await expect(archive({ ctx, target: root() })).rejects.toMatchObject({ code: "unknown" });
  expect(mutations).toEqual([]);
});
