import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { memoryContext } from "../runtime/fixtures/storage";
import type { SessionInfo } from "@opencode/client";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { testEdge } from "./fixture-state";
import type { Edge } from "./state";
// Shared scratch root under /tmp; mkdtemp does not create parents (GitHub runners lack it).
await mkdir("/tmp/opencode", { recursive: true });

// Keep native traversal, archive/admission locks, revision and commit real. Only
// external boundaries are doubled; pending RPCs and every write are counted.
const scratch = await mkdtemp("/tmp/opencode/archive-membership-");
const now = 1_000_000;
const sessions = new Map<string, SessionInfo>();
const recorded: Edge[] = [];
const pendingReads: string[] = [];
const writes: string[] = [];
const scheduled = new Set<string>();
let onList: ((parentID: string, archived: boolean) => Promise<void>) | undefined;
const pending = async (kind: string, sessionID: string) => {
  pendingReads.push(`${kind}/${sessionID}`);
  return [];
};
const client = {
  session: {
    list: async ({ parentID, archived }: { parentID: string; archived: boolean }) => {
      const data = [...sessions.values()]
        .filter((s) => s.parentID === parentID && (s.time.archived !== undefined) === archived)
        .map((s) => structuredClone(s));
      await onList?.(parentID, archived);
      return { data, cursor: { next: null } };
    },
    get: async ({ sessionID }: { sessionID: string }) => structuredClone(sessions.get(sessionID)),
    active: async () => ({}),
    form: { list: async ({ sessionID }: { sessionID: string }) => pending("form", sessionID) },
    inbox: { list: async ({ sessionID }: { sessionID: string }) => pending("inbox", sessionID) },
    interrupt: async ({ sessionID }: { sessionID: string }) => {
      writes.push(`interrupt/${sessionID}`);
      return { interrupted: false };
    },
    update: async ({ sessionID }: { sessionID: string }) => {
      sessions.get(sessionID)!.time.archived = now;
      writes.push(`archive/${sessionID}`);
    },
  },
  permission: {
    list: async ({ sessionID }: { sessionID: string }) => pending("permission", sessionID),
  },
  experimental: {
    job: { list: async () => [] },
    automation: {
      list: async ({ sessionID }: { sessionID: string }) => {
        pendingReads.push(`schedule/${sessionID}`);
        return scheduled.has(sessionID) ? [{ status: "active" }] : [];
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
await mock.module("./wake.js", () => ({
  retireInputNotices: async (_ctx: unknown, ids: string[]) => {
    for (const id of ids) writes.push(`retire/${id}`);
  },
}));

const { archive } = await import("./archive-tree");
const base = memoryContext();
const ctx = {
  ...base,
  options: { autoArchiveAfterMs: 600_000 },
  storage: {
    ...base.storage,
    get: async () => undefined,
    scan: async () => ({ entries: [] }),
    set: async (key: string) => {
      writes.push(`set/${key}`);
    },
    remove: async (key: string) => {
      writes.push(`remove/${key}`);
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
    time: { created: 1, updated: 1, idle: now - 600_000 },
  };
  sessions.set(id, session);
  recorded.push(
    testEdge({
      sessionID: id,
      parentSessionID: parentID,
      operationID: `op-${id}`,
      kind: "native",
      createdAt: 1,
    }),
  );
  return session;
}
function invoke(automaticSessionIDs: readonly string[], expectedTreeRevision?: string) {
  return archive({
    ctx,
    target: sessions.get("root")!,
    mode: "automatic",
    automaticSessionIDs,
    expectedTreeRevision,
  });
}
async function inspect(automaticSessionIDs: readonly string[]) {
  const result = await invoke(automaticSessionIDs);
  if (result.status !== "confirmation-required") throw new Error("Expected inspection");
  pendingReads.length = 0;
  return result.expectedTreeRevision;
}
/** Held before any pending-input read or write. */
async function expectHeldUnread(result: Promise<unknown>) {
  expect(await result.catch((error: unknown) => error)).toMatchObject({
    code: "automatic_archive_held",
  });
  expect(pendingReads).toEqual([]);
  expect(writes).toEqual([]);
}
beforeEach(() => {
  sessions.clear();
  recorded.length = 0;
  pendingReads.length = 0;
  writes.length = 0;
  scheduled.clear();
  onList = undefined;
});
afterAll(() => rm(scratch, { recursive: true, force: true }));

test("a member added before automatic inspection holds with zero pending reads or writes", async () => {
  seed();
  seed("leaf", "root");
  await expectHeldUnread(invoke(["root"]));
});

test("tree growth before confirmation holds with zero fresh pending reads or writes", async () => {
  seed();
  const revision = await inspect(["root"]);
  seed("leaf", "root");
  await expectHeldUnread(invoke(["root"], revision));
});

for (const confirmation of [false, true])
  test(`same-count replacement before ${confirmation ? "confirmation" : "inspection"} holds without pending reads or writes`, async () => {
    seed();
    seed("leaf", "root");
    const manifest = ["root", "leaf"];
    const revision = confirmation ? await inspect(manifest) : undefined;
    sessions.delete("leaf");
    seed("replacement", "root");
    await expectHeldUnread(invoke(manifest, revision));
  });

test("confirmation rechecks membership after its admission subtree read", async () => {
  seed();
  const revision = await inspect(["root"]);
  onList = async (parentID, archived) => {
    if (parentID !== "root" || !archived) return;
    onList = undefined;
    // This page has already been captured. The admission read still sees root
    // alone; the post-lock archiveTree read must detect the new member.
    seed("leaf", "root");
  };
  await expectHeldUnread(invoke(["root"], revision));
});

test("exact membership includes root and archived intermediates, independent of manifest order", async () => {
  seed();
  seed("archived", "root").time.archived = now - 1;
  seed("leaf", "archived");
  const manifest = ["leaf", "root", "archived"] as const;
  const revision = await inspect(manifest);
  expect(await invoke(manifest, revision)).toMatchObject({
    status: "archived",
    sessionIDs: expect.arrayContaining(["root", "archived", "leaf"]),
  });
  expect(pendingReads).toContain("schedule/leaf");
  expect(writes).toContain("archive/root");
  expect(writes).toContain("archive/leaf");
});

test("automatic manifests must include the root exactly once", async () => {
  seed();
  for (const manifest of [[], ["other"], ["root", "root"]]) {
    await expectHeldUnread(invoke(manifest));
  }
});

test("exact membership is not an automatic eligibility certificate", async () => {
  seed();
  scheduled.add("root");
  await expect(invoke(["root"])).rejects.toMatchObject({ code: "automatic_archive_held" });
  expect(pendingReads).toContain("schedule/root");
  expect(writes).toEqual([]);
});

test("manual archive ignores an automatic manifest and retains interrupt behavior", async () => {
  seed();
  seed("leaf", "root");
  const input = { ctx, target: sessions.get("root")!, automaticSessionIDs: [] as const };
  const inspected = await archive(input);
  if (inspected.status !== "confirmation-required") throw new Error("Expected inspection");
  expect(
    await archive({ ...input, expectedTreeRevision: inspected.expectedTreeRevision }),
  ).toMatchObject({
    status: "archived",
  });
  expect(writes).toContain("interrupt/root");
  expect(writes).toContain("interrupt/leaf");
});
