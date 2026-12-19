import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { Schema } from "effect";
import { memoryContext } from "../runtime/fixtures/storage";
import type { AutomationInfo, SessionInfo } from "@opencode/client";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { testEdge } from "./fixture-state";
import type { Edge } from "./state";
// Shared scratch root under /tmp; mkdtemp does not create parents (GitHub runners lack it).
await mkdir("/tmp/opencode", { recursive: true });

// Only native/service side effects are doubled: traversal, locks, inspection revision,
// confirmation and archive commit all run through the production implementation.
const scratch = await mkdtemp("/tmp/opencode/archive-automatic-");
const now = 1_000_000;
const idleWindow = 600_000;
const sessions = new Map<string, SessionInfo>();
const recorded: Edge[] = [];
const values = new Map<string, Schema.Json>();
const archiveWrites: string[] = [];
const nativeWrites: string[] = [];
const schedules = new Map<string, AutomationInfo[]>();
const scheduleErrors = new Map<string, unknown>();
const scheduleReads: string[] = [];
const active: Record<string, object> = {};
let activeReads = 0;
/** A work read brackets the job list with two `session.active` reads. */
const readsPerWork = 2;
/** OpenCode's process-wide job list, and how reading it fails. */
let jobs: Record<string, unknown>[] = [];
let jobFailure: unknown;
const job = (sessionID: string) => ({
  kind: "shell",
  id: "job-" + sessionID,
  sessionID,
  status: "running",
  time: { started: 1 },
});
let createRecoveryAtActiveRead = 0;
/** The `session.active` call a whole new turn (busy, a job, idle) is applied just before. */
let turnBeforeActiveRead = 0;
let createRecoveryAfterSnapshotRead = false;
let injectedAfterSnapshotRead = false;
let storageFailure = false;

const client = {
  session: {
    list: async ({ parentID, archived }: { parentID?: string; archived: boolean }) => ({
      data: [...sessions.values()]
        .filter(
          (session) =>
            (parentID === undefined || session.parentID === parentID) &&
            (session.time.archived !== undefined) === archived,
        )
        .map((session) => structuredClone(session)),
      cursor: { next: null },
    }),
    get: async ({ sessionID }: { sessionID: string }) => {
      const session = sessions.get(sessionID);
      if (!session) throw { _tag: "SessionNotFoundError" };
      return structuredClone(session);
    },
    active: async () => {
      activeReads++;
      if (activeReads === createRecoveryAtActiveRead) recovery("ancestor");
      if (activeReads === turnBeforeActiveRead) fullTurn("ancestor");
      return active;
    },
    form: { list: async () => [] },
    inbox: { list: async () => [] },
    interrupt: async () => {
      nativeWrites.push("interrupt");
      return { interrupted: false };
    },
    update: async ({ sessionID, archived }: { sessionID: string; archived: boolean }) => {
      expect(archived).toBe(true);
      sessions.get(sessionID)!.time.archived = now;
      archiveWrites.push(sessionID);
      nativeWrites.push(`update:${sessionID}`);
    },
  },
  permission: { list: async () => [] },
  experimental: {
    job: {
      list: async () => {
        if (jobFailure !== undefined) throw jobFailure;
        return structuredClone(jobs);
      },
    },
    automation: {
      list: async (input: { sessionID: string }) => {
        // Native resolves the session's Location; callers must not pass a Location override.
        expect(Object.keys(input)).toEqual(["sessionID"]);
        scheduleReads.push(input.sessionID);
        if (scheduleErrors.has(input.sessionID)) throw scheduleErrors.get(input.sessionID);
        return structuredClone(schedules.get(input.sessionID) ?? []);
      },
    },
  },
};

await mock.module("./service.js", () => ({ ownService: async () => client }));
await mock.module("./state.js", () => ({
  edges: async () => recorded,
  hostID: async () => "host",
}));
await mock.module("./attention.js", () => ({ isAttentionNotice: () => false }));
await mock.module("./wake.js", () => ({ retireInputNotices: async () => {} }));
const { archive } = await import("./archive-tree");
const { sweep } = await import("./cleanup");
const base = memoryContext();
const ctx = {
  ...base,
  options: { autoArchiveAfterMs: idleWindow },
  storage: {
    ...base.storage,
    get: async (key: string) => {
      if (storageFailure && key.startsWith("claude/auto-resume/"))
        throw new Error("storage unavailable");
      const result = structuredClone(values.get(key));
      if (
        createRecoveryAfterSnapshotRead &&
        !injectedAfterSnapshotRead &&
        scheduleReads.filter((id) => id === "ancestor").length >= 3 &&
        key === "claude/auto-resume/ancestor"
      ) {
        injectedAfterSnapshotRead = true;
        recovery("ancestor");
      }
      return result;
    },
    scan: async ({ prefix }: { prefix: string }) => ({
      entries: [...values]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value: structuredClone(value) })),
    }),
    set: async (key: string, value: Schema.Json) => {
      values.set(key, structuredClone(value));
    },
    remove: async (key: string) => {
      values.delete(key);
    },
  },
};

function seed(id = "ancestor", outcome: SessionInfo["outcome"] = "failed", parentID = "parent") {
  const session: SessionInfo = {
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    id,
    parentID,
    projectID: "project",
    location: { directory: join(scratch, id) },
    outcome,
    time: { created: 1, updated: 1, idle: now - idleWindow },
  };
  sessions.set(id, session);
  recorded.push(
    testEdge({
      sessionID: id,
      parentSessionID: parentID,
      operationID: `operation-${id}`,
      kind: "native",
      createdAt: 1,
    }),
  );
  return session;
}

/** A turn that begins, starts a long job and ends, all inside one gap between two reads. */
function fullTurn(id: string) {
  const session = sessions.get(id)!;
  session.time = { ...session.time, busy: now - 50, idle: now - 40, updated: now - 40 };
  jobs = [
    { kind: "shell", id: `job-${id}`, sessionID: id, status: "running", time: { started: 1 } },
  ];
}

function schedule(status: AutomationInfo["status"]): AutomationInfo {
  return {
    id: "aut_test",
    name: "Continue later",
    projectID: "prj_test",
    directory: "/test",
    status,
    trigger: { type: "every", every: "1 hour" },
    tz: "UTC",
    action: { type: "prompt", prompt: "Continue later", to: { session: "ses_test" } },
    runCount: 0,
    time: { created: 1, updated: 1 },
  };
}

function recovery(id: string, extra: Record<string, Schema.Json> = {}) {
  values.set(`claude/auto-resume/${id}`, { scheduleID: "", inputID: "input", busyAt: 1, ...extra });
}

async function atNow<T>(run: () => Promise<T>) {
  const original = Date.now;
  Date.now = () => now;
  try {
    return await run();
  } finally {
    Date.now = original;
  }
}

const runSweep = () => atNow(() => sweep(ctx, idleWindow, new AbortController().signal));

/** Inspects `id` automatically, runs `between`, then confirms with the inspected revision. */
async function confirm(id: string, between?: () => void) {
  return atNow(async () => {
    const input = { ctx, mode: "automatic" as const };
    const inspected = await archive({ ...input, target: sessions.get(id)! });
    expect(inspected.status).toBe("confirmation-required");
    if (inspected.status !== "confirmation-required") throw new Error("Expected inspection");
    between?.();
    return archive({
      ...input,
      target: sessions.get(id)!,
      expectedTreeRevision: inspected.expectedTreeRevision,
    });
  });
}

beforeEach(() => {
  sessions.clear();
  recorded.length = 0;
  values.clear();
  archiveWrites.length = 0;
  nativeWrites.length = 0;
  schedules.clear();
  scheduleErrors.clear();
  scheduleReads.length = 0;
  activeReads = 0;
  jobs = [];
  jobFailure = undefined;
  createRecoveryAtActiveRead = 0;
  turnBeforeActiveRead = 0;
  createRecoveryAfterSnapshotRead = false;
  injectedAfterSnapshotRead = false;
  storageFailure = false;
  for (const id of Object.keys(active)) delete active[id];
});

test(`final revalidation holds a recovery admitted during the last native reads`, async () => {
  const target = seed();
  await expect(
    confirm(target.id, () => {
      // Confirmation inspects once, then commit revalidates with fresh native reads.
      createRecoveryAtActiveRead = activeReads + 2 * readsPerWork;
    }),
  ).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(activeReads).toBe(createRecoveryAtActiveRead);
  expect(archiveWrites).toEqual([]);
  expect(nativeWrites).toEqual([]);
});

test(`final revalidation holds a whole turn that falls between its job read and second active read`, async () => {
  const target = seed();
  await expect(
    confirm(target.id, () => {
      // A single session's commit reads its work four times: the confirmation's own inspection,
      // then three revalidations (the commit, then twice around retiring its notices). The last
      // is the final guard before the native write, so the turn falls there: its active read, its
      // job read, the whole turn, then its second active read. All three reads miss it, and the
      // session metadata it was judged by was read before the first.
      turnBeforeActiveRead = activeReads + 4 * readsPerWork;
    }),
  ).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(activeReads).toBe(turnBeforeActiveRead);
  expect(archiveWrites).toEqual([]);
  expect(nativeWrites).toEqual([]);
});

test(`final guard rereads recovery after its snapshot storage read`, async () => {
  const target = seed();
  await expect(
    confirm(target.id, () => {
      createRecoveryAfterSnapshotRead = true;
    }),
  ).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(injectedAfterSnapshotRead).toBe(true);
  expect(nativeWrites).toEqual([]);
});

for (const outcome of ["failed", "interrupted"] as const)
  for (const member of ["ancestor", "descendant"])
    test(`${outcome} ${member} pre-row recovery holds automatic tree archive`, async () => {
      seed();
      seed("descendant", outcome, "ancestor");
      sessions.get(member)!.outcome = outcome;
      recovery(member);
      await expect(confirm("ancestor")).rejects.toMatchObject({ code: "automatic_archive_held" });
      expect(archiveWrites).toEqual([]);
    });

test("successful descendant recovery with an existing row holds automatic archive", async () => {
  seed();
  seed("descendant", "succeeded", "ancestor");
  recovery("descendant", { scheduleID: "aut_existing" });
  await expect(confirm("ancestor")).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(archiveWrites).toEqual([]);
});

for (const outcome of ["failed", "interrupted"] as const)
  test(`${outcome} inactive existing row does not hold automatic archive`, async () => {
    seed("ancestor", outcome);
    recovery("ancestor", { scheduleID: "aut_existing" });
    expect(await confirm("ancestor")).toMatchObject({ status: "archived" });
    expect(archiveWrites).toEqual(["ancestor"]);
  });

for (const flag of ["cancelled", "released"] as const)
  test(`${flag} recovery does not hold automatic archive`, async () => {
    seed();
    recovery("ancestor", { [flag]: true });
    expect(await confirm("ancestor")).toMatchObject({ status: "archived" });
    expect(archiveWrites).toEqual(["ancestor"]);
  });

test("automatic archive fails closed on recovery storage errors", async () => {
  seed();
  storageFailure = true;
  await expect(confirm("ancestor")).rejects.toBeDefined();
  expect(archiveWrites).toEqual([]);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

for (const outcome of ["failed", "interrupted"] as const)
  test(`an expired ancestor waits for its ${outcome} descendant's own ten-minute idle deadline`, async () => {
    seed();
    const descendant = seed("descendant", outcome, "ancestor");
    descendant.time.idle = now - idleWindow + 1;
    await runSweep();
    expect(archiveWrites).toEqual([]);
    expect(sessions.get("ancestor")!.time.archived).toBeUndefined();
    expect(descendant.time.archived).toBeUndefined();
    descendant.time.idle--;
    await runSweep();
    expect(archiveWrites).toEqual(["descendant", "ancestor"]);
  });

test(`direct automatic archive enforces the root's own idle deadline`, async () => {
  const root = seed();
  root.time.idle = now - idleWindow + 1;
  await expect(confirm(root.id)).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(archiveWrites).toEqual([]);
  root.time.idle--;
  expect(await confirm(root.id)).toMatchObject({
    status: "archived",
    sessionIDs: [root.id],
  });
  expect(archiveWrites).toEqual([root.id]);
});

for (const outcome of ["failed", "interrupted"] as const)
  test(`automatic archive waits for a deeply nested ${outcome} descendant`, async () => {
    seed();
    seed("middle", "succeeded", "ancestor");
    const leaf = seed("leaf", outcome, "middle");
    leaf.time.idle = now - idleWindow + 1;
    await expect(confirm("ancestor")).rejects.toMatchObject({
      code: "automatic_archive_held",
    });
    expect(archiveWrites).toEqual([]);
    leaf.time.idle--;
    expect(await confirm("ancestor")).toMatchObject({ status: "archived" });
    expect(archiveWrites).toEqual(["leaf", "middle", "ancestor"]);
  });

for (const member of ["ancestor", "descendant"])
  for (const release of ["paused", "done", "deleted"] as const)
    test(`an active schedule on the ${member} holds its tree until ${release}`, async () => {
      seed();
      seed("descendant", "interrupted", "ancestor");
      schedules.set(member, [schedule("active")]);
      await expect(confirm("ancestor")).rejects.toMatchObject({ code: "automatic_archive_held" });
      expect(archiveWrites).toEqual([]);
      if (release === "deleted") schedules.delete(member);
      else schedules.set(member, [schedule(release)]);
      expect(await confirm("ancestor")).toMatchObject({ status: "archived" });
      expect(archiveWrites).toEqual(["descendant", "ancestor"]);
    });

test("disabled automations are session-local", async () => {
  seed("disabled");
  seed("child", "interrupted", "disabled");
  seed("scheduled");
  seed("sibling");
  scheduleErrors.set("disabled", {
    _tag: "ForbiddenError",
    message: "Automations are disabled. Set automations to true in config to enable them.",
  });
  schedules.set("scheduled", [schedule("active")]);
  await runSweep();
  expect(archiveWrites.toSorted()).toEqual(["child", "disabled", "sibling"]);
  expect(scheduleReads).toContain("disabled");
  expect(scheduleReads).toContain("scheduled");
  expect(sessions.get("scheduled")!.time.archived).toBeUndefined();
});

for (const member of ["ancestor", "descendant"])
  test(`unknown schedule errors on the ${member} fail closed without blocking independent cleanup`, async () => {
    seed();
    seed("descendant", "interrupted", "ancestor");
    seed("sibling");
    scheduleErrors.set(member, { _tag: "NativeTransportError" });
    await expect(confirm("ancestor")).rejects.toBeDefined();
    expect(archiveWrites).toEqual([]);
    await runSweep();
    expect(sessions.get(member)!.time.archived).toBeUndefined();
    expect(sessions.get("ancestor")!.time.archived).toBeUndefined();
    expect(sessions.get("sibling")!.time.archived).toBe(now);
  });

test("automatic confirmation rechecks schedules that become active after inspection", async () => {
  const target = seed();
  seed("descendant", "interrupted", "ancestor");
  await atNow(async () => {
    const inspected = await archive({ ctx, target, mode: "automatic" });
    expect(inspected.status).toBe("confirmation-required");
    if (inspected.status !== "confirmation-required") throw new Error("Expected inspection");
    expect(inspected.inspection.sessions).toMatchObject([
      { session: { id: "ancestor" }, scheduled: false },
      { session: { id: "descendant" }, scheduled: false },
    ]);
    schedules.set("descendant", [schedule("active")]);
    await expect(
      archive({
        ctx,
        target,
        mode: "automatic",
        expectedTreeRevision: inspected.expectedTreeRevision,
      }),
    ).rejects.toMatchObject({ code: "automatic_archive_held" });
    expect(archiveWrites).toEqual([]);
  });
});

test("manual archive neither waits for automatic recovery nor reads schedules or recovery storage", async () => {
  const target = seed();
  target.time.idle = now - 1;
  scheduleErrors.set(target.id, { _tag: "NativeTransportError" });
  recovery(target.id);
  storageFailure = true;
  await atNow(async () => {
    const inspected = await archive({ ctx, target });
    expect(inspected.status).toBe("confirmation-required");
    if (inspected.status !== "confirmation-required") throw new Error("Expected inspection");
    expect(inspected.inspection.sessions[0]).not.toHaveProperty("scheduled");
    expect(
      await archive({ ctx, target, expectedTreeRevision: inspected.expectedTreeRevision }),
    ).toMatchObject({ status: "archived", sessionIDs: [target.id] });
  });
  expect(scheduleReads).toEqual([]);
  expect(archiveWrites).toEqual([target.id]);
});

test(`final revalidation holds a job started after inspection`, async () => {
  const target = seed();
  await expect(
    confirm(target.id, () => {
      jobs = [job(target.id)];
    }),
  ).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(archiveWrites).toEqual([]);
});

test("an unreadable job list holds automatic archive until it can be read", async () => {
  seed();
  jobFailure = new Error("connection reset");
  await expect(confirm("ancestor")).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(archiveWrites).toEqual([]);
  jobFailure = undefined;
  expect(await confirm("ancestor")).toMatchObject({ status: "archived" });
});

test("a manual inspection that cannot read the job list is unknown, not running or idle", async () => {
  const target = seed();
  jobFailure = new Error("connection reset");
  await expect(atNow(() => archive({ ctx, target }))).rejects.toMatchObject({ code: "unknown" });
  expect(archiveWrites).toEqual([]);
});

test("the sweep leaves a child with a running job alone and archives its idle sibling", async () => {
  seed("holder");
  seed("sibling");
  jobs = [job("holder")];
  await runSweep();
  expect(sessions.get("holder")!.time.archived).toBeUndefined();
  expect(sessions.get("sibling")!.time.archived).toBe(now);
});
