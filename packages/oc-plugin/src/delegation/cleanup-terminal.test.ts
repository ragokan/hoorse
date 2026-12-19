import { beforeEach, expect, mock, test } from "bun:test";
import { memoryContext } from "../runtime/fixtures/storage.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { SessionInfo } from "@opencode/client";
import type { Edge } from "./state";

const now = 1_000_000;
const window = 600_000;
const sessions = new Map<string, SessionInfo>();
const recorded: Pick<Edge, "sessionID" | "kind">[] = [];
const active: Record<string, object> = {};
const pending = new Map<string, { forms?: object[]; permissions?: object[]; inbox?: object[] }>();
const values = new Map<string, unknown>();
const scheduled = new Set<string>();
let storageFailure = false;
const archives: { expectedTreeRevision?: string }[] = [];
let resumeOnPendingRead = false;

const client = {
  experimental: {
    job: { list: async () => [] },
    automation: {
      list: async ({ sessionID }: { sessionID: string }) =>
        scheduled.has(sessionID) ? [{ status: "active" }] : [],
    },
  },
  session: {
    list: async () => ({ data: [...sessions.values()], cursor: { next: null } }),
    active: async () => active,
    get: async ({ sessionID }: { sessionID: string }) => structuredClone(sessions.get(sessionID)),
    form: {
      list: async ({ sessionID }: { sessionID: string }) => {
        if (resumeOnPendingRead) {
          const child = sessions.get(sessionID)!;
          // Native keeps the old outcome/idle while a later execution is running.
          child.time.busy = now;
        }
        return pending.get(sessionID)?.forms ?? [];
      },
    },
    inbox: {
      list: async ({ sessionID }: { sessionID: string }) => pending.get(sessionID)?.inbox ?? [],
    },
  },
  permission: {
    list: async ({ sessionID }: { sessionID: string }) => pending.get(sessionID)?.permissions ?? [],
  },
};

await mock.module("./service.js", () => ({ ownService: async () => client }));
await mock.module("./state.js", () => ({
  edges: async () => recorded,
  hostID: async () => "host",
}));
await mock.module("./ancestry.js", () => ({
  subtree: async (id: string) =>
    [...sessions.values()]
      .filter((child) => child.parentID === id)
      .map((child) => structuredClone(child)),
}));
await mock.module("./attention.js", () => ({ isAttentionNotice: () => false }));
await mock.module("./archive-error.js", () => ({
  ArchiveError: class extends Error {},
  archiveProblem: async () => {},
}));
await mock.module("./archive-tree.js", () => ({
  archive: async (input: { expectedTreeRevision?: string }) => {
    archives.push(input);
    return input.expectedTreeRevision === undefined
      ? {
          status: "confirmation-required",
          expectedTreeRevision: "exact-tree-revision",
          inspection: { sessions: [] },
        }
      : { status: "archived" };
  },
}));

const { sweep } = await import("./cleanup");
const base = memoryContext(values);
const ctx: Context = {
  ...base,
  storage: {
    ...base.storage,
    get: async (key: string) => {
      if (storageFailure && key.startsWith("claude/auto-resume/"))
        throw new Error("storage unavailable");
      return base.storage.get(key);
    },
  },
};

function seed(id = "child", outcome: SessionInfo["outcome"] = "failed", parentID = "parent") {
  const session: SessionInfo = {
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    id,
    parentID,
    projectID: "project",
    location: { directory: "/cleanup" },
    outcome,
    time: { created: 1, updated: 1, idle: now - window },
  };
  sessions.set(id, session);
  recorded.push({ sessionID: id, kind: "native" });
  return session;
}

beforeEach(() => {
  sessions.clear();
  recorded.length = 0;
  archives.length = 0;
  pending.clear();
  values.clear();
  scheduled.clear();
  storageFailure = false;
  for (const id of Object.keys(active)) delete active[id];
  resumeOnPendingRead = false;
});

async function run() {
  const original = Date.now;
  Date.now = () => now;
  try {
    await sweep(ctx, window, new AbortController().signal);
  } finally {
    Date.now = original;
  }
}

function recovery(id: string, extra: Record<string, unknown> = {}) {
  values.set(`claude/auto-resume/${id}`, { scheduleID: "", inputID: "input", busyAt: 1, ...extra });
}

test("failed recovery admission without a native row holds its tree", async () => {
  seed("child", "failed");
  recovery("child");
  await run();
  expect(archives).toHaveLength(0);
  values.delete("claude/auto-resume/child");
  await run();
  expect(archives).toHaveLength(2);
});

test("a pending descendant recovery holds both it and its failed ancestor", async () => {
  seed();
  seed("descendant", "interrupted", "child");
  recovery("descendant");
  await run();
  expect(archives).toHaveLength(0);
});

test("successful child waits for recovery completion even with an inactive native row", async () => {
  seed("child", "succeeded");
  recovery("child", { scheduleID: "aut_existing" });
  await run();
  expect(archives).toHaveLength(0);
  values.delete("claude/auto-resume/child");
  await run();
  expect(archives).toHaveLength(2);
});

for (const outcome of ["failed", "interrupted"] as const)
  test(`${outcome} inactive existing recovery row does not hold`, async () => {
    seed("child", outcome);
    recovery("child", { scheduleID: "aut_existing" });
    await run();
    expect(archives).toHaveLength(2);
  });

for (const flag of ["cancelled", "released"] as const)
  for (const outcome of ["succeeded", "failed"] as const)
    test(`${flag} ${outcome} recovery admission does not hold`, async () => {
      seed("child", outcome);
      recovery("child", { [flag]: true });
      await run();
      expect(archives).toHaveLength(2);
    });

test("an active native row still holds a failed child with an existing pointer", async () => {
  seed();
  recovery("child", { scheduleID: "aut_existing" });
  scheduled.add("child");
  await run();
  expect(archives).toHaveLength(0);
  scheduled.clear();
  await run();
  expect(archives).toHaveLength(2);
});

test("recovery storage errors fail closed", async () => {
  seed();
  storageFailure = true;
  await run();
  expect(archives).toHaveLength(0);
  storageFailure = false;
  await run();
  expect(archives).toHaveLength(2);
});

test("a terminal failed child archives only after the ten-minute idle window", async () => {
  const child = seed("child", "failed");
  child.time.idle!++;
  await run();
  expect(archives).toHaveLength(0);
  child.time.idle!--;
  await run();
  expect(archives.map((input) => input.expectedTreeRevision)).toEqual([
    undefined,
    "exact-tree-revision",
  ]);
});

for (const kind of ["forms", "permissions", "inbox"] as const)
  test(`a failed child with pending ${kind} is retained`, async () => {
    seed();
    pending.set("child", { [kind]: [{}] });
    await run();
    expect(archives).toHaveLength(0);
    pending.clear();
    await run();
    expect(archives).toHaveLength(2);
  });

test("a busy descendant holds its failed ancestor", async () => {
  seed();
  seed("descendant", "interrupted", "child");
  active.descendant = {};
  await run();
  expect(archives).toHaveLength(0);
  delete active.descendant;
  await run();
  expect(archives).toHaveLength(4);
});

test("a stored archive exemption on a child or descendant is ignored", async () => {
  seed();
  seed("descendant", "failed", "child");
  Object.assign(recorded[0], { permanent: true });
  Object.assign(recorded[1], { permanent: true });
  await run();
  expect(archives).toHaveLength(4);
});

for (const id of ["child", "descendant"])
  test(`a newer unfinished execution on the ${id} cannot reuse its old outcome`, async () => {
    seed();
    seed("descendant", "succeeded", "child");
    sessions.get(id)!.time.busy = now - window + 1;
    await run();
    expect(archives).toHaveLength(id === "child" ? 2 : 0);
  });

test("a failed child re-prompted during pending-input reads is retained by the idle recheck", async () => {
  seed();
  resumeOnPendingRead = true;
  await run();
  expect(archives).toHaveLength(0);
  resumeOnPendingRead = false;
  seed();
  await run();
  expect(archives).toHaveLength(2);
});
