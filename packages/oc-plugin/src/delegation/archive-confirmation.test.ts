import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { Schema } from "effect";
import { memoryContext } from "../runtime/fixtures/storage";
import type { SessionInfo } from "@opencode/client";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { Edge } from "./state";
import { testEdge } from "./fixture-state";
import { makeClient } from "../runtime/own-service";
// Shared scratch root under /tmp; mkdtemp does not create parents (GitHub runners lack it).
await mkdir("/tmp/opencode", { recursive: true });

// Exercise the real traversal, admission locks, revision and commit. Only external
// native/storage boundaries are doubled, with deterministic await gates.
const scratch = await mkdtemp("/tmp/opencode/archive-confirmation-");
const now = 1_000_000;
const idleWindow = 600_000;
const sessions = new Map<string, SessionInfo>();
const recorded: Edge[] = [];
const values = new Map<string, Schema.Json>();
const scheduled = new Set<string>();
const active: Record<string, object> = {};
const pending = new Map<string, unknown[]>();
const mutations: string[] = [];
type Stage =
  | "schedule-result"
  | "session-get"
  | "permission"
  | "policy-history"
  | "retire"
  | "update";
let onStage: ((stage: Stage, id?: string) => Promise<void>) | undefined;
let scheduleReads = 0;
let unknownInput = false;
let readCount: { inFlight: number; peak: number } | undefined;
const stage = async (name: Stage, id?: string) => onStage?.(name, id);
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
    if (unknownInput) throw { _tag: "LocationNotFoundError" };
    if (kind === "permission") await stage("permission", sessionID);
    return structuredClone(pending.get(`${kind}/${sessionID}`) ?? []);
  });
const client = {
  session: {
    list: async ({ parentID, archived }: { parentID?: string; archived: boolean }) => ({
      data: [...sessions.values()]
        .filter(
          (s) =>
            (parentID === undefined || s.parentID === parentID) &&
            (s.time.archived !== undefined) === archived,
        )
        .map((s) => structuredClone(s)),
      cursor: { next: null },
    }),
    get: ({ sessionID }: { sessionID: string }) =>
      nativeRead(async () => {
        await stage("session-get", sessionID);
        return structuredClone(sessions.get(sessionID));
      }),
    active: async () => structuredClone(active),
    form: { list: async ({ sessionID }: { sessionID: string }) => listPending("form", sessionID) },
    inbox: {
      list: async ({ sessionID }: { sessionID: string }) => listPending("inbox", sessionID),
    },
    interrupt: async ({ sessionID }: { sessionID: string }) => {
      mutations.push(`interrupt/${sessionID}`);
      return { interrupted: false };
    },
    update: async ({ sessionID }: { sessionID: string }) => {
      sessions.get(sessionID)!.time.archived = now;
      mutations.push(`archive/${sessionID}`);
      await stage("update", sessionID);
    },
  },
  permission: {
    list: async ({ sessionID }: { sessionID: string }) => listPending("permission", sessionID),
  },
  experimental: {
    job: { list: async () => [] },
    automation: {
      list: ({ sessionID }: { sessionID: string }) =>
        nativeRead(async () => {
          scheduleReads++;
          const result = scheduled.has(sessionID) ? [{ status: "active" }] : [];
          await stage("schedule-result", sessionID);
          return result;
        }),
    },
  },
};
await mock.module("./service.js", () => ({ ownService: async () => client }));
await mock.module("./attention.js", () => ({
  isAttentionNotice: (item: { notice?: boolean }) => item.notice === true,
}));
await mock.module("./wake.js", () => ({
  retireInputNotices: async (_ctx: unknown, ids: string[]) => {
    for (const id of ids) mutations.push(`retire/${id}`);
    await stage("retire", ids[0]);
  },
}));
const { archive } = await import("./archive-tree");
const { inspectArchiveSessions } = await import("./archive-inspection.js");
const base = memoryContext();
const ctx = {
  ...base,
  options: { autoArchiveAfterMs: idleWindow },
  storage: {
    ...base.storage,
    scan: async ({
      prefix,
      after,
      limit = 100,
    }: {
      prefix: string;
      after?: string;
      limit?: number;
    }) => {
      const entries = recorded
        .map((edge) => ({ key: `delegation/edge/${edge.operationID}`, value: { ...edge } }))
        .filter((entry) => entry.key.startsWith(prefix) && (!after || entry.key > after))
        .sort((a, b) => a.key.localeCompare(b.key));
      const page = structuredClone(entries.slice(0, limit));
      await stage("policy-history", after);
      return { entries: page, next: entries.length > limit ? page.at(-1)!.key : undefined };
    },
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
  const session: SessionInfo = {
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    id,
    parentID,
    projectID: "project",
    location: { directory: scratch },
    outcome: "failed",
    time: { created: 1, updated: 1, idle: now - idleWindow },
  };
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
async function confirm(arm: () => void, manual = false) {
  const original = Date.now;
  Date.now = () => now;
  try {
    const input = { ctx, ...(manual ? {} : { mode: "automatic" as const }) };
    const invoke = (expectedTreeRevision?: string) =>
      archive({ ...input, target: sessions.get("root")!, expectedTreeRevision });
    const inspected = await invoke();
    if (inspected.status !== "confirmation-required") throw new Error("Expected inspection");
    arm();
    return await invoke(inspected.expectedTreeRevision);
  } finally {
    Date.now = original;
  }
}
beforeEach(() => {
  sessions.clear();
  recorded.length = 0;
  values.clear();
  values.set("delegation/host-id", "host");
  scheduled.clear();
  pending.clear();
  mutations.length = 0;
  onStage = undefined;
  scheduleReads = 0;
  unknownInput = false;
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

test("large automatic archive also bounds the final turn recheck", async () => {
  seed();
  for (let index = 0; index < 90; index++) seed(`child-${index}`, "root");
  const count = (readCount = { inFlight: 0, peak: 0 });
  const archived = await confirm(() => {});
  if (archived.status !== "archived") throw new Error("Expected archive");
  expect(archived.sessionIDs.toSorted()).toEqual([...sessions.keys()].sort());
  expect(count.peak).toBeLessThanOrEqual(16);
});

test("a failed native permission read still refuses manual archive confirmation", async () => {
  seed();
  seed("child", "root");
  const failure = new Error("Native API transport failed");
  await expect(
    confirm(() => {
      onStage = async (at, id) => {
        if (at === "permission" && id === "child") throw failure;
      };
    }, true),
  ).rejects.toBe(failure);
  expect(mutations).toEqual([]);
});

test("a missing member does not mask a started permission read's transport failure", async () => {
  const members = [seed(), seed("missing", "root"), seed("child", "root")];
  sessions.delete("missing");
  const missing = Promise.withResolvers<void>();
  const failure = new Error("Native API transport failed", { cause: "ECONNRESET" });
  onStage = async (at, id) => {
    if (at === "session-get" && id === "missing") missing.resolve();
    if (at === "permission" && id === "child") {
      await missing.promise;
      // Let the missing member's worker finish before the sibling read fails.
      await new Promise<void>((resolve) => setImmediate(resolve));
      throw failure;
    }
  };
  const inspection = makeClient({ url: "http://fixture.invalid" });
  inspection.session.get = async (input) => {
    const session = await client.session.get(input);
    if (!session) throw { _tag: "SessionNotFoundError" };
    return session;
  };
  inspection.session.form.list = async () => [];
  inspection.session.inbox.list = async () => [];
  inspection.experimental.automation.list = async () => [];
  inspection.permission.list = async (input) => {
    await client.permission.list(input);
    return [];
  };
  await expect(
    inspectArchiveSessions(ctx, inspection, members, "automatic", AbortSignal.timeout(2_000), true),
  ).rejects.toBe(failure);
  expect(mutations).toEqual([]);
});

const changes: [string, () => unknown][] = [
  ["schedule", () => scheduled.add("root")],
  ["running", () => (active.root = {})],
  ["newer execution", () => (root().time.busy = now)],
  ["reset idle window", () => (root().time.idle = now)],
  ["missing terminal outcome", () => delete root().outcome],
  ["missing idle", () => delete root().time.idle],
  ["form", () => pending.set("form/root", [{}])],
  ["permission", () => pending.set("permission/root", [{}])],
  ["non-notice inbox", () => pending.set("inbox/root", [{}])],
  ["unverified input", () => (unknownInput = true)],
  ["unknown policy", () => (recorded.length = 0)],
];
for (const boundary of ["schedule-result"] as const)
  for (const [name, change] of changes)
    test(`${name} admitted during slow ${boundary} confirmation holds before any mutation`, async () => {
      seed();
      await expect(
        confirm(() => {
          onStage = async (at) => {
            if (at === boundary) {
              await Promise.resolve();
              change();
            }
          };
        }),
      ).rejects.toMatchObject({ code: "automatic_archive_held" });
      expect(mutations).toEqual([]);
      expect(sessions.get("root")!.time.archived).toBeUndefined();
    });

for (const boundary of ["schedule-result"] as const)
  test(`the whole local tree is held when a descendant gains a schedule during ${boundary}`, async () => {
    seed();
    seed("leaf", "root");
    await expect(
      confirm(() => {
        onStage = async (at) => {
          if (at === boundary) scheduled.add("leaf");
        };
      }),
    ).rejects.toMatchObject({ code: "automatic_archive_held" });
    expect(mutations).toEqual([]);
  });

test("a later member scheduled during an earlier local write is not retired or archived", async () => {
  seed();
  seed("leaf", "root");
  await expect(
    confirm(() => {
      onStage = async (at, id) => {
        if (at === "update" && id === "leaf") scheduled.add("root");
      };
    }),
  ).rejects.toMatchObject({
    code: "archive_incomplete",
    progress: {
      confirmedSessionIDs: ["leaf"],
      unconfirmedSessionIDs: ["root"],
    },
  });
  expect(mutations).not.toContain("retire/root");
  expect(mutations).not.toContain("interrupt/root");
  expect(mutations).not.toContain("archive/root");
  expect(mutations).toContain("archive/leaf");
  expect(values.get("delegation/automatic-archive/leaf")).toBe(now);
  expect(sessions.get("root")!.time.archived).toBeUndefined();
});

test("eligibility is refreshed after awaited local completion retirement", async () => {
  seed();
  await expect(
    confirm(() => {
      onStage = async (at) => {
        if (at === "retire") scheduled.add("root");
      };
    }),
  ).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(mutations).toEqual(["retire/root"]);
  expect(sessions.get("root")!.time.archived).toBeUndefined();
});

for (const boundary of ["local", "earlier local"] as const)
  test(`${boundary} holds a schedule admitted during the final policy history scan`, async () => {
    seed();
    if (boundary === "earlier local") seed("leaf", "root");
    for (let index = 0; index < 1_000; index++)
      recorded.push({
        ...recorded[0],
        sessionID: `unrelated-${index}`,
        parentSessionID: "unrelated-parent",
        operationID: `unrelated-${index.toString().padStart(4, "0")}`,
      });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let finalScan = false;
    let finalScanPages = 0;
    let readsAtScan = 0;
    const result = confirm(() => {
      onStage = async (at, id) => {
        if (at === "retire" && id === "root") finalScan = true;
        if (at !== "policy-history" || !finalScan) return;
        finalScanPages++;
        if (finalScanPages !== 1) return;
        readsAtScan = scheduleReads;
        entered.resolve();
        await release.promise;
      };
    });
    await entered.promise;
    scheduled.add("root");
    release.resolve();
    const partial = boundary === "earlier local";
    await expect(result).rejects.toMatchObject({
      code: partial ? "archive_incomplete" : "automatic_archive_held",
      ...(partial
        ? {
            progress: {
              confirmedSessionIDs: boundary === "earlier local" ? ["leaf"] : [],
              unconfirmedSessionIDs: ["root"],
            },
          }
        : {}),
    });
    expect(finalScanPages).toBe(11);
    expect(scheduleReads).toBeGreaterThan(readsAtScan);
    expect(scheduled.has("root")).toBe(true);
    expect(mutations).not.toContain("archive/root");
    expect(sessions.get("root")!.time.archived).toBeUndefined();
    if (boundary === "earlier local") {
      expect(mutations).toContain("archive/leaf");
      expect(values.get("delegation/automatic-archive/leaf")).toBe(now);
    }
  });

test("each guard of an automatic archive reads the whole edge history, and none reuses another's read", async () => {
  seed();
  for (let index = 0; index < 1_000; index++)
    recorded.push({
      ...recorded[0],
      sessionID: `unrelated-${index}`,
      parentSessionID: "unrelated-parent",
      operationID: `unrelated-${index.toString().padStart(4, "0")}`,
    });
  let pages = 0;
  const storage = ctx.storage;
  const scan = storage.scan;
  storage.scan = async (input) => {
    if (input.prefix === "delegation/edge/") pages++;
    return scan(input);
  };
  try {
    expect(await confirm(() => {})).toMatchObject({ status: "archived", sessionIDs: ["root"] });
  } finally {
    storage.scan = scan;
  }
  // 1,001 records are eleven pages. Inspection reads them once. The confirming call reads them for
  // its own inspection, again at the commit boundary, and twice more around the member's notice
  // retirement, because each of those follows an await another writer could have used.
  expect(pages).toBe(5 * 11);
});

test("idle notice-only automatic archive still succeeds; manual archive keeps its interrupt behavior", async () => {
  seed();
  pending.set("inbox/root", [{ notice: true }]);
  expect(await confirm(() => {})).toMatchObject({ status: "archived", sessionIDs: ["root"] });
  expect(mutations).toContain("archive/root");
  sessions.get("root")!.time.archived = undefined;
  mutations.length = 0;
  expect(
    await confirm(() => {
      onStage = async (at) => {
        if (at === "schedule-result") scheduled.add("root");
      };
    }, true),
  ).toMatchObject({ status: "archived" });
  expect(mutations).toContain("interrupt/root");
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
