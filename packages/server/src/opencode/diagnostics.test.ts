import { expect, mock, spyOn, test } from "bun:test";
import { EventStreamDiagnostics, NativeCallDiagnostics } from "./diagnostics.js";
import { OpenCodeConnection } from "./connection.js";

test("1386 event-stream failures retain two ongoing warnings and one complete recovery, then rearm", async () => {
  const warnings: Record<string, unknown>[] = [];
  let now = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const diagnostics = new EventStreamDiagnostics(
    new OpenCodeConnection({
      logger: {
        debug() {},
        info() {},
        error() {},
        warn(fields) {
          warnings.push(fields);
        },
      },
    }),
  );
  try {
    for (let attempt = 1; attempt <= 1386; attempt++) {
      await diagnostics.failed("opencode_unavailable");
      now += 3000;
    }
    expect(warnings).toHaveLength(2);
    diagnostics.recovered();
    expect(warnings).toHaveLength(3);
    expect(warnings[2]).toMatchObject({
      attempts: 1386,
      downtimeMs: 4_158_000,
      status: "recovered",
    });
    const incident = warnings[0]!.incidentId;
    await diagnostics.failed("opencode_unavailable");
    now += 61_000;
    await diagnostics.failed("opencode_unavailable");
    expect(warnings).toHaveLength(4);
    expect(warnings[3]!.incidentId).not.toBe(incident);
    expect(warnings[3]).toMatchObject({ attempts: 2, downtimeMs: 61_000 });
  } finally {
    clock.mockRestore();
  }
});

test("OpenCode stopped from Settings raises no outage warning, and its outage clock starts at Start", async () => {
  const warnings: Record<string, unknown>[] = [];
  const outcomes: string[] = [];
  let now = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const logger = {
    debug() {},
    info() {},
    error() {},
    warn(fields: Record<string, unknown>) {
      warnings.push(fields);
    },
  };
  const diagnostics = new EventStreamDiagnostics(new OpenCodeConnection({ logger }));
  try {
    for (let attempt = 0; attempt < 400; attempt++) {
      await diagnostics.failed("opencode_stopped");
      now += 3000;
    }
    // Start lifts the hold; a brief gap before the new server answers is not a 20-minute outage.
    await diagnostics.failed("opencode_unavailable");
    expect(warnings).toEqual([]);
    const calls = new NativeCallDiagnostics(
      { ...logger, warn: (fields) => outcomes.push(String(fields.errorCode)) },
      () => now,
    );
    calls.record({
      requestId: "stopped",
      operation: "session.list",
      route: "/api/session",
      status: 0,
      errorCode: "opencode_stopped",
      durationMs: 900,
      activationWaitMs: 0,
      nativeCallMs: 0,
    });
    expect(outcomes).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

test("attributes cold activation separately and aggregates repeated latency by native operation", () => {
  const lines: Array<{ level: string; fields: Record<string, unknown> }> = [];
  let now = 0;
  const diagnostics = new NativeCallDiagnostics(
    {
      info: (fields) => lines.push({ level: "info", fields }),
      debug: (fields) => lines.push({ level: "debug", fields }),
      warn: (fields) => lines.push({ level: "warn", fields }),
      error: (fields) => lines.push({ level: "error", fields }),
    },
    () => now,
  );
  const cold = {
    requestId: "cold",
    clientId: "caller-supplied private label",
    operation: "rpc.info.get",
    route: "/api/rpc/{rpcID}/{method}",
    status: 200,
    errorCode: null,
    durationMs: 15000,
    activationWaitMs: 14000,
    nativeCallMs: 800,
  };
  diagnostics.record(cold);
  expect(lines[0]).toMatchObject({
    level: "error",
    fields: {
      ...cold,
      clientId: expect.stringMatching(/^[a-f0-9]{16}$/),
      daemonMs: 14200,
      suppressed: 0,
    },
  });
  expect(JSON.stringify(lines)).not.toContain(cold.clientId);
  diagnostics.record(cold);
  expect(lines).toHaveLength(1);
  now = 60001;
  diagnostics.record({ ...cold, requestId: "later" });
  expect(lines[1]?.fields).toMatchObject({ suppressed: 1, requestId: "later" });
  diagnostics.record({ ...cold, operation: "session.list", nativeCallMs: 6000 });
  expect(lines).toHaveLength(2);
  diagnostics.record({ ...cold, operation: "session.get", status: 0, errorCode: "timeout" });
  expect(lines.at(-1)?.level).toBe("error");
  diagnostics.record({
    ...cold,
    operation: "session.cancelled",
    status: 0,
    errorCode: "cancelled",
    nativeCallMs: 6000,
  });
  expect(lines.at(-1)?.level).toBe("info");
});

test("a failed call is named for what happened; only a slow one is a slow request", () => {
  const lines: Array<{ level: string; message: string; fields: Record<string, unknown> }> = [];
  const diagnostics = new NativeCallDiagnostics({
    info: (fields, message) => lines.push({ level: "info", message, fields }),
    debug: (fields, message) => lines.push({ level: "debug", message, fields }),
    warn: (fields, message) => lines.push({ level: "warn", message, fields }),
    error: (fields, message) => lines.push({ level: "error", message, fields }),
  });
  const call = {
    requestId: "call",
    route: "/api/rpc/{rpcID}/{method}",
    status: 0,
    errorCode: null as string | null,
    durationMs: 30006,
    activationWaitMs: 3,
    nativeCallMs: 30000,
  };
  diagnostics.record({ ...call, operation: "rpc.projects.list", errorCode: "timeout" });
  diagnostics.record({ ...call, operation: "rpc.config.read", errorCode: "opencode_unavailable" });
  diagnostics.record({
    ...call,
    operation: "rpc.info.get",
    errorCode: "location_not_ready",
    activationWaitMs: 30000,
    nativeCallMs: 0,
  });
  diagnostics.record({ ...call, operation: "session.get", status: 502, errorCode: null });
  diagnostics.record({
    ...call,
    operation: "rpc.catalog.model.list",
    status: 200,
    nativeCallMs: 5200,
  });
  // The per-outcome transition lines are a separate, info-level record.
  const named = lines.filter(({ message }) => message !== "OpenCode transport transition");
  expect(named.map(({ level, message }) => ({ level, message }))).toEqual([
    {
      level: "error",
      message:
        "OpenCode did not answer in time: rpc.projects.list. Try again; if this keeps happening, check OpenCode on this host.",
    },
    {
      level: "error",
      message:
        "OpenCode was not available: rpc.config.read. Check OpenCode on this host, then try again.",
    },
    {
      level: "error",
      message: "OpenCode is still activating this folder's plugins: rpc.info.get",
    },
    {
      level: "error",
      message:
        "OpenCode call failed: session.get (HTTP 502). Retry the action; if it still fails, check OpenCode on this host.",
    },
    {
      level: "error",
      message:
        "OpenCode answered slowly: rpc.catalog.model.list. If this keeps happening, check OpenCode on this host.",
    },
  ]);
  // The fields a reader needs to tell a stall from a slow answer are unchanged.
  expect(named[0]!.fields).toMatchObject({ errorCode: "timeout", nativeCallMs: 30000 });
});

test("disabled native automation listing is an expected refusal, not a retained problem", () => {
  const warnings: string[] = [];
  const diagnostics = new NativeCallDiagnostics({
    info() {},
    debug() {},
    error() {},
    warn: (_fields, message) => warnings.push(message),
  });
  const timing = {
    operation: "experimental.automation.list",
    route: "/api/experimental/automation",
    durationMs: 801,
    activationWaitMs: 212,
    nativeCallMs: 589,
  };
  diagnostics.result(
    {
      requestId: "disabled",
      status: 403,
      headers: {},
      error: null,
      body: {
        encoding: "json",
        data: {
          _tag: "ForbiddenError",
          message: "Automations are disabled. Set automations to true in config to enable them.",
        },
      },
    },
    timing,
  );
  expect(warnings).toEqual([]);
  // An unrelated refusal, or a write, remains actionable.
  diagnostics.result(
    {
      requestId: "blocked",
      status: 403,
      headers: {},
      error: null,
      body: { encoding: "json", data: { _tag: "ForbiddenError", message: "Permission denied" } },
    },
    timing,
  );
  expect(warnings).toHaveLength(1);
  diagnostics.result(
    {
      requestId: "write",
      status: 403,
      headers: {},
      error: null,
      body: {
        encoding: "json",
        data: {
          _tag: "ForbiddenError",
          message: "Automations are disabled. Set automations to true in config to enable them.",
        },
      },
    },
    { ...timing, operation: "experimental.automation.create" },
  );
  expect(warnings).toHaveLength(2);
});

test("an expired native blob does not become a retained problem", () => {
  const warnings: string[] = [];
  const diagnostics = new NativeCallDiagnostics({
    info() {},
    debug() {},
    error() {},
    warn: (_fields, message) => warnings.push(message),
  });
  const timing = {
    operation: "experimental.blob.content",
    route: "/api/experimental/blob/{blobID}/content",
    durationMs: 800,
    activationWaitMs: 0,
    nativeCallMs: 800,
  };
  const reply = {
    requestId: "blob",
    headers: {},
    error: null,
    body: {
      encoding: "json" as const,
      data: { _tag: "BlobNotFoundError", blobID: "blob_test", message: "Blob not found" },
    },
  };
  diagnostics.result({ ...reply, status: 404 }, timing);
  expect(warnings).toEqual([]);
  diagnostics.result({ ...reply, status: 502, body: { encoding: "empty" } }, timing);
  expect(warnings).toHaveLength(1);
});

test("an oversized VCS diff reports the display limit without hiding other call failures", () => {
  const notices: string[] = [];
  const warnings: Array<{ operation: unknown; errorCode: unknown }> = [];
  const diagnostics = new NativeCallDiagnostics({
    info: (_fields, message) => notices.push(message),
    debug() {},
    error() {},
    warn: ({ operation, errorCode }) => warnings.push({ operation, errorCode }),
  });
  const timing = {
    operation: "vcs.diff",
    route: "/api/vcs/diff",
    durationMs: 4_000,
    activationWaitMs: 0,
    nativeCallMs: 4_000,
  };
  const reply = {
    requestId: "diff",
    status: 0,
    headers: {},
    body: { encoding: "empty" as const },
    error: { code: "too_large", message: "Native response exceeds 8 MiB" },
  };
  diagnostics.result(reply, timing);
  expect(warnings).toEqual([]);
  expect(notices).toEqual(["OpenCode VCS diff exceeds the response size limit"]);

  diagnostics.result({ ...reply, error: { code: "timeout", message: "Timed out" } }, timing);
  diagnostics.result(reply, { ...timing, operation: "vcs.status", route: "/api/vcs/status" });
  expect(warnings).toEqual([
    { operation: "vcs.diff", errorCode: "timeout" },
    { operation: "vcs.status", errorCode: "too_large" },
  ]);
});

test("native read refusals stay below warn even after the slow threshold", () => {
  const warnings: unknown[] = [];
  const info: unknown[] = [];
  let now = 0;
  const diagnostics = new NativeCallDiagnostics(
    {
      info: ({ operation, durationMs }) => {
        if (typeof durationMs === "number") info.push(operation);
      },
      debug() {},
      error() {},
      warn: ({ operation }) => warnings.push(operation),
    },
    () => now,
  );
  const timing = {
    operation: "vcs.base",
    route: "/api/vcs/base",
    durationMs: 4_000,
    activationWaitMs: 0,
    nativeCallMs: 4_000,
  };
  const error = {
    _tag: "ServiceUnavailableError",
    service: "vcs",
    message: "Choose a review base",
  };
  const reply = { requestId: "base", headers: {}, status: 503, error: null };
  diagnostics.result({ ...reply, body: { encoding: "json", data: error } }, timing);
  diagnostics.result(
    {
      ...reply,
      status: 0,
      error: { code: "too_large", message: "Response exceeds the wire limit" },
      body: { encoding: "empty" },
    },
    { ...timing, operation: "session.message.list", route: "/api/session/{sessionID}/message" },
  );
  diagnostics.result(
    {
      ...reply,
      status: 0,
      error: { code: "bad_request", message: "Folder does not exist" },
      body: { encoding: "empty" },
    },
    {
      ...timing,
      operation: "location.get",
      route: "/api/location",
      refusalReason: "folder_missing",
    },
  );
  now += 60_001;
  diagnostics.result(
    { ...reply, body: { encoding: "json", data: { ...error, message: "Git failed" } } },
    timing,
  );
  expect(warnings).toEqual(["vcs.base"]);
  expect(info).toEqual(["vcs.base", "session.message.list", "location.get"]);
});

test("an oversized native message page is expected, but a failed list still warns", () => {
  const info = mock(() => {});
  const warn = mock(() => {});
  const diagnostics = new NativeCallDiagnostics({ debug() {}, error() {}, info, warn });
  const reply = {
    requestId: "message-page",
    status: 0,
    headers: {},
    body: { encoding: "empty" as const },
  };
  const timing = {
    operation: "session.message.list",
    route: "/api/session/{sessionID}/message",
    durationMs: 700,
    activationWaitMs: 0,
    nativeCallMs: 679,
  };
  diagnostics.result(
    { ...reply, error: { code: "too_large", message: "Native response exceeds 8 MiB" } },
    timing,
  );
  expect(warn).not.toHaveBeenCalled();
  expect(info).toHaveBeenCalledWith(
    expect.objectContaining({ expectedRefusal: true, errorCode: "too_large", nativeCallMs: 679 }),
    "OpenCode message page exceeds the response size limit",
  );

  diagnostics.result({ ...reply, error: { code: "timeout", message: "Timed out" } }, timing);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedRefusal: false,
      operation: timing.operation,
      errorCode: "timeout",
    }),
    expect.stringContaining("OpenCode did not answer in time: session.message.list"),
  );
});

test("handled catalog and message reads keep expected refusals below warn", () => {
  const warnings: string[] = [];
  const info: string[] = [];
  const diagnostics = new NativeCallDiagnostics({
    info: ({ operation, durationMs }) => {
      if (typeof durationMs === "number") info.push(String(operation));
    },
    debug() {},
    error() {},
    warn: ({ operation }) => warnings.push(String(operation)),
  });
  const refuse = (operation: string, code: string, message: string, refusalReason?: string) =>
    diagnostics.result(
      {
        requestId: operation,
        status: 0,
        headers: {},
        error: { code, message },
        body: { encoding: "empty" },
      },
      {
        operation,
        route: "/api/test",
        durationMs: 4_000,
        activationWaitMs: 0,
        nativeCallMs: 4_000,
        refusalReason,
      },
    );
  for (const entry of ["agent", "model", "provider"]) {
    refuse(`rpc.catalog.${entry}.list`, "bad_request", "Folder does not exist", "folder_missing");
  }
  refuse("session.message.get", "too_large", "Response exceeds the wire limit");
  refuse(
    "rpc.catalog.agent.list",
    "bad_request",
    "Folder could not be accessed",
    "folder_unreadable",
  );
  refuse("rpc.catalog.model.list", "opencode_unavailable", "OpenCode is unavailable");
  refuse("session.message.get", "timeout", "Timed out");
  refuse("rpc.config.read", "folder_missing", "Folder does not exist", "folder_missing");
  expect(warnings).toEqual(["rpc.catalog.agent.list", "session.message.get", "rpc.config.read"]);
  expect(info).toEqual([
    "rpc.catalog.agent.list",
    "rpc.catalog.model.list",
    "rpc.catalog.provider.list",
    "session.message.get",
  ]);
});

test("an ordinary info-level native answer does not suggest a slow or unhealthy service", () => {
  const lines: { level: string; message: string }[] = [];
  const diagnostics = new NativeCallDiagnostics({
    info: (_fields, message) => lines.push({ level: "info", message }),
    debug() {},
    error() {},
    warn: (_fields, message) => lines.push({ level: "warn", message }),
  });
  const call = {
    requestId: "ordinary",
    operation: "vcs.diff",
    route: "/api/vcs/diff",
    status: 200,
    errorCode: null,
    durationMs: 1900,
    activationWaitMs: 200,
    nativeCallMs: 1700,
  };
  diagnostics.record(call);
  expect(lines).toEqual([{ level: "info", message: "OpenCode call completed: vcs.diff" }]);
});

test("ordinary slow answers stay in daemon.log; a service stall keeps one representative warning per severity", () => {
  const warnings: string[] = [];
  const info: string[] = [];
  const errors: string[] = [];
  const diagnostics = new NativeCallDiagnostics(
    {
      info: (_fields, message) => info.push(message),
      debug() {},
      warn: (_fields, message) => warnings.push(message),
      error: (_fields, message) => errors.push(message),
    },
    () => 0,
  );
  const call = {
    requestId: "answer",
    operation: "rpc.projects.list",
    route: "/api/rpc/{rpcID}/{method}",
    status: 200,
    errorCode: null,
    durationMs: 5500,
    activationWaitMs: 0,
    nativeCallMs: 5500,
  };
  diagnostics.record(call);
  for (const operation of ["session.get", "vcs.get"]) {
    diagnostics.record({ ...call, operation, durationMs: 8500 });
    diagnostics.record({ ...call, operation, durationMs: 18_000 });
  }
  expect(info).toEqual(["OpenCode call completed: rpc.projects.list"]);
  expect(warnings).toHaveLength(1);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("OpenCode answered slowly: session.get");
});

test("a recovered reload does not warn, but continuing native call failures do", () => {
  const warnings: string[] = [];
  let now = 0;
  const diagnostics = new NativeCallDiagnostics(
    { info() {}, debug() {}, error() {}, warn: (_fields, message) => warnings.push(message) },
    () => now,
  );
  const failure = {
    requestId: "call",
    operation: "session.get",
    route: "/api/session/{sessionID}",
    status: 0,
    errorCode: "opencode_unavailable",
    durationMs: 6000,
    activationWaitMs: 0,
    nativeCallMs: 0,
  };
  diagnostics.record(failure);
  now += 5000;
  diagnostics.record({ ...failure, status: 200, errorCode: null, durationMs: 10 });
  now += 30_000;
  diagnostics.record(failure);
  expect(warnings).toEqual([]);
  now += 30_000;
  diagnostics.record({ ...failure, durationMs: 20 });
  expect(warnings).toEqual([
    "OpenCode was not available: session.get. Check OpenCode on this host, then try again.",
  ]);
});

test("a typed Claude pool refusal names the pool; a malformed quota request still reports HTTP 400", () => {
  const warnings: string[] = [];
  const diagnostics = new NativeCallDiagnostics({
    debug() {},
    error() {},
    warn: (_fields, message) => warnings.push(message),
  });
  const timing = {
    operation: "rpc.ccproxy.quota.get",
    route: "/api/rpc/{rpcID}/{method}",
    durationMs: 3008,
    activationWaitMs: 0,
    nativeCallMs: 3004,
  };
  const result = (data: unknown) =>
    diagnostics.result(
      {
        requestId: "quota",
        status: 400,
        headers: {},
        error: null,
        body: { encoding: "json", data },
      },
      timing,
    );
  const type = "ccproxy.unavailable";
  result({
    _tag: "RpcError",
    type,
    message: "cc-proxy is not set up on this host",
    data: { code: "not_configured" },
  });
  expect(warnings).toEqual([]);
  result({
    _tag: "RpcError",
    type,
    message: "cc-proxy is unavailable on this host",
    data: { code: "unavailable" },
  });
  expect(warnings).toEqual(["cc-proxy is unavailable on this host"]);
  const otherWarnings: string[] = [];
  const other = new NativeCallDiagnostics({
    debug() {},
    error() {},
    warn: (_fields, message) => otherWarnings.push(message),
  });
  other.result(
    {
      requestId: "bad",
      status: 400,
      headers: {},
      error: null,
      body: { encoding: "json", data: { _tag: "InvalidRequestError" } },
    },
    timing,
  );
  expect(otherWarnings[0]).toContain("rpc.ccproxy.quota.get (HTTP 400)");
});

test("OpenCode Go's limits answered 503, however slowly, are not retained as a failure or a stall", () => {
  const lines: Array<{ level: string; message: string }> = [];
  const log = (level: string) => (_fields: unknown, message: string) =>
    lines.push({ level, message });
  const diagnostics = new NativeCallDiagnostics({
    info: log("info"),
    debug: log("debug"),
    warn: log("warn"),
    error: log("error"),
  });
  const limits = (status: number) =>
    diagnostics.result(
      { requestId: "limits", status, headers: {}, error: null, body: { encoding: "empty" } },
      {
        operation: "experimental.usage.limits",
        route: "/api/experimental/usage/limits",
        durationMs: 5634,
        activationWaitMs: 4731,
        nativeCallMs: 597,
      },
    );
  // A host with no OpenCode Console: HTTP 503 each time, from 1 to 5 s on a loaded one.
  limits(503);
  expect(lines).toEqual([]);
  // Another status is still a fault.
  limits(500);
  expect(lines.map((line) => line.level).filter((level) => level !== "info")).not.toEqual([]);
});
