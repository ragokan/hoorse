import { expect, mock, test } from "bun:test";
import type { Context } from "@opencode/plugin/promise/plugin";
import type { JobInfo, SessionInboxInfo, SessionInfo, SessionListInput } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage.js";
import { captureDiagnostics, captureProblems } from "../runtime/fixtures/problems";
import {
  makeClient,
  NativeConnectionError,
  NativeNotFoundError,
  NativeTransportError,
  type OwnServiceClient,
} from "../runtime/own-service";

const here = (id: string) => ({ directory: `/work/${id}` });
/** A session as native reports it, with the fields the type requires filled in. */
function sessionInfo(
  fields: Omit<Partial<SessionInfo>, "time"> &
    Pick<SessionInfo, "id"> & { time: Partial<SessionInfo["time"]> },
): SessionInfo {
  return {
    projectID: "project",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    location: here(fields.id),
    ...fields,
    time: { created: 1, updated: 1, ...fields.time },
  };
}
const historical: SessionInfo[] = Array.from({ length: 300 }, (_, index) =>
  sessionInfo({
    id: `archived-${index}`,
    parentID: "root",
    outcome: "succeeded",
    time: { idle: 1, archived: 2 },
  }),
);
const reads: string[] = [];
let archivedHistory = true;
let finishedHistory = true;
let pendingChild: string | undefined;
let activeChild: string | undefined;
let missingChild: string | undefined;
let unfinishedChild: string | undefined;
let busyMarker: string | undefined;
let pendingPermission: string | undefined;
let inboxFailure: unknown;
let activeFailure: unknown;
let inputDelay = 0;
let inputInFlight = 0;
let inputPeak = 0;
let holdActive = false;
let discoveryGate: Promise<void> | undefined;
/** Sessions whose Location OpenCode no longer has, and the pending reads that say so. */
let vanished = new Map<string, readonly ("form" | "permission")[]>();
/** What a vanished Location's error names: the session's own folder, unless a test says otherwise. */
let named: (sessionID: string) => Record<string, unknown> = (sessionID) => ({
  location: here(sessionID),
});
const nativeError = (tag: string, fields: Record<string, unknown> = {}) =>
  Object.assign(new Error(tag), { _tag: tag }, fields);
const pendingRead = (kind: "form" | "permission", tag = "LocationNotFoundError") => {
  return async ({ sessionID }: { sessionID: string }) => {
    inputInFlight++;
    inputPeak = Math.max(inputPeak, inputInFlight);
    try {
      if (inputDelay) await Bun.sleep(inputDelay);
      if (vanished.get(sessionID)?.includes(kind)) throw nativeError(tag, named(sessionID));
      return kind === "permission" && sessionID === pendingPermission
        ? [{ id: "permission", sessionID, action: "tool", resources: [] }]
        : [];
    } finally {
      inputInFlight--;
    }
  };
};
let readError = "LocationNotFoundError";
/** OpenCode's global job list, and how reading it fails. Native keeps it apart from `active`. */
let jobs: JobInfo[] = [];
let jobFailure: unknown;
let jobReads = 0;
const job = (sessionID: string): JobInfo => ({
  kind: "shell",
  id: `job-${sessionID}`,
  sessionID,
  status: "running",
  time: { started: 1 },
  shellID: `shell-${sessionID}`,
  command: "sleep 1",
});
const clientBase = makeClient({ url: "http://127.0.0.1:1" });
const client: OwnServiceClient = {
  ...clientBase,
  session: {
    ...clientBase.session,
    // Native answers the session asked for; a member's row reads as the catalog lists it.
    get: async ({ sessionID }: { sessionID: string }) => {
      if (sessionID === missingChild) throw nativeError("SessionNotFoundError");
      return sessionID === "root"
        ? sessionInfo({ id: "root", outcome: "succeeded", time: { idle: 10 } })
        : sessionInfo({
            id: sessionID,
            parentID: "root",
            outcome: finishedHistory && sessionID !== unfinishedChild ? "succeeded" : undefined,
            time: {
              idle: 1,
              busy: sessionID === busyMarker ? 2 : undefined,
              archived: archivedHistory ? 2 : undefined,
            },
          });
    },
    active: async ({ signal }: { signal?: AbortSignal } = {}) => {
      if (activeFailure !== undefined) throw activeFailure;
      if (holdActive)
        await new Promise((_, reject) => {
          if (signal?.aborted) reject(signal.reason);
          else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      return activeChild ? { [activeChild]: { type: "running" as const } } : {};
    },
    list: async (input: SessionListInput = {}) => {
      reads.push(`${input.parentID}:${input.archived}`);
      const start = Number(input.cursor ?? 0);
      const matching =
        input.archived === archivedHistory &&
        (input.parentID === "root" || input.parentID === undefined);
      const data = matching
        ? historical.slice(start, start + 100).map((session) =>
            Object.assign({}, session, {
              outcome: finishedHistory && session.id !== unfinishedChild ? "succeeded" : undefined,
              time: {
                idle: 1,
                busy: session.id === busyMarker ? 2 : undefined,
                archived: archivedHistory ? 2 : undefined,
              },
            }),
          )
        : [];
      return {
        data,
        cursor: {
          next: data.length && start + 100 < historical.length ? String(start + 100) : null,
        },
      };
    },
    inbox: {
      ...clientBase.session.inbox,
      list: async ({ sessionID }: { sessionID: string }): Promise<SessionInboxInfo[]> => {
        if (inboxFailure !== undefined) throw inboxFailure;
        return sessionID === pendingChild
          ? [
              {
                id: "input",
                sessionID,
                time: { created: 1 },
                type: "user",
                delivery: "queue",
                payload: { text: "queued" },
              },
            ]
          : [];
      },
    },
    form: {
      ...clientBase.session.form,
      list: async (input: { sessionID: string }) => {
        await pendingRead("form", readError)(input);
        return [];
      },
    },
  },
  permission: {
    ...clientBase.permission,
    list: (input: { sessionID: string }) => pendingRead("permission", readError)(input),
  },
  experimental: {
    ...clientBase.experimental,
    job: {
      ...clientBase.experimental.job,
      list: async () => {
        jobReads++;
        if (jobFailure !== undefined) throw jobFailure;
        return jobs;
      },
    },
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => {
    await discoveryGate;
    return client;
  },
  meetsMinimum: () => true,
}));
const { createSettlementRpc } = await import("./settlement-rpc");
const { settlementBudget, reportRetiredMembers, RETIREMENT_INFO_LIMIT } =
  await import("./settlement-diagnostics");

const savedInfo = new Map<string, unknown>();
let problems = captureProblems();
let diagnostics = captureDiagnostics();
function clearInfo() {
  savedInfo.clear();
  problems = captureProblems();
  diagnostics = captureDiagnostics();
}
/** What the plugin reported since the last `clearInfo`, or undefined for nothing. */
function reported(kind: "problems" | "diagnostics") {
  const entries = kind === "problems" ? problems() : diagnostics();
  return entries.length ? [...entries] : undefined;
}
const base = memoryContext(savedInfo);
const emptyContext = {
  ...base,
  storage: {
    ...base.storage,
    get: async (key: string) => (key === "delegation/host-id" ? "local" : base.storage.get(key)),
    scan: async () => ({ entries: [] }),
  },
};
// The root's turn ended at 10, just now to these proofs: its shell commands are still within their hold.
const proof = (timeoutMs?: number) =>
  createSettlementRpc(emptyContext, timeoutMs, () => 10).handlers["sessions.settlement"](
    { sessionID: "root" },
    { signal: new AbortController().signal },
  );

test.each([true, false])(
  "notification proof excludes finished history from the live limit (archived: %s)",
  async (archived) => {
    archivedHistory = archived;
    reads.length = 0;
    expect(await proof()).toEqual({ settlement: "subtree-v1", running: false, settled: true });
    expect(reads.some((read) => read.endsWith(":true"))).toBe(false);
    expect(reads.length).toBeLessThanOrEqual(9);
  },
);

test("unobservable live descendants retain their conservative bound", async () => {
  archivedHistory = false;
  finishedHistory = false;
  try {
    expect(await proof()).toMatchObject({ settled: false });
  } finally {
    finishedHistory = true;
  }
});

test("finished history still reveals queued input or resumed execution", async () => {
  archivedHistory = false;
  try {
    pendingChild = historical[299].id;
    expect(await proof()).toMatchObject({ settled: false });
    pendingChild = undefined;
    activeChild = historical[299].id;
    expect(await proof()).toMatchObject({ settled: false, running: true });
    activeChild = undefined;
    expect(await proof()).toMatchObject({ settled: true, running: false });
  } finally {
    pendingChild = activeChild = undefined;
  }
});

const unknown = { settlement: "subtree-v1", running: false, settled: false };

test.each([
  ["permission", ["permission"]],
  ["form", ["form"]],
  ["form and permission", ["form", "permission"]],
] as const)(
  "a root whose Location is gone is unknown, never settled or a failure (%s read)",
  async (_name, kinds) => {
    archivedHistory = true;
    vanished = new Map([["root", kinds]]);
    try {
      expect(await proof()).toEqual(unknown);
    } finally {
      vanished = new Map();
    }
  },
);

test("an idle completed descendant whose own Location is gone retires for notification proof only", async () => {
  archivedHistory = false;
  const child = historical[299].id;
  vanished = new Map(
    historical.slice(-3).map((member) => [member.id, ["form", "permission"]] as const),
  );
  clearInfo();
  try {
    expect(await proof()).toMatchObject({ settled: true, running: false });
    expect(reported("diagnostics")).toMatchObject([
      {
        code: "settlement.member_retired",
        state: "recovered",
        reason: "location_missing_idle",
        sessionID: "root",
        message: expect.stringContaining("retired from this notification proof: 3."),
      },
    ]);
    expect(reported("problems")).toBeUndefined();
    expect(await proof()).toMatchObject({ settled: true });
    expect(reported("diagnostics")).toHaveLength(1);
  } finally {
    vanished = new Map();
  }
  pendingPermission = child;
  try {
    expect(await proof()).toEqual(unknown);
  } finally {
    pendingPermission = undefined;
  }
  expect(await proof()).toMatchObject({ settled: true });
});

test("large-tree member input reads overlap within a fixed concurrency bound", async () => {
  archivedHistory = false;
  inputDelay = 2;
  inputPeak = 0;
  try {
    expect(await proof()).toMatchObject({ settled: true });
    expect(inputPeak).toBeGreaterThan(2);
    expect(inputPeak).toBeLessThanOrEqual(6);
  } finally {
    inputDelay = 0;
  }
});

test.each(["unfinished", "busy-marker", "inbox", "permission", "unreadable-jobs"] as const)(
  "a missing descendant is not retired with %s evidence",
  async (condition) => {
    archivedHistory = false;
    const child = historical[299].id;
    vanished = new Map([[child, ["form"]]]);
    clearInfo();
    if (condition === "unfinished") unfinishedChild = child;
    if (condition === "busy-marker") busyMarker = child;
    if (condition === "inbox") pendingChild = child;
    if (condition === "permission") pendingPermission = child;
    if (condition === "unreadable-jobs") jobFailure = new Error("Unreadable jobs");
    try {
      expect(await proof()).toEqual(unknown);
      expect(reported("diagnostics")).toBeUndefined();
    } finally {
      vanished = new Map();
      unfinishedChild = busyMarker = pendingChild = pendingPermission = undefined;
      jobFailure = undefined;
    }
  },
);

test.each(["inbox", "recovery"] as const)(
  "unreadable %s proof never retires a missing descendant",
  async (kind) => {
    archivedHistory = false;
    vanished = new Map([[historical[299].id, ["form"]]]);
    const failure = new NativeTransportError("Unreadable idle proof");
    if (kind === "inbox") inboxFailure = failure;
    const ctx =
      kind !== "recovery"
        ? emptyContext
        : {
            ...emptyContext,
            storage: {
              ...emptyContext.storage,
              get: async (key: string) => {
                if (key.startsWith("claude/auto-resume/")) throw failure;
                return emptyContext.storage.get(key);
              },
            },
          };
    clearInfo();
    try {
      expect(await proofWith(ctx)).toEqual(unknown);
      expect(reported("diagnostics")).toBeUndefined();
    } finally {
      vanished = new Map();
      inboxFailure = undefined;
    }
  },
);

test.each(["active", "job", "recovery"] as const)(
  "a missing descendant with %s work is never retired",
  async (kind) => {
    const child = historical[299].id;
    archivedHistory = false;
    vanished = new Map([[child, ["form", "permission"]]]);
    clearInfo();
    if (kind === "active") activeChild = child;
    if (kind === "job") jobs = [job(child)];
    try {
      expect(await proofWith(kind === "recovery" ? holding(child) : emptyContext)).toEqual({
        ...unknown,
        running: true,
      });
      expect(reported("diagnostics")).toBeUndefined();
    } finally {
      vanished = new Map();
      activeChild = undefined;
      jobs = [];
    }
  },
);

test("running work is still reported while another member's Location is gone", async () => {
  archivedHistory = false;
  vanished = new Map([["root", ["permission"]]]);
  activeChild = historical[299].id;
  try {
    expect(await proof()).toMatchObject({ settled: false, running: true });
  } finally {
    vanished = new Map();
    activeChild = undefined;
  }
});

test("unrelated native failures still fail the proof", async () => {
  archivedHistory = true;
  vanished = new Map([["root", ["permission"]]]);
  try {
    for (const tag of ["ServiceUnavailableError", "NativeTransportError"]) {
      readError = tag;
      await expect(proof()).rejects.toMatchObject({ _tag: tag });
    }
  } finally {
    vanished = new Map();
    readError = "LocationNotFoundError";
  }
});

test("a root deleted during its proof is classified unknown", async () => {
  archivedHistory = true;
  missingChild = "root";
  try {
    expect(await proof()).toEqual({ ...unknown, reason: "session_missing" });
  } finally {
    missingChild = undefined;
  }
  expect(await proof()).toMatchObject({ settled: true });
});

test.each(["root", historical[299].id])(
  "a session deleted before its input is read is classified unknown (%s)",
  async (sessionID) => {
    archivedHistory = false;
    vanished = new Map([[sessionID, ["form"]]]);
    readError = "SessionNotFoundError";
    try {
      expect(await proof()).toEqual({ ...unknown, reason: "session_missing" });
    } finally {
      vanished = new Map();
      readError = "LocationNotFoundError";
    }
    expect(await proof()).toMatchObject({ settled: true });
  },
);

test("simultaneous missing-session input reads are classified without hiding a genuine sibling failure", async () => {
  archivedHistory = true;
  vanished = new Map([["root", ["form", "permission"]]]);
  readError = "SessionNotFoundError";
  const permission = client.permission.list;
  const failure = new Error("private unexpected failure");
  try {
    expect(await proof()).toEqual({ ...unknown, reason: "session_missing" });
    client.permission.list = async () => {
      throw failure;
    };
    await expect(proof()).rejects.toMatchObject({
      errors: [expect.objectContaining({ _tag: "SessionNotFoundError" }), failure],
    });
  } finally {
    client.permission.list = permission;
    vanished = new Map();
    readError = "LocationNotFoundError";
  }
});

test("unreadable native transport is unknown but does not hide a joined RPC defect", async () => {
  archivedHistory = true;
  const form = client.session.form.list;
  const permission = client.permission.list;
  const transport = new NativeTransportError("Private proxy body");
  const defect = nativeError("RpcError", { type: "rpc.internal" });
  try {
    client.session.form.list = async () => {
      throw transport;
    };
    expect(await proof()).toEqual(unknown);
    client.permission.list = async () => {
      throw defect;
    };
    await expect(proof()).rejects.toMatchObject({ errors: [transport, defect] });
  } finally {
    client.session.form.list = form;
    client.permission.list = permission;
  }
});

test("service discovery cannot outlast the proof deadline or start reads after it", async () => {
  const gate = Promise.withResolvers<void>();
  discoveryGate = gate.promise;
  const previousReads = jobReads;
  const pending = proof(20);
  try {
    expect(await Promise.race([pending, Bun.sleep(200).then(() => "unbounded")])).toEqual({
      ...unknown,
      reason: "deadline",
    });
  } finally {
    discoveryGate = undefined;
    gate.resolve();
    await pending;
  }
  await Promise.resolve();
  expect(jobReads).toBe(previousReads);
}, 1_000);

test("caller cancellation is still cancellation, never a successful unknown proof", async () => {
  holdActive = true;
  const controller = new AbortController();
  const cancellation = new Error("Caller left");
  const pending = createSettlementRpc(emptyContext).handlers["sessions.settlement"](
    { sessionID: "root" },
    { signal: controller.signal },
  );
  controller.abort(cancellation);
  try {
    await expect(pending).rejects.toBe(cancellation);
  } finally {
    holdActive = false;
  }
});

test.each(["deadline", "caller-budget"] as const)(
  "repeated %s failures report one root problem, recover, and remain rate limited",
  async (kind) => {
    let now = 0;
    const rootID = `budget-${kind}`;
    archivedHistory = true;
    clearInfo();
    holdActive = true;
    const rpc = createSettlementRpc(emptyContext, 20, () => now);
    const successful = () =>
      rpc.handlers["sessions.settlement"](
        { sessionID: rootID },
        { signal: new AbortController().signal },
      );
    const attempt = async () => {
      const result = rpc.handlers["sessions.settlement"](
        { sessionID: rootID },
        {
          signal: kind === "caller-budget" ? AbortSignal.timeout(5) : new AbortController().signal,
        },
      );
      if (kind === "caller-budget")
        await expect(result).rejects.toMatchObject({ name: "TimeoutError" });
      else expect(await result).toEqual({ ...unknown, reason: "deadline" });
    };
    try {
      await attempt();
      expect(reported("problems")).toBeUndefined();
      now += 30_000;
      await attempt();
      expect(reported("problems")).toMatchObject([
        {
          code: "settlement.proof_budget_exhausted",
          message: expect.stringContaining("archive finished workers or restore missing folders"),
        },
      ]);
      await attempt();
      expect(reported("problems")).toHaveLength(1);
      const transitions = reported("diagnostics");
      expect(transitions).toMatchObject([
        {
          state: "failed",
          reason: kind === "deadline" ? "settlement_deadline" : "settlement_cancelled",
          sessionID: rootID,
        },
      ]);
      holdActive = false;
      expect(await successful()).toMatchObject({ settled: true });
      expect(reported("diagnostics")).toHaveLength(2);
      holdActive = true;
      await attempt();
      now += 30_000;
      await attempt();
      expect(reported("problems")).toHaveLength(1);
    } finally {
      holdActive = false;
      await successful();
    }
  },
);

test.each([
  ["connection-reset", new NativeConnectionError("Private connection error")],
  ["native-transport", new NativeTransportError("Private 5xx/non-JSON/oversized response")],
  ["native-route", new NativeNotFoundError("Private route response")],
  [
    "native-transport-and-deletion",
    new AggregateError([
      new NativeTransportError("Private native transport error"),
      nativeError("SessionNotFoundError"),
    ]),
  ],
] as const)(
  "persistent local %s failures stay unknown and report one problem after the grace",
  async (kind, failure) => {
    let now = 0;
    const rootID = `native-unavailable-${kind}`;
    archivedHistory = true;
    clearInfo();
    activeFailure = failure;
    const rpc = createSettlementRpc(emptyContext, 4_000, () => now);
    const attempt = () =>
      rpc.handlers["sessions.settlement"](
        { sessionID: rootID },
        { signal: new AbortController().signal },
      );
    try {
      expect(await attempt()).toEqual(unknown);
      now = 15_000;
      expect(await attempt()).toEqual(unknown);
      expect(reported("problems")).toBeUndefined();
      now = 30_000;
      expect(await attempt()).toEqual(unknown);
      expect(reported("problems")).toHaveLength(1);
      expect(reported("diagnostics")).toMatchObject([
        {
          code: "settlement.proof_budget_exhausted",
          reason: "settlement_native_unavailable",
          state: "failed",
          sessionID: rootID,
        },
      ]);
      now = 60_000;
      expect(await attempt()).toEqual(unknown);
      expect(reported("problems")).toHaveLength(1);
    } finally {
      activeFailure = undefined;
      await attempt();
    }
  },
);

test("an abandoned root's failure streak does not consume the next incident's grace or quiet period", async () => {
  let now = 0;
  clearInfo();
  const fail = () =>
    settlementBudget(emptyContext, "abandoned-root", "settlement_deadline", () => now);
  await fail();
  now = 5_000;
  await fail();
  now = 3 * 60 * 60_000;
  await fail();
  expect(reported("problems")).toBeUndefined();
  now += 30_000;
  await fail();
  expect(reported("problems")).toHaveLength(1);
  expect(reported("diagnostics")).toMatchObject([
    {
      state: "failed",
      attempts: 2,
    },
  ]);
  now += 120_001;
  await fail();
  expect(reported("diagnostics")).toMatchObject([{ state: "failed" }, { state: "recovered" }]);
  now += 30_000;
  await fail();
  expect(reported("problems")).toHaveLength(1);
  await settlementBudget(emptyContext, "abandoned-root", undefined, () => now);
});

/** A recovery admission nobody can yet prove ended: the ambiguous kind has no schedule to read. */
const holding = (sessionID: string) => {
  const pointer = { scheduleID: "", inputID: "input", busyAt: 1 };
  return {
    ...emptyContext,
    storage: {
      ...emptyContext.storage,
      get: async (key: string) => {
        if (key === "delegation/host-id") return "local";
        if (key === `claude/auto-resume/${sessionID}`) return pointer;
        return undefined;
      },
    },
  };
};
const proofWith = (ctx: Context) =>
  createSettlementRpc(ctx, undefined, () => 10).handlers["sessions.settlement"](
    { sessionID: "root" },
    { signal: new AbortController().signal },
  );

test("a later member's recovery hold still reads as running behind an earlier unreadable member", async () => {
  archivedHistory = false;
  vanished = new Map([["root", ["permission"]]]);
  try {
    expect(await proofWith(holding(historical[299].id))).toMatchObject({
      settled: false,
      running: true,
    });
  } finally {
    vanished = new Map();
  }
});

test("a later member's recovery hold still reads as running behind an earlier member with queued input", async () => {
  archivedHistory = false;
  pendingChild = historical[0].id;
  try {
    expect(await proofWith(holding(historical[299].id))).toMatchObject({
      settled: false,
      running: true,
    });
  } finally {
    pendingChild = undefined;
  }
});

test.each([
  ["another Location", () => ({ location: { directory: "/work/elsewhere" } })],
  ["no Location", () => ({})],
  ["a Location without a directory", () => ({ location: {} })],
  ["an empty directory", () => ({ location: { directory: "" } })],
  ["a malformed Location", () => ({ location: "/work/root" })],
] as const)(
  "a Location error that does not name the member's own is no verified answer and still fails (%s)",
  async (_name, fields) => {
    archivedHistory = true;
    vanished = new Map([["root", ["permission"]]]);
    named = fields;
    try {
      await expect(proof()).rejects.toMatchObject({ _tag: "LocationNotFoundError" });
    } finally {
      vanished = new Map();
      named = (sessionID) => ({ location: here(sessionID) });
    }
  },
);

test("a descendant's error is matched against that descendant's own Location, not the root's", async () => {
  archivedHistory = false;
  const child = historical[299].id;
  vanished = new Map([[child, ["form"]]]);
  try {
    named = () => ({ location: here("root") });
    await expect(proof()).rejects.toMatchObject({ _tag: "LocationNotFoundError" });
    named = (sessionID) => ({ location: here(sessionID) });
    expect(await proof()).toMatchObject({ settled: true });
  } finally {
    vanished = new Map();
    named = (sessionID) => ({ location: here(sessionID) });
  }
});

const running = { settlement: "subtree-v1", running: true, settled: false };
const stranger = "unrelated-session";

async function proofWithJobs(list: JobInfo[], failure?: unknown) {
  archivedHistory = false;
  jobs = list;
  jobFailure = failure;
  jobReads = 0;
  try {
    return await proof();
  } finally {
    jobs = [];
    jobFailure = undefined;
  }
}

test.each([
  ["the root", "root"],
  ["a descendant", historical[299].id],
])(
  "a running background job on %s is running work, though no session is active",
  async (_n, id) => {
    expect(await proofWithJobs([job(id)])).toEqual(running);
  },
);

test("the job list is process-wide: only a member's job holds the tree", async () => {
  expect(await proofWithJobs([job(stranger), job("another-root")])).toEqual({
    settlement: "subtree-v1",
    running: false,
    settled: true,
  });
  expect(await proofWithJobs([job(stranger), job(historical[7].id)])).toEqual(running);
});

test("running evidence still wins over an unreadable job list", async () => {
  archivedHistory = false;
  jobFailure = new Error("connection reset");
  try {
    activeChild = historical[299].id;
    expect(await proof()).toEqual(running);
    activeChild = undefined;
    expect(await proofWith(holding(historical[299].id))).toEqual(running);
    expect(await proof()).toEqual(unknown);
  } finally {
    jobFailure = undefined;
    activeChild = undefined;
  }
});

test("the job list is read once per snapshot pass, never once per member", async () => {
  // Pre-read, then the before and after snapshots of one settled proof, over 300 members.
  expect(await proofWithJobs([])).toMatchObject({ settled: true });
  expect(jobReads).toBe(3);
});

test("retirement INFO counts are coalesced per proof root and capped", async () => {
  clearInfo();
  await reportRetiredMembers(emptyContext, "retirement-count-root", 300);
  await reportRetiredMembers(emptyContext, "retirement-count-root", 300);
  let retired = diagnostics();
  expect(retired.filter((entry) => entry.sessionID === "retirement-count-root")).toHaveLength(1);
  expect(retired[0]?.message).toContain("retired from this notification proof: 300.");
  for (let index = 0; index < 2 * RETIREMENT_INFO_LIMIT; index++)
    await reportRetiredMembers(emptyContext, `retirement-capped-root-${index}`, 300);
  retired = diagnostics();
  expect(retired.length).toBeLessThanOrEqual(RETIREMENT_INFO_LIMIT);
});

// Only shell commands left: after five idle minutes they stop holding the finished notification.
const FIVE_MINUTES = 5 * 60_000;
const proofAt = (idleFor: number) =>
  // The root's turn ended at 10.
  createSettlementRpc(emptyContext, undefined, () => 10 + idleFor).handlers["sessions.settlement"](
    { sessionID: "root" },
    { signal: new AbortController().signal },
  );
const held = { settlement: "subtree-v1", running: true, settled: false };

test("five idle minutes with only shell commands left counts them, still unsettled", async () => {
  archivedHistory = false;
  const child = historical[299].id;
  jobs = [job("root"), job(child), { ...job(child), id: "second" }, job("another-tree")];
  try {
    expect(await proofAt(FIVE_MINUTES - 1)).toEqual(held);
    expect(await proofAt(FIVE_MINUTES)).toEqual({ ...held, commands: 3 });
  } finally {
    jobs = [];
  }
});

test.each(["script", "subagent", "queued input", "running turn"] as const)(
  "a %s still holds the notification beside a shell command",
  async (other) => {
    archivedHistory = false;
    const child = historical[299].id;
    const beside = {
      id: "other",
      sessionID: child,
      status: "running" as const,
      time: { started: 1 },
    };
    jobs = [job("root")];
    if (other === "script") jobs.push({ ...beside, kind: "codemode" });
    if (other === "subagent")
      jobs.push({
        ...beside,
        kind: "subagent",
        childSessionID: "grandchild",
        agent: "build",
        description: "work",
      });
    if (other === "queued input") pendingChild = child;
    if (other === "running turn") activeChild = child;
    try {
      expect(await proofAt(FIVE_MINUTES * 2)).toEqual(held);
    } finally {
      jobs = [];
      pendingChild = activeChild = undefined;
    }
  },
);
