import { expect, spyOn, test } from "bun:test";
import {
  createSlowRequestLimiter,
  describeSlowConnect,
  describeSlowRequest,
  recordResponseBytes,
  trackSlowRequest,
  type SlowRequestReport,
} from "./slow-request.js";
test("requests under the threshold are not reported", () => {
  expect(
    describeSlowRequest({ requestType: "daemon.get_status.request", durationMs: 499 }),
  ).toBeNull();
});
test("daemon timing below the warning threshold logs the rounded duration at info", () => {
  expect(
    describeSlowRequest({ requestType: "daemon.get_status.request", durationMs: 812.4 }),
  ).toEqual({
    level: "info",
    fields: { requestType: "daemon.get_status.request", durationMs: 812 },
  });
});
test.each([
  ["daemon.get_status.request", 7999, "info"],
  ["daemon.get_status.request", 8000, "warn"],
  ["daemon.get_status.request", 9999, "warn"],
  ["daemon.get_status.request", 10000, "error"],
] as const)("%s at %d ms logs at %s", (requestType, durationMs, level) => {
  expect(describeSlowRequest({ requestType, durationMs })?.level).toBe(level);
});
test.each(["machine.list.request", "machine.remote.snapshot.request", "azure.costs.get.request"])(
  "%s waits on another machine and stays at info however long it takes",
  (requestType) => {
    expect(describeSlowRequest({ requestType, durationMs: 5200 })?.level).toBe("info");
  },
);
test("the OpenDesign account API has its own failure signal and never warns about connection time", () => {
  const requestType = "usage.opendesign.get.request";
  expect(describeSlowRequest({ requestType, durationMs: 600 })?.level).toBe("info");
  expect(describeSlowRequest({ requestType, durationMs: 10_010 })?.level).toBe("info");
});
test("native calls own their phase/outcome diagnostics instead of a second opaque warning", () => {
  expect(
    describeSlowRequest({ requestType: "opencode.call.request", durationMs: 30000 }),
  ).toBeNull();
});
test.each([
  { requestType: "restart_server_request", level: "info" },
  { requestType: "daemon.get_status.request", level: "info" },
] as const)(
  "a thrown handler keeps the elapsed-time policy: %o",
  async ({ requestType, level }) => {
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    const reports: SlowRequestReport[] = [];
    const failure = new Error("Handler failed");
    try {
      await expect(
        trackSlowRequest({
          requestType,
          run: async () => {
            now = 700;
            throw failure;
          },
          report: (slow) => reports.push(slow),
        }),
      ).rejects.toBe(failure);
      expect(reports).toEqual([{ level, fields: { requestType, durationMs: 700 } }]);
    } finally {
      clock.mockRestore();
    }
  },
);

test("a connection that said hello quickly is not reported", () => {
  expect(describeSlowConnect({ helloWaitMs: 120, admissionMs: 40 })).toBeNull();
});
test("a hello the client held back for seconds is info, with the wait named", () => {
  // The phone's JavaScript thread was blocked: the socket opened and its hello came 1.8 s later.
  expect(describeSlowConnect({ helloWaitMs: 1832.4, admissionMs: 3.2 })).toEqual({
    level: "info",
    fields: { helloWaitMs: 1832, admissionMs: 3 },
  });
});
test("only the daemon's own slow admission warns", () => {
  expect(describeSlowConnect({ helloWaitMs: 30, admissionMs: 1400 })?.level).toBe("warn");
  expect(describeSlowConnect({ helloWaitMs: 900, admissionMs: 200 })?.level).toBe("info");
});

test("tracks response bytes only for the correlated reply and escalates at ten seconds", async () => {
  let now = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  const reports: SlowRequestReport[] = [];
  try {
    await trackSlowRequest({
      requestType: "daemon.get_status.request",
      requestId: "fixture",
      run: async () => {
        recordResponseBytes({ requestId: "another-request" }, 120);
        recordResponseBytes({ requestId: "fixture", body: "private-response" }, 300);
        now = 10000;
      },
      report: (record) => reports.push(record),
    });
    expect(reports).toEqual([
      {
        level: "error",
        fields: {
          requestType: "daemon.get_status.request",
          durationMs: 10000,
          daemonMs: 10000,
          downstreamMs: 0,
          responseBytes: 300,
        },
      },
    ]);
  } finally {
    clock.mockRestore();
  }
});

test("operation budget survives distinct supplied client IDs and reports suppression on renewal", () => {
  let now = 0;
  const allow = createSlowRequestLimiter(() => now);
  const request = {
    operation: "daemon.get_status.request",
    principal: "fixture",
    level: "warn" as const,
  };
  expect(allow({ ...request, client: "fixture-a" })).toBe(0);
  for (let i = 0; i < 600; i++) expect(allow({ ...request, client: String(i) })).toBeUndefined();
  expect(allow({ ...request, client: "fixture-a", level: "error" })).toBe(0);
  now = 60_000;
  expect(allow({ ...request, client: "fixture-a" })).toBe(600);
});

test("distinct admitted devices still share their principal's budget", () => {
  const allow = createSlowRequestLimiter(() => 0);
  for (let index = 0; index < 16; index++) {
    expect(
      allow({
        operation: "fixture." + index,
        principal: "same",
        client: index < 8 ? "one" : "two",
        level: "warn",
      }),
    ).toBe(0);
  }
  expect(
    allow({ operation: "fixture.device", principal: "other", client: "one", level: "warn" }),
  ).toBeUndefined();
  expect(
    allow({ operation: "fixture.principal", principal: "same", client: "three", level: "warn" }),
  ).toBeUndefined();
  expect(
    allow({ operation: "fixture.principal", principal: "other", client: "three", level: "warn" }),
  ).toBe(1);
});
