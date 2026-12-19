import { beforeEach, expect, mock, test } from "bun:test";
import { standIn } from "../../test-utils/stand-in";
import {
  makeClient,
  NativeNotFoundError,
  NativeTransportError,
  type OwnServiceClient,
} from "../runtime/own-service";

const diagnostics: Record<string, unknown>[] = [];
await mock.module("../runtime/diagnostics", () => ({
  recordDiagnostic: async (_ctx: unknown, input: Record<string, unknown>) => {
    diagnostics.push(input);
  },
}));
const { activeWork, working } = await import("./active-work");

let active: Record<string, unknown> = {};
let listJobs: (signal: AbortSignal | undefined) => Promise<unknown> = async () => [];
let reads = { active: 0, jobs: 0 };
const client = standIn<OwnServiceClient>({
  session: {
    active: async () => {
      reads.active++;
      return active;
    },
  },
  experimental: {
    job: {
      list: async (_input: unknown, options?: { signal?: AbortSignal }) => {
        reads.jobs++;
        return listJobs(options?.signal);
      },
    },
  },
});

const job = (sessionID: unknown, status: unknown = "running", kind = "shell") => ({
  kind,
  id: `job-${String(sessionID)}`,
  sessionID,
  status,
  time: { started: 1 },
});
const jobsAre = (rows: unknown) => {
  listJobs = async () => rows;
};

beforeEach(() => {
  active = {};
  listJobs = async () => [];
  reads = { active: 0, jobs: 0 };
});

test("a running job makes its owner running work, though it is idle to native", async () => {
  active = { executing: { type: "busy" } };
  jobsAre([job("owner"), job("executing")]);
  const work = await activeWork(client);
  expect(work.unreadable).toBe(false);
  expect(working(work, "owner")).toBe(true);
  expect(working(work, "executing")).toBe(true);
  expect(working(work, "stranger")).toBe(false);
  expect(work.jobs.has("owner") && work.active.owner === undefined).toBe(true);
  expect(work.jobs.has("executing") && work.active.executing === undefined).toBe(false);
  expect(work.jobs.has("stranger") && work.active.stranger === undefined).toBe(false);
});

test("every job kind that is running counts, and only a running one", async () => {
  jobsAre([
    job("shell", "running", "shell"),
    job("subagent", "running", "subagent"),
    job("image", "running", "image"),
    job("codemode", "running", "codemode"),
    job("done", "completed", "codemode"),
    job("failed", "error"),
    job("stopped", "cancelled"),
  ]);
  const work = await activeWork(client);
  expect([...work.jobs].toSorted()).toEqual(["codemode", "image", "shell", "subagent"]);
  expect(work.unreadable).toBe(false);
});

test.each([
  ["a status nobody knows", [job("a", "paused")]],
  ["a missing status", [job("a", null)]],
  ["a missing owner", [job(undefined)]],
  ["a row that is no record", ["job"]],
  ["a list that is no list", { data: [] }],
])("%s is unknown rather than a guess", async (_name, rows) => {
  jobsAre(rows);
  const work = await activeWork(client);
  expect(work.unreadable).toBe(true);
  expect(work.jobs.size).toBe(0);
});

test.each([
  ["a transport failure", new NativeTransportError("connection reset")],
  ["a typed native failure", Object.assign(new Error("down"), { _tag: "ServiceUnavailableError" })],
  ["a thrown value", "boom"],
])("a failed job read is unreadable and never throws (%s)", async (_name, failure) => {
  listJobs = async () => {
    throw failure;
  };
  expect((await activeWork(client)).unreadable).toBe(true);
});

test("a stalled job read is bound by its own deadline and reads as unreadable", async () => {
  listJobs = (signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  const started = Date.now();
  expect((await activeWork(client, undefined, 30)).unreadable).toBe(true);
  expect(Date.now() - started).toBeLessThan(1_000);
});

test("a caller that gave up is an abort, not an unreadable list", async () => {
  const caller = new AbortController();
  listJobs = (signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      setTimeout(() => caller.abort(new Error("caller left")), 5);
    });
  await expect(activeWork(client, caller.signal)).rejects.toThrow("caller left");
});

test("the job list is read once, bracketed by two active reads, however many sessions ask", async () => {
  jobsAre(Array.from({ length: 200 }, (_, index) => job(`session-${index}`)));
  const work = await activeWork(client);
  expect(reads).toEqual({ active: 2, jobs: 1 });
  expect(work.jobs.size).toBe(200);
});

test("a 404 from the job route is never proof of absence: the work is unknown, with one diagnostic", async () => {
  active = { executing: { type: "busy" } };
  listJobs = async () => {
    throw new NativeNotFoundError("Native API route not found");
  };
  diagnostics.length = 0;
  for (let pass = 0; pass < 3; pass++) {
    const work = await activeWork(client);
    expect(work.unreadable).toBe(true);
    expect(work.jobs.size).toBe(0);
    expect(working(work, "executing")).toBe(true);
  }
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatchObject({
    code: "delegation.jobs_route_not_found",
    state: "failed",
  });
  expect(reads.jobs).toBe(3);
});

test("a client without a job list reads as unknown, never as idle", async () => {
  const bare = standIn<OwnServiceClient>({ session: client.session });
  active = { executing: { type: "busy" } };
  const work = await activeWork(bare);
  expect(work).toMatchObject({ jobs: new Set(), unreadable: true });
  expect(working(work, "executing")).toBe(true);
});

test("an empty 404 from the real client reads as unknown, every time, never as an old server", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/api/session/active")
        return Response.json({ data: { executing: { type: "busy" } } });
      return new Response(null, { status: 404 });
    },
  });
  try {
    const real = makeClient({ url: `http://127.0.0.1:${server.port}` });
    for (let pass = 0; pass < 3; pass++) {
      const work = await activeWork(real);
      expect(work.unreadable).toBe(true);
      expect(working(work, "executing")).toBe(true);
      expect(working(work, "someone")).toBe(false);
    }
  } finally {
    await server.stop(true);
  }
});

test("a job read that cannot be used needs no second active read", async () => {
  listJobs = async () => {
    throw new NativeTransportError("connection reset");
  };
  await activeWork(client);
  expect(reads).toEqual({ active: 1, jobs: 1 });
});
