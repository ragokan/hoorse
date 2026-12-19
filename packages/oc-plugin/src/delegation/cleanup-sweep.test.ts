import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { memoryContext } from "../runtime/fixtures/storage.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { SessionInfo } from "@opencode/client";
import type { Edge } from "./state";
import { captureDiagnostics, captureProblems } from "../runtime/fixtures/problems";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
// Shared scratch root under /tmp; mkdtemp does not create parents (GitHub runners lack it).
await mkdir("/tmp/opencode", { recursive: true });

const scratch = await mkdtemp("/tmp/opencode/cleanup-sweep-fixture-");
const now = 1_000_000;
const window = 600_000;
const sessions = new Map<string, SessionInfo>();
const recorded: Pick<
  Edge,
  "parentSessionID" | "operationID" | "createdAt" | "sessionID" | "kind"
>[] = [];
const values = new Map<string, unknown>();
let problems = captureProblems();
let diagnostics = captureDiagnostics();
const schedules = new Set<string>();
const lateForms = new Set<string>();
const preliminaryForms = new Set<string>();
const held = new Set<string>();
const writes: string[] = [];
const requests: { method: string; sessionID?: string; parentID?: string }[] = [];
let onRequest: ((method: string, sessionID?: string) => void) | undefined;
let failArchivedPage = false;

function count(method: string, sessionID?: string, parentID?: string) {
  requests.push({ method, sessionID, parentID });
  onRequest?.(method, sessionID);
}

const client = {
  session: {
    list: async ({
      parentID,
      archived,
      cursor,
      limit = 100,
    }: {
      parentID?: string;
      archived?: boolean;
      cursor?: string;
      limit?: number;
    }) => {
      count("session.list", undefined, parentID);
      if (failArchivedPage && archived === true && cursor !== undefined)
        throw Object.assign(new Error("private catalog failure"), {
          _tag: "ServiceUnavailableError",
        });
      const rows = [...sessions.values()].filter(
        (session) =>
          (parentID === undefined || session.parentID === parentID) &&
          (archived === undefined || (session.time.archived !== undefined) === archived),
      );
      const offset = Number(cursor ?? 0);
      return {
        data: structuredClone(rows.slice(offset, offset + limit)),
        cursor: { next: offset + limit < rows.length ? String(offset + limit) : null },
      };
    },
    get: async ({ sessionID }: { sessionID: string }) => {
      count("session.get", sessionID);
      const session = sessions.get(sessionID);
      if (!session) throw Object.assign(new Error("removed"), { _tag: "SessionNotFoundError" });
      return structuredClone(session);
    },
    active: async () => {
      count("session.active");
      return {};
    },
    form: {
      list: async ({ sessionID }: { sessionID: string }) => {
        count("session.form.list", sessionID);
        if (lateForms.has(sessionID) && preliminaryForms.has(sessionID)) return [{}];
        preliminaryForms.add(sessionID);
        return [];
      },
    },
    inbox: {
      list: async ({ sessionID }: { sessionID: string }) => {
        count("session.inbox.list", sessionID);
        return held.has(sessionID) ? [{ kind: "request" }] : [];
      },
    },
    interrupt: async ({ sessionID }: { sessionID: string }) => {
      count("session.interrupt", sessionID);
      return { interrupted: false };
    },
    update: async ({ sessionID }: { sessionID: string }) => {
      count("session.update", sessionID);
      writes.push(sessionID);
      sessions.get(sessionID)!.time.archived = now;
    },
  },
  permission: {
    list: async ({ sessionID }: { sessionID: string }) => {
      count("permission.list", sessionID);
      return [];
    },
  },
  experimental: {
    job: { list: async () => [] },
    automation: {
      list: async ({ sessionID }: { sessionID: string }) => {
        count("schedule.list", sessionID);
        return schedules.has(sessionID) ? [{ status: "active" }] : [];
      },
    },
  },
};

await mock.module("./service.js", () => ({ ownService: async () => client }));
await mock.module("./state.js", () => ({
  edges: async () => structuredClone(recorded),
  hostID: async () => "host",
}));
await mock.module("./attention.js", () => ({ isAttentionNotice: () => false }));
await mock.module("./wake.js", () => ({ retireInputNotices: async () => {} }));

const { sweep } = await import("./cleanup");
const ctx: Context = {
  ...memoryContext(values),
  options: { autoArchiveAfterMs: window },
};

function seed(id: string, parentID = "parent") {
  const session: SessionInfo = {
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    id,
    parentID,
    projectID: "project",
    location: { directory: scratch },
    outcome: "failed",
    time: { created: 1, updated: 1, idle: now - window },
  };
  sessions.set(id, session);
  recorded.push({
    sessionID: id,
    parentSessionID: parentID,
    kind: "native",
    operationID: `op-${id}`,
    createdAt: 1,
  });
  return session;
}

function retainedTree() {
  let parent = "parent";
  for (let i = 0; i < 7; i++) {
    seed(`chain-${i}`, parent);
    parent = `chain-${i}`;
  }
  for (let i = 0; i < 84; i++) {
    const id = `leaf-${String(i).padStart(2, "0")}`;
    seed(id, parent);
    lateForms.add(id);
  }
  schedules.add("leaf-83");
}

async function run(signal = new AbortController().signal, context = ctx, runSweep = sweep) {
  preliminaryForms.clear();
  const original = Date.now;
  Date.now = () => now;
  try {
    await runSweep(context, window, signal);
  } finally {
    Date.now = original;
  }
}

function metric() {
  const methods: Record<string, number> = {};
  for (const request of requests) methods[request.method] = (methods[request.method] ?? 0) + 1;
  const checked = [
    ...new Set(
      requests
        .filter((request) => request.method === "schedule.list")
        .map((request) => request.sessionID),
    ),
  ];
  return { total: requests.length, methods, checked };
}

beforeEach(() => {
  problems = captureProblems();
  diagnostics = captureDiagnostics();
  sessions.clear();
  recorded.length = 0;
  values.clear();
  schedules.clear();
  lateForms.clear();
  held.clear();
  writes.length = 0;
  requests.length = 0;
  onRequest = undefined;
  failArchivedPage = false;
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test("retained overlapping depth-eight trees have bounded native requests and fair progress each pass", async () => {
  retainedTree();
  const seen = new Set<string>();
  const passes = [];
  for (let pass = 1; pass <= 40; pass++) {
    requests.length = 0;
    await run();
    const result = metric();
    passes.push(result);
    for (const id of result.checked) seen.add(id!);
  }
  expect(writes).toEqual([]);
  const initial = passes.slice(0, 8);
  for (const result of initial) {
    expect(result.methods["schedule.list"] ?? 0).toBeLessThanOrEqual(48);
    expect(result.methods["session.form.list"] ?? 0).toBeLessThanOrEqual(48);
    expect(result.methods["permission.list"] ?? 0).toBeLessThanOrEqual(48);
    expect(result.methods["session.inbox.list"] ?? 0).toBeLessThanOrEqual(48);
    expect(result.total).toBeLessThanOrEqual(400);
  }
  const initialSeen = new Set(initial.flatMap((result) => result.checked));
  for (let i = 0; i < 84; i++)
    expect(initialSeen.has(`leaf-${String(i).padStart(2, "0")}`)).toBe(true);
  expect(new Set(passes[0].checked)).not.toEqual(new Set(passes[1].checked));
  // A 91-member ancestor needs 273 credits: eight per pass funds it on pass 35.
  // Its fresh whole-tree preliminary read is larger than an ordinary pass.
  for (const method of [
    "schedule.list",
    "session.form.list",
    "permission.list",
    "session.inbox.list",
  ]) {
    expect(
      passes.reduce((total, result) => total + (result.methods[method] ?? 0), 0),
    ).toBeLessThanOrEqual(48 * passes.length);
    for (const result of passes.slice(8))
      expect(result.methods[method] ?? 0).toBeLessThanOrEqual(91);
  }
  for (const result of passes.slice(8)) expect(result.total).toBeLessThanOrEqual(400);
  expect(passes.some((result) => (result.methods["schedule.list"] ?? 0) > 48)).toBe(true);
  expect(passes.some((result) => result.checked.length === 91)).toBe(true);
  expect(seen).toEqual(new Set(sessions.keys()));
});

test("preliminary pending/schedule reads are deduplicated by member within a pass, never across passes", async () => {
  let parent = "parent";
  for (let i = 0; i < 7; i++) {
    seed(`chain-${i}`, parent);
    parent = `chain-${i}`;
  }
  for (let i = 0; i < 8; i++) {
    seed(`leaf-${i}`, parent);
    schedules.add(`leaf-${i}`);
  }
  for (let pass = 0; pass < 2; pass++) {
    requests.length = 0;
    await run();
    for (const method of [
      "schedule.list",
      "session.form.list",
      "permission.list",
      "session.inbox.list",
    ]) {
      const reads = requests.filter((request) => request.method === method);
      expect(reads).toHaveLength(15);
      expect(new Set(reads.map((request) => request.sessionID)).size).toBe(15);
    }
    expect(
      requests.filter((request) => request.method === "session.list" && request.parentID),
    ).toEqual([]);
    expect(writes).toEqual([]);
  }
});

test("the preliminary member budget is a real boundary and rotates past held candidates", async () => {
  for (let i = 0; i < 40; i++) {
    const id = `held-${String(i).padStart(2, "0")}`;
    seed(id);
    schedules.add(id);
  }
  const seen = new Set<string | undefined>();
  for (let pass = 1; pass <= 2; pass++) {
    requests.length = 0;
    await run();
    const result = metric();
    expect(result.methods["schedule.list"]).toBe(32);
    expect(result.methods["session.form.list"]).toBe(32);
    expect(result.methods["permission.list"]).toBe(32);
    expect(result.methods["session.inbox.list"]).toBe(32);
    for (const id of result.checked) seen.add(id);
  }
  expect(seen.size).toBe(40);
  expect(writes).toEqual([]);
});

test("archive admission charges both inspections and leaves fresh late-confirmation reads intact", async () => {
  for (let i = 0; i < 32; i++) seed(`clean-${String(i).padStart(2, "0")}`);
  const passes = [];
  for (let pass = 1; pass <= 2; pass++) {
    requests.length = 0;
    const before = writes.length;
    await run();
    passes.push({ ...metric(), archived: writes.length - before });
  }
  expect(writes).toHaveLength(32);
  for (const pass of passes) {
    expect(pass.archived).toBe(16);
    // Includes archive.ts's additional fresh automatic-eligibility reads, not just preliminary reads.
    expect(pass.methods["schedule.list"]).toBeGreaterThanOrEqual(48);
    expect(pass.methods["schedule.list"]).toBeLessThanOrEqual(96);
    expect(pass.total).toBeLessThanOrEqual(900);
  }
});

test("a large held tree cannot starve an eligible sibling or an independent leaf", async () => {
  retainedTree();
  lateForms.delete("leaf-82");
  seed("zz-independent");
  await run();
  expect(writes).toEqual([]);
  for (let pass = 0; pass < 7; pass++) await run();
  expect(writes).toContain("leaf-82");
  expect(writes).toContain("zz-independent");
  expect(writes).not.toContain("leaf-83");
  expect(writes.some((id) => id.startsWith("chain-"))).toBe(false);
});

function isCleanup(value: unknown): value is Pick<typeof import("./cleanup"), "sweep"> {
  return (
    typeof value === "object" &&
    value !== null &&
    "sweep" in value &&
    typeof value.sweep === "function"
  );
}

async function reloadSweep() {
  const url = new URL("./cleanup.ts", import.meta.url);
  url.searchParams.set("cleanup-reload", String(Math.random()));
  const module: unknown = await import(url.href);
  if (!isCleanup(module)) throw new Error("Missing reloaded sweep");
  return module;
}

test("the durable cursor survives insertion, cursor deletion, paginated catalogs and module/context reload", async () => {
  retainedTree();
  await run();
  expect(values.get("delegation/cleanup-cursor")).toMatchObject({ sessionID: "leaf-15" });
  sessions.delete("leaf-15");
  seed("aa-inserted");
  seed("zz-inserted");
  seed("deleted-history");
  sessions.delete("deleted-history");
  // Native rows without a delegation policy are catalog data, not new cleanup work.
  for (let i = 0; i < 120; i++) {
    seed(`foreign-${i}`);
    recorded.pop();
  }
  const reloaded = await reloadSweep();
  const seen = new Set<string | undefined>();
  for (let pass = 0; pass < 8; pass++) {
    requests.length = 0;
    await run(
      new AbortController().signal,
      { ...ctx, storage: { ...ctx.storage } },
      reloaded.sweep,
    );
    for (const request of requests.filter((item) => item.method === "schedule.list"))
      seen.add(request.sessionID);
  }
  expect(writes).toContain("aa-inserted");
  expect(writes).toContain("zz-inserted");
  for (let i = 0; i < 84; i++)
    if (i !== 15) expect(seen.has(`leaf-${String(i).padStart(2, "0")}`)).toBe(true);
  expect(requests.some((request) => request.sessionID === "deleted-history")).toBe(false);
  expect(requests.some((request) => request.sessionID?.startsWith("foreign-"))).toBe(false);
});

test("cancellation advances the cursor quietly and a reloaded sweep makes fair progress", async () => {
  retainedTree();
  const controller = new AbortController();
  onRequest = (method, sessionID) => {
    if (method === "session.form.list" && sessionID === "leaf-00")
      controller.abort(new Error("cancel sweep"));
  };
  await expect(run(controller.signal)).rejects.toThrow("cancel sweep");
  expect(values.get("delegation/cleanup-cursor")).toMatchObject({ sessionID: "leaf-00" });
  expect([...values.keys()].some((key) => key.startsWith("delegation/cleanup-retry/"))).toBe(false);
  expect(problems()).toEqual([]);
  expect(writes).toEqual([]);
  onRequest = undefined;
  const reloaded = await reloadSweep();
  requests.length = 0;
  await run(new AbortController().signal, { ...ctx }, reloaded.sweep);
  expect(requests.find((request) => request.method === "schedule.list")?.sessionID).toBe("leaf-01");
});

test("archived intermediates preserve connectivity and scheduled descendant safety", async () => {
  seed("a-root");
  seed("middle", "a-root").time.archived = now;
  seed("leaf", "middle");
  schedules.add("leaf");
  seed("z-independent");
  await run();
  expect(writes).toContain("z-independent");
  expect(writes).not.toContain("a-root");
  expect(writes).not.toContain("leaf");
  const before = [...writes];
  await run();
  expect(writes).toEqual(before);
  schedules.clear();
  await run();
  expect(writes).toContain("a-root");
  expect(writes).toContain("leaf");
});

test("unknown native descendants and cyclic branches hold without starving a known independent leaf", async () => {
  seed("a-root");
  seed("unknown", "a-root");
  recorded.pop();
  seed("cycle-a", "cycle-b");
  seed("cycle-b", "cycle-a");
  seed("z-independent");
  await run();
  expect(writes).toEqual(["z-independent"]);
});

test("a failed later archived-catalog page holds the whole pass with prerequisite backoff", async () => {
  seed("child");
  for (let i = 0; i < 101; i++) {
    seed(`archived-${i}`).time.archived = now;
    recorded.pop();
  }
  failArchivedPage = true;
  await run();
  expect(writes).toEqual([]);
  expect(requests.some((request) => request.method === "session.get")).toBe(false);
  expect(values.get("delegation/cleanup-sweep-retry")).toMatchObject({
    stage: "catalog",
    attempts: 1,
  });
  expect(problems()).toEqual([]);
  expect(diagnostics()).toMatchObject([
    { code: "automatic_archive_sweep_failed", state: "failed", stage: "catalog", attempts: 1 },
  ]);
  expect(JSON.stringify(diagnostics())).not.toContain("private catalog failure");
});

test("an ancestor is admitted before its lexically earlier child and each member archives once per pass", async () => {
  seed("z-parent");
  seed("a-child", "z-parent");
  seed("m-independent");
  await run();
  expect(writes.toSorted()).toEqual(["a-child", "m-independent", "z-parent"]);
});

test("a resumed descendant-first round defers its settled ancestor and archives it freshly next pass", async () => {
  seed("z-parent");
  seed("a-child", "z-parent");
  seed("m-independent");
  const controller = new AbortController();
  onRequest = (method, sessionID) => {
    if (method === "session.get" && sessionID === "z-parent")
      controller.abort(new Error("cancel at parent"));
  };
  await expect(run(controller.signal)).rejects.toThrow("cancel at parent");
  expect(writes).toEqual([]);
  onRequest = undefined;
  await run();
  expect(writes.toSorted()).toEqual(["a-child", "m-independent"]);
  expect(sessions.get("z-parent")!.time.archived).toBeUndefined();
  const before = writes.length;
  await run();
  expect(writes.slice(before).toSorted()).toEqual(["a-child", "z-parent"]);
  expect(sessions.get("z-parent")!.time.archived).toBe(now);
});

test("a clean tree larger than one admission budget eventually archives its root with amortized work credits", async () => {
  seed("large-root");
  for (let i = 0; i < 20; i++) seed(`large-leaf-${String(i).padStart(2, "0")}`, "large-root");
  const passes = [];
  for (let pass = 1; pass <= 10; pass++) {
    requests.length = 0;
    await run();
    passes.push(metric());
  }
  expect(writes).toContain("large-root");
  expect(passes[7].checked).toContain("large-root");
  expect(passes.slice(0, 7).some((result) => result.checked.includes("large-root"))).toBe(false);
  // Fresh pending/late-confirmation reads cost at most twice the three charged member slots.
  // The guarantee is amortized: a fully funded large attempt may exceed an ordinary sweep.
  expect(
    passes.reduce((total, result) => total + (result.methods["schedule.list"] ?? 0), 0),
  ).toBeLessThanOrEqual(2 * 64 * passes.length);
  expect(passes[7].methods["schedule.list"]).toBeGreaterThan(96);
});

test("native growth after the preliminary catalog cannot bypass the archive request budget", async () => {
  seed("growing-root");
  onRequest = (method, sessionID) => {
    if (method !== "session.get" || sessionID !== "growing-root") return;
    onRequest = undefined;
    for (let i = 0; i < 40; i++) seed(`growing-child-${i}`, "growing-root");
  };
  await run();
  const result = metric();
  expect(result.total).toBeLessThanOrEqual(900);
  expect(writes).toEqual([]);
  expect(result.checked).toEqual(["growing-root"]);
});

test("large work credits survive reload and complete despite steady ordinary arrivals", async () => {
  seed("large-root");
  for (let i = 0; i < 20; i++) seed(`large-leaf-${i}`, "large-root");
  for (let pass = 0; pass < 3; pass++) await run();
  expect(values.get("delegation/cleanup-work-credits")).toMatchObject({
    credits: 24,
    order: ["large-root"],
  });
  const reloaded = await reloadSweep();
  for (let pass = 3; pass < 10; pass++) {
    for (let i = 0; i < 3; i++) seed(`arrival-${pass}-${i}`);
    await run(
      new AbortController().signal,
      { ...ctx, storage: { ...ctx.storage } },
      reloaded.sweep,
    );
  }
  expect(writes).toContain("large-root");
  for (let pass = 3; pass < 10; pass++)
    for (let i = 0; i < 3; i++) expect(writes).toContain(`arrival-${pass}-${i}`);
});

test("a held large tree rotates behind older queued large work without starving ordinary arrivals", async () => {
  for (const root of ["held-root", "eligible-root"]) {
    seed(root);
    for (let i = 0; i < 20; i++) seed(`${root}-leaf-${i}`, root);
  }
  held.add("held-root");
  for (let pass = 0; pass < 17; pass++) {
    seed(`arrival-${pass}`);
    const newcomer = `new-large-${pass}`;
    seed(newcomer);
    for (let i = 0; i < 16; i++) seed(`${newcomer}-archived-${i}`, newcomer).time.archived = now;
    await run();
  }
  expect(writes).not.toContain("held-root");
  expect(writes).toContain("eligible-root");
  for (let pass = 0; pass < 17; pass++) expect(writes).toContain(`arrival-${pass}`);
});

test("a resumed ordinary tree cannot be perpetually deferred behind held preliminary readers", async () => {
  seed("ordinary-root");
  for (let i = 0; i < 15; i++) seed(`ordinary-archived-${i}`, "ordinary-root").time.archived = now;
  seed("funding-root");
  for (let i = 0; i < 20; i++) seed(`funding-archived-${i}`, "funding-root").time.archived = now;
  for (let i = 0; i < 24; i++) {
    const id = `held-${i}`;
    seed(id);
    schedules.add(id);
  }
  const controller = new AbortController();
  onRequest = (method, sessionID) => {
    if (method === "session.get" && sessionID === "ordinary-root")
      controller.abort(new Error("cancel ordinary root"));
  };
  await expect(run(controller.signal)).rejects.toThrow("cancel ordinary root");
  onRequest = undefined;
  for (let pass = 0; pass < 12; pass++) await run();
  expect(writes).toContain("ordinary-root");
});

for (const guard of ["input", "schedule"] as const)
  test(`funded large roots freshly preserve archived-intermediate ${guard} safety`, async () => {
    seed("large-root");
    seed("archived-middle", "large-root").time.archived = now;
    for (let i = 0; i < 19; i++) seed(`large-leaf-${i}`, "archived-middle");
    if (guard === "input") held.add("archived-middle");
    if (guard === "schedule") schedules.add("archived-middle");
    for (let pass = 0; pass < 9; pass++) await run();
    expect(writes).not.toContain("large-root");
    held.clear();
    schedules.clear();
    for (let pass = 0; pass < 9; pass++) await run();
    expect(writes).toContain("large-root");
  });
