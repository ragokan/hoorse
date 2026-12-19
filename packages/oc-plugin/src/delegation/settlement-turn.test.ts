import { beforeEach, expect, mock, test } from "bun:test";
import type { JobInfo, SessionInfo, SessionListInput } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { makeClient, type OwnServiceClient } from "../runtime/own-service";

/**
 * Reading `session.active` and the job list is a bracket of three reads. A whole new turn can fall
 * inside it: the session becomes busy, starts a long job and goes idle again between the job read and
 * the second active read, so all three reads miss it. The members' `time.busy`/`time.idle` a proof
 * holds were read before the bracket and still show the old turn, so two snapshots can compare equal
 * around a turn nobody saw. The timestamps are therefore read again after the bracket, and any
 * change means a turn ran during it: not settled.
 *
 * Every read here is held at a barrier, and the turn is applied by the test at the exact point
 * between the reads where the review found the hole.
 */
interface Row {
  id: string;
  parentID?: string;
  time: { created: number; updated: number; idle?: number; busy?: number };
}
const rows = new Map<string, Row>();
let jobs: JobInfo[] = [];
let executing = new Set<string>();
/**
 * Where the world moves, by the number of the `session.active` call it is applied around. A settled
 * proof reads three brackets (the RPC's own, then the before and after snapshots), each of two
 * active reads around one job read, so the active reads are numbered 1-2, 3-4 and 5-6.
 */
const plan: { turnBeforeActive?: number; busyAfterActive?: number } = {};
let activeReads = 0;

const view = (row: Row): SessionInfo => ({
  id: row.id,
  ...(row.parentID === undefined ? {} : { parentID: row.parentID }),
  projectID: "project",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  outcome: "succeeded",
  location: { directory: `/work/${row.id}` },
  time: structuredClone(row.time),
});

const base = makeClient({ url: "http://127.0.0.1:1" });
const client: OwnServiceClient = {
  ...base,
  session: {
    ...base.session,
    get: async ({ sessionID }: { sessionID: string }) => {
      const row = rows.get(sessionID);
      if (!row) throw Object.assign(new Error("missing"), { _tag: "SessionNotFoundError" });
      return view(row);
    },
    active: async () => {
      activeReads++;
      if (plan.turnBeforeActive === activeReads) fullTurn();
      const answer = Object.fromEntries(
        [...executing].map((id) => [id, { type: "running" as const }]),
      );
      if (plan.busyAfterActive === activeReads) rows.get("child")!.time.busy = 700;
      return answer;
    },
    list: async (input: SessionListInput = {}) => ({
      data: input.archived
        ? []
        : [...rows.values()].filter((row) => row.parentID !== undefined).map(view),
      cursor: { next: null },
    }),
    inbox: { ...base.session.inbox, list: async () => [] },
    form: { ...base.session.form, list: async () => [] },
  },
  permission: { ...base.permission, list: async () => [] },
  experimental: {
    ...base.experimental,
    job: {
      ...base.experimental.job,
      list: async () => {
        return structuredClone(jobs);
      },
    },
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => client,
  meetsMinimum: () => true,
}));
const { createSettlementRpc } = await import("./settlement-rpc");

const ctx = memoryContext(new Map([["delegation/host-id", "local"]]));
const proof = () =>
  createSettlementRpc(ctx).handlers["sessions.settlement"](
    { sessionID: "root" },
    { signal: new AbortController().signal },
  );
const settled = { settlement: "subtree-v1", running: false, settled: true };
const unknown = { settlement: "subtree-v1", running: false, settled: false };

const job = (sessionID: string): JobInfo => ({
  kind: "shell",
  id: `job-${sessionID}`,
  sessionID,
  status: "running",
  time: { started: 1 },
  shellID: `shell-${sessionID}`,
  command: "sleep 1",
});

/** The child starts a turn, starts a long job and ends the turn, all inside one gap between reads. */
function fullTurn() {
  const child = rows.get("child")!;
  child.time = { ...child.time, busy: 500, idle: 600, updated: 600 };
  jobs = [job("child")];
}

beforeEach(() => {
  rows.clear();
  rows.set("root", { id: "root", time: { created: 1, updated: 1, idle: 100 } });
  rows.set("child", { id: "child", parentID: "root", time: { created: 1, updated: 1, idle: 100 } });
  jobs = [];
  executing = new Set();
  delete plan.turnBeforeActive;
  delete plan.busyAfterActive;
  activeReads = 0;
});

test("a tree whose members have not moved is settled (control)", async () => {
  expect(await proof()).toEqual(settled);
});

test("a whole new turn between the job read and the second active read is never settled", async () => {
  // The final snapshot's bracket: active (5), jobs, then the turn, then active (6).
  plan.turnBeforeActive = 6;
  expect(await proof()).toEqual(unknown);
});

test("the same turn in an earlier bracket is not settled either", async () => {
  // The before snapshot's own bracket: its refresh already sees the turn, so no certification.
  plan.turnBeforeActive = 4;
  expect((await proof()).settled).toBe(false);
});

test("a turn that begins after the bracket but before the members are read again is not settled", async () => {
  plan.busyAfterActive = 6;
  expect(await proof()).toEqual(unknown);
});
