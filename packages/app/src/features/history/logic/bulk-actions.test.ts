// Delete counts come from a fresh host inspection (inspectNativeDelete), not
// the local replica: an archived descendant the catalog/archive has not read still counts.
//   nsh test src/features/history/logic/bulk-actions.test.ts
import { expect, test } from "nsh/test";
import type { SessionInfo, SessionNode } from "../../../core";
import { BULK_CONCURRENCY, describeOutcome, inspectNativeDelete, planDelete, singleDeleteConfirmation, type BulkHost, type BulkStore } from "./bulk-actions";

function session(id: string, parentID?: string): SessionInfo {
  return {
    id,
    parentID,
    projectID: "prj_test",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
    location: { directory: "/work/app" },
  } as SessionInfo;
}

const parent = session("ses_parent");
const child = session("ses_child", parent.id);
const grandchild = session("ses_grandchild", child.id);
const byParent = new Map<string, SessionInfo[]>([
  [parent.id, [child]],
  [child.id, [grandchild]],
]);

// The replica knows only the parent (the archive was never read); the host walk finds the rest.
const store = {
  connected: () => true,
  sessions: () => [parent],
  archivedSessions: () => undefined,
  sessionStatus: () => undefined,
  api: {
    getSession: async () => parent,
    listSessions: async (query: { parentID?: string | null }) => ({
      data: byParent.get(query.parentID ?? "") ?? [],
      cursor: { next: null },
    }),
    activeSessions: async () => ({ [child.id]: {} }),
  },
} as unknown as BulkStore;

test("inspectNativeDelete walks the host's children and active set, replica aside", async () => {
  const counts = await inspectNativeDelete(store, parent.id);
  expect(counts.descendants).toBe(2);
  expect(counts.running).toBe(1);
  expect([...counts.ids].sort()).toEqual([child.id, grandchild.id, parent.id].sort());
  const node = { serverId: "local", session: { ...parent, title: "Parent" }, children: [] } as unknown as SessionNode;
  const confirmation = singleDeleteConfirmation(node, counts);
  expect(confirmation.message).toContain("all 2 native descendant sessions (3 sessions total)");
  expect(confirmation.message).toContain("1 session is currently running");
});

test("the walk refuses a page that repeats a cursor", async () => {
  const repeating = {
    ...store,
    api: {
      getSession: async () => parent,
      listSessions: async () => ({ data: [child], cursor: { next: "again" } }),
      activeSessions: async () => ({}),
    },
  } as unknown as BulkStore;
  await expect(inspectNativeDelete(repeating, parent.id)).rejects.toThrow("repeated a session page");
});

const nodeOf = (info: SessionInfo) => ({ serverId: "local", session: { ...info, title: info.id }, children: [] }) as unknown as SessionNode;
const hostOf = (store: BulkStore): BulkHost => ({ store: () => store, label: () => "local" });

test("planDelete counts a fresh host walk, archived children the replica never read included", async () => {
  const plan = await planDelete([nodeOf(parent)], hostOf(store));
  // The replica holds only the parent; the walk found its child and grandchild, and the active set one running.
  expect(plan.selected).toBe(1);
  expect(plan.total).toBe(3);
  expect(plan.childSessions).toBe(2);
  expect(plan.parents).toBe(1);
  expect(plan.running).toBe(1);
  expect(plan.runningUnknown).toBe(false);
  expect(plan.archiveUnknown).toBe(false);
});

test("planDelete falls back to the catalog counts, stating what it could not read, when the host walk fails", async () => {
  const failing = {
    ...store,
    api: {
      listSessions: async () => {
        throw new Error("offline");
      },
      activeSessions: async () => ({}),
    },
  } as unknown as BulkStore;
  const plan = await planDelete([nodeOf(parent)], hostOf(failing));
  expect(plan.total).toBe(1);
  expect(plan.childSessions).toBe(0);
  // The archive was never read, so "none" is not known.
  expect(plan.archiveUnknown).toBe(true);
  expect(plan.runningUnknown).toBe(false);
  expect(plan.running).toBe(0);
});

test("the catalog fallback counts the replica's tree and its busy sessions, and a selected child goes with its root", async () => {
  // No api: the replica's own tree (an archived grandchild included) is what the plan counts.
  const replica = (connected: boolean) =>
    ({
      connected: () => connected,
      sessions: () => [parent, child],
      archivedSessions: () => [grandchild],
      sessionStatus: (id: string) => (id === grandchild.id ? { type: "busy" } : { type: "idle" }),
    }) as unknown as BulkStore;
  const plan = await planDelete([nodeOf(parent), nodeOf(child)], hostOf(replica(true)));
  expect([plan.selected, plan.total, plan.parents, plan.running]).toEqual([2, 3, 2, 1]);
  expect([plan.runningUnknown, plan.archiveUnknown]).toEqual([false, false]);
  expect(plan.roots.map((node) => node.session.id)).toEqual([parent.id]);
  expect([...plan.groups.values()].map((group) => group.map((node) => node.session.id))).toEqual([[parent.id, child.id]]);
  const offline = await planDelete([nodeOf(parent)], hostOf(replica(false)));
  expect([offline.running, offline.runningUnknown]).toEqual([0, true]);
});

/** A host with `count` roots whose child reads wait on `gate`; records how many reads are open at once. */
function slowRoots(count: number, gate: Promise<void>, signalAt?: () => void) {
  const roots = Array.from({ length: count }, (_, i) => session(`ses_root_${i}`));
  const stats = { open: 0, peak: 0, calls: 0 };
  const slow = {
    connected: () => true,
    sessions: () => roots,
    archivedSessions: () => [],
    sessionStatus: () => undefined,
    api: {
      getSession: async (id: string) => session(id),
      listSessions: async () => {
        stats.calls += 1;
        stats.open += 1;
        stats.peak = Math.max(stats.peak, stats.open);
        signalAt?.();
        await gate;
        stats.open -= 1;
        return { data: [], cursor: { next: null } };
      },
      activeSessions: async () => ({}),
    },
  } as unknown as BulkStore;
  return { roots, stats, slow };
}

test("planDelete walks the roots of a host in the pool, not one after another", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { roots, stats, slow } = slowRoots(10, gate);
  const planning = planDelete(roots.map(nodeOf), hostOf(slow));
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Every lane of the pool has a read open, so the walks overlap (sequentially, there would be one).
  expect(stats.peak).toBe(BULK_CONCURRENCY);
  release();
  const plan = await planning;
  expect(stats.calls).toBe(10);
  expect(stats.peak).toBeLessThanOrEqual(BULK_CONCURRENCY);
  expect(plan.total).toBe(10);
  expect(plan.parents).toBe(0);
});

test("planDelete stops starting walks once its signal aborts", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const controller = new AbortController();
  const { roots, stats, slow } = slowRoots(10, gate, () => controller.abort());
  const planning = planDelete(roots.map(nodeOf), hostOf(slow), controller.signal);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  await planning;
  // Only the walks already open at the abort were started.
  expect(stats.calls).toBeLessThanOrEqual(BULK_CONCURRENCY);
});

test("planDelete starts nothing when its signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  const { roots, stats, slow } = slowRoots(3, Promise.resolve());
  await planDelete(roots.map(nodeOf), hostOf(slow), controller.signal);
  expect(stats.calls).toBe(0);
});

test("describeOutcome names the action in the past and every part that did not succeed", () => {
  const done = (action: "delete" | "unarchive", succeeded: number, failed = 0, skipped = 0, stopped = false) =>
    describeOutcome({ action, total: succeeded + failed + skipped, succeeded: Array(succeeded).fill("k"), failed: Array(failed).fill({}), skipped: Array(skipped).fill("k"), stopped } as never);
  expect(done("delete", 1)).toBe("Deleted 1 session");
  expect(done("unarchive", 2, 1, 1, true)).toBe("Unarchived 2 sessions, 1 failed, 1 skipped, stopped before the rest");
});
