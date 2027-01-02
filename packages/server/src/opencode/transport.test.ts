import "@hoorse/protocol/arktype.config";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { field, isRecord } from "@hoorse/protocol/guards";
import { TESTED_OPENCODE_VERSION } from "@hoorse/protocol/opencode-version";
import { newerThanTested } from "../../../../test-utils/opencode-version.js";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type } from "arktype";
import { createLogger } from "../server/logger.js";
import { OpenCodeBridge, type OpenCodeBridgeOptions, type OpenCodePermission } from "./index.js";
import { OpenCodeConnection, OpenCodeFault, type OpenCodeLogger } from "./connection.js";
import { awaitLocationReady } from "./activation.js";
import { createTestHoorseDaemon } from "../server/test-utils/hoorse-daemon.js";
import type { DaemonExtensionContext } from "../server/extension.js";
import { openSessionSocket } from "../server/test-utils/websocket-client.js";
import { SessionDelivery } from "../server/session/owned-subscriptions/index.js";
import type {
  OpenCodeBody,
  OpenCodeCallRequest,
  OpenCodeNativeEvent,
  OpenCodeOutbound,
  OpenCodeReplayCursor,
} from "@hoorse/protocol/opencode";
import { waitFor } from "../../../../test-utils/bun.js";
import { DaemonProblemStore } from "../server/problem-log/store.js";
import {
  UsageCache,
  USAGE_MAX_AGE_MS,
  USAGE_REFRESH_AFTER_MS,
  USAGE_UNAVAILABLE_BACKOFF_MS,
} from "../utils/usage-cache.js";
import { closing, stopping } from "../../../../test-utils/closing.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

const OWNER: readonly OpenCodePermission[] = [
  "daemon.read",
  "daemon.manage",
  "session.read",
  "session.write",
  "session.manage",
  "files.read",
  "files.write",
  "automation.manage",
];
const VIEWER: readonly OpenCodePermission[] = ["daemon.read", "session.read", "files.read"];
const onePixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);
const digest = (bytes: Buffer) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

test("the retired tool image preview route is refused without reaching OpenCode", async () => {
  await withBridge(async ({ native, bridge }) => {
    const path = "/api/hoorse/session/ses_image/message/msg_image/tool/read_image/image/0";
    const { payload } = await bridge.call(["session.read"], call({ method: "GET", path }));
    expect(payload.error?.code).toBe("not_allowed");
    expect(native.seen).toEqual([]);
  });
});

test("only a stored file's hash reaches OpenCode's media route", async () => {
  await using native = closing(nativeService());
  await using bridge = closing(new OpenCodeBridge({ endpoint: native.endpoint }));
  for (const name of [
    "..%2F..%2Fopencode.db",
    "%2e%2e%5cauth.json",
    "abc",
    "A".repeat(64),
    "0".repeat(65),
  ]) {
    const path = `/api/experimental/media/${name}`;
    const { payload } = await bridge.call(["session.read"], call({ method: "GET", path }));
    expect(payload.error?.code).toBe("not_allowed");
  }
  expect(native.seen).toEqual([]);
});

test("a stored image's bytes need session.read, as its message does", async () => {
  const hash = digest(onePixel);
  await using native = closing(
    nativeService({
      script(path) {
        if (path === `/api/experimental/media/${hash}`)
          return new Response(new Uint8Array(onePixel));
        return undefined;
      },
    }),
  );
  await using bridge = closing(new OpenCodeBridge({ endpoint: native.endpoint }));
  const read = (permissions: readonly OpenCodePermission[]) =>
    bridge.call(permissions, call({ method: "GET", path: `/api/experimental/media/${hash}` }));
  expect((await read(["files.read"])).payload.error?.code).toBe("permission_denied");
  expect(native.seen).toEqual([]);
  expect((await read(["session.read"])).payload).toMatchObject({
    status: 200,
    error: null,
    body: { encoding: "base64", data: onePixel.toString("base64") },
  });
});

test("policy refusals identify the fixed route and reason without request data", async () => {
  await using native = closing(nativeService());
  const records: Record<string, unknown>[] = [];
  await using bridge = closing(
    new OpenCodeBridge({
      endpoint: native.endpoint,
      logger: {
        debug() {},
        info: (fields) => records.push(fields),
        warn() {},
        error() {},
      },
    }),
  );
  const request = call({
    requestId: "unlogged-request-id",
    method: "GET",
    path: "/api/fs/read/not-for-logs-private.txt",
  });
  for (const query of [undefined, { "unlogged-key": "unlogged-value" }]) {
    const { payload } = await bridge.call(OWNER, { ...request, query });
    expect(payload.error?.code).toBe("bad_request");
  }
  expect(records).toMatchObject([
    { operation: "fs.read", route: "/api/fs/read/*", refusalReason: "folder_required" },
    { operation: "fs.read", route: "/api/fs/read/*", refusalReason: "query_not_allowlisted" },
  ]);
  expect(JSON.stringify(records)).not.toMatch(/unlogged|not-for-logs-private/);
});

test("upstream SSE loss and recovery are bounded reason transitions without native error text", async () => {
  await using native = closing(nativeService());
  const records: Array<{ fields: Record<string, unknown>; message: string }> = [];
  let warnings = 0;
  const log = (fields: Record<string, unknown>, message: string) =>
    records.push({ fields, message });
  await using bridge = closing(
    new OpenCodeBridge({
      endpoint: native.endpoint,
      logger: {
        debug: log,
        info: log,
        warn: (fields, message) => {
          warnings++;
          log(fields, message);
        },
        error: log,
      },
    }),
  );
  using _stop = { [Symbol.dispose]: bridge.observeEvents(() => {}) };
  await waitFor(() => expect(native.connections).toBe(1));
  native.drop();
  await waitFor(() =>
    expect(records.some(({ fields }) => fields.code === "opencode.events.recovered")).toBe(true),
  );
  expect(records.filter(({ fields }) => fields.code === "opencode.events.down")).toHaveLength(1);
  expect(warnings).toBe(0);
  expect(JSON.stringify(records)).not.toContain(native.endpoint.password);
  expect(JSON.stringify(records)).not.toContain(native.endpoint.url);
});

test("a long SSE outage retains bounded ongoing milestones and its total duration on recovery", async () => {
  const native = nativeService();
  const home = await mkdtemp(join(tmpdir(), "outage-problem-log-"));
  const store = new DaemonProblemStore({ hoorseHome: home });
  const records: Array<{ level: string; fields: Record<string, unknown> }> = [];
  const log = (level: string) => (fields: Record<string, unknown>, message: string) => {
    records.push({ level, fields });
    if (level === "warn") store.recordLine(JSON.stringify({ level: 40, msg: message, ...fields }));
  };
  let now = Date.now();
  const started = now;
  let diagnoses = 0;
  let serviceAvailable = true;
  let endpointAttempts = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const bridge = new OpenCodeBridge({
    endpointProvider: async () => {
      endpointAttempts++;
      if (!serviceAvailable) throw new Error("PRIVATE_NATIVE_FAILURE_SENTINEL");
      return native.endpoint;
    },
    unavailableContext: async () => {
      diagnoses++;
      return { reason: "listener_mismatch", port: 12345, registeredPID: 789, listenerPID: 456 };
    },
    logger: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
  });
  const stop = bridge.observeEvents(() => {});
  const retained = () => records.filter((record) => record.level === "warn");
  try {
    await waitFor(() => expect(native.connections).toBe(1));
    serviceAvailable = false;
    native.setEventsAvailable(false);
    await waitFor(() =>
      expect(records.some(({ fields }) => fields.code === "opencode.events.down")).toBe(true),
    );
    now = started + 61_000;
    await waitFor(() => expect(retained()).toHaveLength(1), { timeout: 5000 });
    expect(retained()[0].fields).toMatchObject({
      status: "ongoing",
      downtimeMs: 61_000,
      attempts: expect.any(Number),
      reason: "listener_mismatch",
      port: 12345,
      listenerPID: 456,
    });
    now = started + 601_000;
    await waitFor(() => expect(retained()).toHaveLength(2), { timeout: 5000 });
    const attempts = endpointAttempts;
    now = started + 4_150_950;
    await waitFor(() => expect(endpointAttempts).toBeGreaterThan(attempts), { timeout: 5000 });
    expect(retained()).toHaveLength(2);
    expect(diagnoses).toBe(2);
    native.setEventsAvailable(true);
    serviceAvailable = true;
    await waitFor(() => expect(retained()).toHaveLength(3), { timeout: 5000 });
    const recoveryAttempts = retained()[2].fields.attempts;
    expect(retained()[2].fields).toMatchObject({
      code: "opencode.events.recovered",
      status: "recovered",
      downtimeMs: 4_150_950,
      attempts: expect.any(Number),
      incidentId: retained()[0].fields.incidentId,
    });
    store.flushSync();
    await using reloaded = closing(new DaemonProblemStore({ hoorseHome: home }));
    const stored = reloaded.list().daemon;
    expect(stored.entries).toHaveLength(3);
    expect(
      stored.entries.find((entry) => entry.message.includes("recovered"))?.contexts[0]?.fields,
    ).toMatchObject({
      status: "recovered",
      downtimeMs: "4150950",
      attempts: String(recoveryAttempts),
      listenerPID: "456",
    });
    expect(JSON.stringify(stored)).not.toContain(native.endpoint.password);
  } finally {
    stop();
    await bridge.close();
    clock.mockRestore();
    store.close();
    await native.close();
    await rm(home, { recursive: true, force: true });
  }
}, 20000);

test("an SSE-only outage does not blame an authenticated endpoint's listener", async () => {
  await using native = closing(nativeService());
  const records: Record<string, unknown>[] = [];
  let diagnoses = 0;
  let now = Date.now();
  using _clock = spyOn(Date, "now").mockImplementation(() => now);
  await using bridge = closing(
    new OpenCodeBridge({
      endpoint: native.endpoint,
      unavailableContext: async () => {
        diagnoses++;
        return { reason: "unverified_listener" };
      },
      logger: {
        debug() {},
        info() {},
        error() {},
        warn(fields) {
          records.push(fields);
        },
      },
    }),
  );
  using _stop = { [Symbol.dispose]: bridge.observeEvents(() => {}) };
  await waitFor(() => expect(native.connections).toBe(1));
  native.setEventsAvailable(false);
  await waitFor(() => expect(native.connections).toBeGreaterThan(1));
  now += 61_000;
  await waitFor(() => expect(records).toHaveLength(1), { timeout: 5000 });
  expect(records[0]).toMatchObject({ reason: "http", status: "ongoing" });
  expect(diagnoses).toBe(0);
});

test("slow bridge diagnostics expose only validated operation templates and outcome, never native values", async () => {
  await using native = closing(nativeService());
  const lines: Array<Record<string, unknown>> = [];
  const log = (fields: Record<string, unknown>) => lines.push(fields);
  const logger = { debug: log, info: log, warn: log, error() {} };
  await using bridge = closing(new OpenCodeBridge({ endpoint: native.endpoint, logger }));
  using _clock = spyOn(performance, "now").mockImplementation(() => (ticks += 600));
  let ticks = 0;
  await bridge.call(
    OWNER,
    call({ requestId: "trace", method: "GET", path: "/api/session/private-session", query: {} }),
  );
  expect(lines).toContainEqual(
    expect.objectContaining({
      requestId: "trace",
      operation: "session.get",
      route: "/api/session/{sessionID}",
      status: 200,
      errorCode: null,
      activationWaitMs: 0,
      nativeCallMs: expect.any(Number),
    }),
  );
  expect(JSON.stringify(lines)).not.toContain("private-session");
});

test.each([
  ["GET", "/api/session/missing", "session.get", 404, "info"],
  ["GET", "/api/session/missing/message", "session.message.list", 404, "info"],
  ["GET", "/api/session/missing/inbox", "session.inbox.list", 404, "info"],
  ["GET", "/api/session/missing/permission", "session.permission.list", 404, "info"],
  ["GET", "/api/session/missing/form", "session.form.list", 404, "info"],
  ["DELETE", "/api/session/missing", "session.remove", 404, "warn"],
  ["GET", "/api/session", "session.list", 404, "warn"],
  ["GET", "/api/session/global/form", "session.form.list", 404, "warn"],
  ["GET", "/api/session/broken", "session.get", 502, "warn"],
] as const)(
  "%s %s (%s) keeps HTTP %d at its diagnostic level",
  async (method, path, operation, status, level) => {
    const lines: { level: string; durationMs: unknown }[] = [];
    const capture = (loggedLevel: string) => (fields: Record<string, unknown>) => {
      if (fields.requestId === "native-response" && fields.operation === operation)
        lines.push({ level: loggedLevel, durationMs: fields.durationMs });
    };
    const logger = {
      debug() {},
      info: capture("info"),
      warn: capture("warn"),
      error: capture("error"),
    };
    await withBridge(
      async ({ bridge, folder }) => {
        let ticks = 0;
        using _clock = spyOn(performance, "now").mockImplementation(
          () => (ticks += operation === "session.message.list" ? 4_000 : 600),
        );
        const result = await bridge.call(
          OWNER,
          call({
            method,
            path,
            requestId: "native-response",
            query: path === "/api/session/global/form" ? { "location[directory]": folder } : {},
          }),
        );
        expect(result.payload).toMatchObject({ status, error: null });
        expect(lines).toEqual([{ level, durationMs: expect.any(Number) }]);
        if (operation === "session.message.list")
          expect(Number(lines[0].durationMs)).toBeGreaterThanOrEqual(10_000);
      },
      { logger, script: () => new Response(null, { status }) },
    );
  },
);
test("an explicit socket reply deadline covers a slow native round trip", async () => {
  const native = nativeService();
  const daemon = await createTestHoorseDaemon({ opencodeBridge: { endpoint: native.endpoint } });
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  let delayed: ReturnType<typeof setTimeout> | undefined;
  try {
    const application = await openSessionSocket(daemon.port);
    socket = application;
    // Deliver after the helper's one-second default, without loading the machine.
    delayed = setTimeout(() => {
      application.send({
        type: "opencode.call.request",
        requestId: "cold",
        method: "GET",
        path: "/api/session",
      });
    }, 1_500);
    const { payload } = await application.reply("opencode.call.response", "cold", {
      timeout: 10_000,
    });
    expect(payload.error).toBeNull();
    expect(payload.body).toEqual({ encoding: "json", data: { data: { echo: "/api/session" } } });
  } finally {
    clearTimeout(delayed);
    await socket?.close();
    await daemon.close();
    await native.close();
  }
}, 15_000);

interface Seen {
  method: string;
  path: string;
  search: URLSearchParams;
  body: string;
  headers: Headers;
}

// A stand-in for the OpenCode HTTP API: records every request and streams events on demand.
interface NativeOptions {
  version?: string;
  slowPaths?: string[];
  // A canned native answer for a path, e.g. a diff, with its status when not 200.
  replies?: Record<string, unknown>;
  statuses?: Record<string, number>;
  // Answers a path by how many requests it has now seen (1 for the first); undefined falls
  // through to the defaults. The request signal lets a held answer end with its request.
  script?: (
    path: string,
    count: number,
    signal: AbortSignal,
    search: URLSearchParams,
  ) => Response | Promise<Response> | undefined;
}
function nativeService(options: NativeOptions = {}) {
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const seen: Seen[] = [];
  const aborted: string[] = [];
  let connections = 0;
  let eventsAvailable = true;
  let version = options.version ?? TESTED_OPENCODE_VERSION;
  let pid = process.pid;
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/event") {
        connections++;
        if (!eventsAvailable) return new Response(null, { status: 503 });
        let current: ReadableStreamDefaultController<Uint8Array>;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              current = controller;
              streams.add(controller);
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: "server.connected", data: { serverID: "srv" } })}\n\n`,
                ),
              );
            },
            cancel() {
              streams.delete(current);
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname === "/api/info") return Response.json({ version, pid });
      const body = await request.text();
      const received: Seen = {
        method: request.method,
        path: url.pathname,
        search: url.searchParams,
        body,
        headers: request.headers,
      };
      seen.push(received);
      const scripted = options.script?.(
        url.pathname,
        seen.filter((entry) => entry.path === url.pathname).length,
        request.signal,
        url.searchParams,
      );
      if (scripted) return scripted;
      if (options.slowPaths?.includes(url.pathname)) {
        await new Promise<void>((resolve) => {
          request.signal.addEventListener("abort", () => {
            aborted.push(url.pathname);
            resolve();
          });
        });
        return new Response(null, { status: 499 });
      }
      const reply = options.replies?.[url.pathname];
      if (reply !== undefined)
        return Response.json(reply, { status: options.statuses?.[url.pathname] ?? 200 });
      if (url.pathname === READY) return activePlugins();
      if (isCatchUpInventory(received)) return Response.json(EMPTY_SESSION_PAGE);
      return Response.json({ data: { echo: url.pathname } });
    },
  });
  return {
    endpoint: { url: `http://127.0.0.1:${server.port}`, password: "fixture-not-a-credential" },
    seen,
    aborted,
    get connections() {
      return connections;
    },
    setEventsAvailable(available: boolean) {
      eventsAvailable = available;
      if (!available) {
        for (const controller of streams) controller.close();
        streams.clear();
      }
    },
    // A replacement instance: its version, and a new process.
    setVersion(next: string, nextPid = pid + 1) {
      version = next;
      pid = nextPid;
    },
    emit(...events: OpenCodeNativeEvent[]) {
      const frames = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
      for (const controller of streams) controller.enqueue(encoder.encode(frames));
    },
    drop() {
      for (const controller of streams) controller.close();
      streams.clear();
    },
    async close() {
      for (const controller of streams) controller.close();
      streams.clear();
      await server.stop(true);
    },
  };
}

// A daemon's notification catch-up starts each new event stream by listing the unarchived
// sessions (push/catch-up.ts). The stand-in lists none, as an empty host does, so the catch-up
// finishes on that one read and asks the plugin nothing more.
const EMPTY_SESSION_PAGE = { data: [], cursor: {} };
function isCatchUpInventory(request: Seen): boolean {
  return (
    request.method === "GET" &&
    request.path === "/api/session" &&
    [...request.search]
      .map(([key, value]) => `${key},${value}`)
      .sort((a, b) => a.localeCompare(b))
      .join("&") === "archived,false&limit,200"
  );
}

function call(
  request: Omit<OpenCodeCallRequest, "type" | "requestId"> & { requestId?: string },
): OpenCodeCallRequest {
  return { type: "opencode.call.request", requestId: "r", ...request };
}

async function withBridge(
  run: (context: {
    native: ReturnType<typeof nativeService>;
    bridge: OpenCodeBridge;
    folder: string;
  }) => Promise<void>,
  {
    protectedPaths,
    replies,
    usageCache,
    ...options
  }: Omit<NativeOptions, "replies"> &
    Omit<OpenCodeBridgeOptions, "protectedPaths"> & {
      protectedPaths?: (folder: string) => string[];
      replies?: (folder: string) => Record<string, unknown>;
      usageCache?: UsageCache;
    } = {},
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "s3-pass-")));
  using _removal = removeAfter(root);
  const folder = join(root, "project");
  await mkdir(folder);
  await using native = closing(nativeService({ ...options, replies: replies?.(folder) }));
  await using bridge = closing(
    new OpenCodeBridge({
      endpoint: native.endpoint,
      controlFolder: join(root, "control"),
      rpcMethods: {
        "info.get": { permissions: ["daemon.read"], folder: "control" },
        "git.commit": { permissions: ["files.write"], folder: "target" },
      },
      ...options,
      protectedPaths: protectedPaths?.(folder),
    }),
  );
  bridge.usageCache = usageCache;
  await run({ native, bridge, folder });
}

test("both project list paths leave a project whose folders are gone to OpenCode's own sweep", async () => {
  const root = await mkdtemp(join(tmpdir(), "project-projection-"));
  using _removal = removeAfter(root);
  const existing = join(root, "existing");
  const missing = join(root, "missing");
  const file = join(root, "file");
  await mkdir(existing);
  await writeFile(file, "not a directory");
  // OpenCode archives a project whose folders are all gone (hourly, after an hour idle) and then
  // stops listing it, so the daemon passes every row on as listed: no folder is probed.
  const rows = [
    { id: "present", canonical: existing, sandboxes: [] },
    { id: "gone", canonical: missing, sandboxes: [] },
    { id: "file-project", canonical: file, sandboxes: [] },
    { id: "gone-git", canonical: missing, sandboxes: [], vcs: "git" },
    { id: "sandboxes", canonical: existing, sandboxes: [existing, missing] },
    { id: "global", canonical: missing, sandboxes: [] },
  ];
  // The rows live in this host's temp folder, so the native list marks them.
  const expected = rows.map((row) => Object.assign({}, row, { temporary: true }));
  expect(await listProjects(rows)).toEqual(expected);
});

/** The project list as a viewer gets it. No worktree is read. */
async function listProjects(native: unknown[]) {
  let listed: unknown;
  await withBridge(
    async (context) => {
      const { payload } = await context.bridge.call(
        VIEWER,
        call({ method: "GET", path: "/api/project" }),
      );
      expect(payload.error).toBeNull();
      listed = field(payload.body, "data");
      expect(paths(context.native)).not.toContain("/api/worktree");
    },
    { replies: () => ({ "/api/project": native }) },
  );
  return listed;
}

test("the native project list marks throwaway folders temporary and nothing else", async () => {
  const throwaway = [
    { id: "scratch", canonical: "/private/tmp/claude-501/work/scratchpad" },
    { id: "session", canonical: "/private/var/folders/ab/cdef/T/opencode/repro/session-dir" },
  ];
  // No `sandboxes` list, so the projection keeps each row without probing its folder.
  const rows = [...throwaway, { id: "app", canonical: "/Users/someone/work/app" }];
  const expected = [
    ...throwaway.map((row) => Object.assign({}, row, { temporary: true })),
    rows[2],
  ];
  expect(await listProjects(rows)).toEqual(expected);
});

test("an unchanged project list asked with its tag is a 304 without a body", async () => {
  const rows = [{ id: "app", canonical: "/Users/someone/work/app" }];
  await withBridge(
    async ({ bridge }) => {
      const list = async (tag: string) =>
        (
          await bridge.call(
            VIEWER,
            call({ method: "GET", path: "/api/project", headers: { "if-none-match": tag } }),
          )
        ).payload;
      const first = await list('""');
      expect(first.status).toBe(200);
      expect(field(first.body, "data")).toEqual(rows);
      expect(await list(first.headers.etag)).toMatchObject({
        status: 304,
        body: { encoding: "empty" },
      });
    },
    { replies: () => ({ "/api/project": rows }) },
  );
});

test("readiness timeouts stay distinct from missing registration and allow fresh discovery", async () => {
  const root = await mkdtemp(join(tmpdir(), "readiness-timeout-"));
  const file = join(root, "service.json");
  let ready = false;
  let infoReads = 0;
  const gate = Promise.withResolvers<void>();
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/api/info") {
        infoReads++;
        if (!ready) await gate.promise;
        return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
      }
      return Response.json([]);
    },
  });
  const bridge = new OpenCodeBridge({ serviceFile: file });
  try {
    await writeFile(
      file,
      JSON.stringify({
        id: "private",
        pid: process.pid,
        version: TESTED_OPENCODE_VERSION,
        url: server.url.origin,
        password: "private-fixture",
      }),
    );
    const responses = await Promise.all(
      [0, 1].map((index) =>
        bridge.call(
          VIEWER,
          call({ method: "GET", path: "/api/project", requestId: `timeout-${index}` }),
        ),
      ),
    );
    expect(infoReads).toBe(1);
    for (const response of responses)
      expect(response.payload.error).toEqual({
        code: "opencode_unavailable",
        message: "OpenCode took too long to respond. Try again.",
      });
    ready = true;
    gate.resolve();
    const recovered = await bridge.call(
      VIEWER,
      call({ method: "GET", path: "/api/project", requestId: "recovered" }),
    );
    expect(recovered.payload.error).toBeNull();
    expect(recovered.payload.body).toEqual({ encoding: "json", data: [] });
    expect(infoReads).toBe(2);
  } finally {
    gate.resolve();
    await bridge.close();
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 10_000);

test("non-timeout discovery failures keep generic redacted wording", async () => {
  const root = await mkdtemp(join(tmpdir(), "readiness-refused-"));
  using _removal = removeAfter(root);
  const file = join(root, "service.json");
  await using server = stopping(
    Bun.serve({
      development: true,
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("private-auth-body", { status: 401 }),
    }),
  );
  await using bridge = closing(new OpenCodeBridge({ serviceFile: file }));
  const expected = {
    code: "opencode_unavailable",
    message: "OpenCode is unavailable",
  };
  expect(
    (await bridge.call(VIEWER, call({ method: "GET", path: "/api/project" }))).payload.error,
  ).toEqual(expected);
  await writeFile(
    file,
    JSON.stringify({
      id: "private",
      pid: process.pid,
      version: TESTED_OPENCODE_VERSION,
      url: server.url.origin,
      password: "private-fixture",
    }),
  );
  expect(
    (await bridge.call(VIEWER, call({ method: "GET", path: "/api/project" }))).payload.error,
  ).toEqual(expected);
});

test("an OpenCode that is not answering reports what is down, for reads and for changes", async () => {
  // A port that was just free and has nobody listening: the connection is refused.
  const closed = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(""),
  });
  const url = closed.url.origin;
  await closed.stop(true);
  await using bridge = closing(
    new OpenCodeBridge({ endpoint: { url, password: "private-fixture" } }),
  );
  const requests = [
    call({ method: "GET", path: "/api/session", requestId: "read" }),
    call({
      method: "PATCH",
      path: "/api/session/ses_1",
      body: { title: "t" },
      requestId: "change",
    }),
  ];
  for (const request of requests) {
    const { payload } = await bridge.call(OWNER, request);
    expect(payload.error).toEqual({
      code: "opencode_unavailable",
      message: "OpenCode is unavailable",
    });
    expect(JSON.stringify(payload)).not.toContain(url);
  }
});

test("an unavailable call keeps only a fixed cause category, for diagnostics", async () => {
  const closed = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(""),
  });
  const url = closed.url.origin;
  await closed.stop(true);
  const root = await mkdtemp(join(tmpdir(), "fault-cause-"));
  const faults: unknown[] = [];
  const onFault = (fault: OpenCodeFault, request: { requestId: string; operation: string }) =>
    faults.push({ code: fault.code, cause: fault.cause, ...request });
  const refused = new OpenCodeBridge({ endpoint: { url, password: "private-fixture" }, onFault });
  const unregistered = new OpenCodeBridge({ serviceFile: join(root, "service.json"), onFault });
  try {
    for (const [requestId, bridge] of [
      ["refused", refused],
      ["unregistered", unregistered],
    ] as const) {
      const { payload } = await bridge.call(
        OWNER,
        call({ method: "GET", path: "/api/session", requestId }),
      );
      // The wire answer is unchanged: the cause stays in the daemon.
      expect(payload.error).toEqual({
        code: "opencode_unavailable",
        message: "OpenCode is unavailable",
      });
    }
    expect(faults).toEqual([
      {
        code: "opencode_unavailable",
        cause: { stage: "call", kind: "refused" },
        requestId: "refused",
        operation: "session.list",
      },
      {
        code: "opencode_unavailable",
        cause: { stage: "discovery", kind: "registration" },
        requestId: "unregistered",
        operation: "session.list",
      },
    ]);
    // Non-enumerable, as Error's own `cause`: the daemon's `err` log serializer does not copy it.
    const fault = new OpenCodeFault("opencode_unavailable", "x", {
      cause: { stage: "call", kind: "reset" },
    });
    expect(Object.keys(fault)).not.toContain("cause");
    expect(fault.cause).toEqual({ stage: "call", kind: "reset" });
    let logged = "";
    createLogger(
      { level: "error" },
      {
        write: (line) => {
          logged = line;
        },
      },
    ).error({ err: fault }, "x");
    expect(logged).toContain("opencode_unavailable");
    expect(logged).not.toContain("kind");
  } finally {
    await refused.close();
    await unregistered.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("pool RPCs use the control folder and require read or manage permission", async () => {
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  await withBridge(
    async ({ native, bridge, folder }) => {
      for (const [method, permissions] of [
        ["ccproxy.quota.get", VIEWER],
        ["sessions.pending.list", VIEWER],
        ["ccproxy.accounts.check", OWNER],
      ] as const) {
        const path = `/api/rpc/opencode-improved/${method}`;
        const request = call({ method: "POST", path, body: { input: {} } });
        const response = await bridge.call(permissions, request);
        expect(response.payload.error).toBeNull();
        const seen = native.seen.find((row) => row.path.endsWith(method));
        expect(seen?.search.get("location[directory]")).toBe(join(folder, "..", "control"));
      }
      const before = native.seen.length;
      const path = "/api/rpc/opencode-improved/ccproxy.accounts.check";
      const refused = call({ method: "POST", path, body: { input: {} } });
      const denied = await bridge.call(VIEWER, refused);
      expect(denied.payload.error?.code).toBe("permission_denied");
      expect(native.seen).toHaveLength(before);
    },
    { rpcMethods: openCodeRpcMethods },
  );
});

// The usage cache in front of OpenCode Go's limits and the Claude pool's quota, on the test's clock.
const usageCaches: UsageCache[] = [];
let usageDir: string | undefined;
let usageNow = 1_800_000_000_000;
const tick = (ms: number) => {
  usageNow += ms;
};
afterEach(async () => {
  for (const cache of usageCaches.splice(0)) cache.close();
  if (usageDir) await rm(usageDir, { recursive: true, force: true });
  usageDir = undefined;
});
async function openUsageCache() {
  usageDir ??= await mkdtemp(join(tmpdir(), "usage-bridge-"));
  const cache = new UsageCache(join(usageDir, "usage-cache.sqlite"), () => usageNow);
  usageCaches.push(cache);
  return cache;
}
const QUOTA = "/api/rpc/opencode-improved/ccproxy.quota.get";
const CHECK = "/api/rpc/opencode-improved/ccproxy.accounts.check";
const callsTo = (native: ReturnType<typeof nativeService>, path: string) =>
  native.seen.filter((row) => row.path === path).length;
const limits = (folder: string, extra: { requestId?: string; refresh?: boolean } = {}) =>
  call({ method: "GET", path: LIMITS, query: { "location[directory]": folder }, ...extra });
const answersLimits = (path: string) =>
  path === LIMITS ? Response.json({ data: { go: 1 } }) : undefined;

test("OpenCode Go's limits come from the usage cache under five minutes old, and from OpenCode after", async () => {
  await withBridge(
    async ({ native, bridge, folder }) => {
      const first = await bridge.call(VIEWER, limits(folder));
      tick(USAGE_MAX_AGE_MS - 1);
      const second = await bridge.call(VIEWER, limits(folder));
      expect(callsTo(native, LIMITS)).toBe(1);
      expect(second.payload).toEqual(first.payload);
      // A manual Refresh accepts only a reading under a minute old.
      await bridge.call(VIEWER, limits(folder, { refresh: true }));
      expect(callsTo(native, LIMITS)).toBe(2);
      tick(USAGE_REFRESH_AFTER_MS - 1);
      await bridge.call(VIEWER, limits(folder, { refresh: true }));
      expect(callsTo(native, LIMITS)).toBe(2);
      tick(1);
      await bridge.call(VIEWER, limits(folder, { refresh: true }));
      expect(callsTo(native, LIMITS)).toBe(3);
      tick(USAGE_MAX_AGE_MS);
      await bridge.call(VIEWER, limits(folder));
      expect(callsTo(native, LIMITS)).toBe(4);
    },
    { usageCache: await openUsageCache(), script: answersLimits },
  );
});

test("a restarted daemon answers the Claude pool's quota from the stored reading", async () => {
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  const request = call({ method: "POST", path: QUOTA, body: { input: {} } });
  let stored: OpenCodeBody | undefined;
  await withBridge(
    async ({ bridge }) => {
      stored = (await bridge.call(VIEWER, request)).payload.body;
    },
    { usageCache: await openUsageCache(), rpcMethods: openCodeRpcMethods },
  );
  await withBridge(
    async ({ native, bridge }) => {
      const { payload } = await bridge.call(VIEWER, request);
      expect(callsTo(native, QUOTA)).toBe(0);
      if (stored === undefined) throw new Error("The first read stored no body");
      expect(payload.body).toEqual(stored);
    },
    { usageCache: await openUsageCache(), rpcMethods: openCodeRpcMethods },
  );
});

test("OpenDesign's reading is stored per account, answers a failed read marked stale, and hides with none", async () => {
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  const path = "/api/rpc/opencode-improved/opendesign.usage.get";
  const quota = { plan: "go", observedAt: 1, windows: [], stale: false };
  let account = "first";
  let failing = true;
  const warned: string[] = [];
  const log = () => {};
  const warn = (_bindings: unknown, message: string) => void warned.push(message);
  const logger = { debug: log, info: log, warn, error: log };
  await withBridge(
    async ({ native, bridge }) => {
      bridge.openDesignAccount = async () => account;
      const read = async () => {
        const request = call({ method: "POST", path, body: { input: {} } });
        return field(field((await bridge.call(VIEWER, request)).payload.body, "data"), "output");
      };
      // Nothing stored: the failed answer passes, its quota null, and the next read asks again. One
      // log line per outage.
      expect(await read()).toEqual({ quota: null, failed: "request failed" });
      await read();
      failing = false;
      expect(await read()).toEqual({ quota });
      expect(await read()).toEqual({ quota });
      expect(callsTo(native, path)).toBe(3);
      failing = true;
      tick(USAGE_MAX_AGE_MS);
      expect(await read()).toEqual({ quota: { ...quota, stale: true } });
      await read();
      expect(warned).toEqual(Array(2).fill("opendesign quota read failed (request failed)"));
      account = "second";
      expect(await read()).toEqual({ quota: null, failed: "request failed" });
    },
    {
      logger,
      usageCache: await openUsageCache(),
      rpcMethods: openCodeRpcMethods,
      script: (asked) =>
        asked === path
          ? Response.json({
              output: failing ? { quota: null, failed: "request failed" } : { quota },
            })
          : undefined,
    },
  );
});

test("a failed usage read answers the last stored reading, and an answer that is not stored is not kept", async () => {
  let failing = true;
  await withBridge(
    async ({ native, bridge, folder }) => {
      // Nothing stored: OpenCode's failure is the answer, and the next read asks again.
      expect((await bridge.call(VIEWER, limits(folder))).payload.status).toBe(500);
      expect((await bridge.call(VIEWER, limits(folder))).payload.status).toBe(500);
      expect(callsTo(native, LIMITS)).toBe(2);
      failing = false;
      const good = await bridge.call(VIEWER, limits(folder));
      expect(good.payload.status).toBe(200);
      failing = true;
      tick(USAGE_MAX_AGE_MS);
      expect((await bridge.call(VIEWER, limits(folder))).payload).toEqual(good.payload);
      expect(callsTo(native, LIMITS)).toBe(4);
    },
    {
      usageCache: await openUsageCache(),
      script: (path) =>
        path === LIMITS && failing
          ? Response.json({ error: "down" }, { status: 500 })
          : answersLimits(path),
    },
  );
});

test("OpenCode Go's limits answered 503 are checked again after ten minutes, and the daemon says so once per change", async () => {
  // A host with no OpenCode Console answers 503 every time. It is normal there, not a fault: no warning,
  // no problem entry, and no call to OpenCode while the answer holds.
  const lines: { level: string; msg: string }[] = [];
  const logger: OpenCodeLogger = {
    debug: (_fields, msg) => lines.push({ level: "debug", msg }),
    info: (_fields, msg) => lines.push({ level: "info", msg }),
    warn: (_fields, msg) => lines.push({ level: "warn", msg }),
    error: (_fields, msg) => lines.push({ level: "error", msg }),
  };
  let signedIn = false;
  await withBridge(
    async ({ native, bridge, folder }) => {
      for (let again = 0; again < 3; again++) {
        const reply = await bridge.call(VIEWER, limits(folder));
        expect(reply.payload.status).toBe(503);
        tick(60_000);
      }
      expect(callsTo(native, LIMITS)).toBe(1);
      // A card's Refresh asks again once the last answer is a minute old.
      expect((await bridge.call(VIEWER, limits(folder, { refresh: true }))).payload.status).toBe(
        503,
      );
      expect(callsTo(native, LIMITS)).toBe(2);
      tick(USAGE_UNAVAILABLE_BACKOFF_MS - 1);
      await bridge.call(VIEWER, limits(folder));
      expect(callsTo(native, LIMITS)).toBe(2);
      tick(1);
      await bridge.call(VIEWER, limits(folder));
      expect(callsTo(native, LIMITS)).toBe(3);
      expect(lines.filter((line) => line.level !== "debug")).toEqual([
        {
          level: "info",
          msg: "OpenCode usage limits are unavailable on this host; checking again in about 10 minutes",
        },
      ]);
      // Signed in later: the next check answers, normally and from the cache after that.
      signedIn = true;
      tick(USAGE_UNAVAILABLE_BACKOFF_MS);
      const good = await bridge.call(VIEWER, limits(folder));
      expect(good.payload.status).toBe(200);
      expect(good.payload.body).toEqual({ encoding: "json", data: { data: { go: 1 } } });
      await bridge.call(VIEWER, limits(folder));
      expect(callsTo(native, LIMITS)).toBe(4);
      expect(lines.filter((line) => line.level !== "debug")).toEqual([
        {
          level: "info",
          msg: "OpenCode usage limits are unavailable on this host; checking again in about 10 minutes",
        },
        { level: "info", msg: "OpenCode usage limits are available again" },
      ]);
    },
    {
      usageCache: await openUsageCache(),
      logger,
      script: (path) =>
        path === LIMITS && !signedIn
          ? Response.json(
              { _tag: "ServiceUnavailableError", message: "Reconnect" },
              { status: 503 },
            )
          : answersLimits(path),
    },
  );
});

test("a stored usage reading needs the permission the read needs", async () => {
  await withBridge(
    async ({ native, bridge, folder }) => {
      await bridge.call(VIEWER, limits(folder));
      const denied = await bridge.call(["files.read"], limits(folder));
      expect(denied.payload.error?.code).toBe("permission_denied");
      expect(callsTo(native, LIMITS)).toBe(1);
    },
    { usageCache: await openUsageCache(), script: answersLimits },
  );
});

test("the Claude pool's quota is stored, and checking an account drops it", async () => {
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  await withBridge(
    async ({ native, bridge }) => {
      const rpc = (permissions: readonly OpenCodePermission[], path: string) =>
        bridge.call(permissions, call({ method: "POST", path, body: { input: {} } }));
      await rpc(VIEWER, QUOTA);
      await rpc(VIEWER, QUOTA);
      expect(callsTo(native, QUOTA)).toBe(1);
      // A refused check changes nothing; a check that ran makes the next read ask again.
      await rpc(VIEWER, CHECK);
      await rpc(VIEWER, QUOTA);
      expect(callsTo(native, QUOTA)).toBe(1);
      await rpc(OWNER, CHECK);
      await rpc(VIEWER, QUOTA);
      expect(callsTo(native, QUOTA)).toBe(2);
    },
    { usageCache: await openUsageCache(), rpcMethods: openCodeRpcMethods },
  );
});

const SessionEventDataSchema = type({ sessionID: "string" });

test("unlisted and refused routes fail closed without reaching OpenCode", async () => {
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  // Every terminal and Git panel method has been removed; the rows below send a few of them.
  expect(Object.keys(openCodeRpcMethods).filter((name) => /^(terminal|git)\./.test(name))).toEqual(
    [],
  );
  await withBridge(
    async ({ native, bridge, folder }) => {
      const refused = [
        { method: "GET" as const, path: "/api/credential" },
        { method: "GET" as const, path: "/api/config" },
        { method: "GET" as const, path: "/auth/connect/code" },
        { method: "POST" as const, path: "/api/pair" },
        { method: "GET" as const, path: "/api/event" },
        { method: "POST" as const, path: "/api/session/ses_1/synthetic", body: {} },
        { method: "POST" as const, path: "/api/session/ses_1/permission", body: {} },
        { method: "PATCH" as const, path: "/api/experimental/config", body: {} },
        { method: "GET" as const, path: "/api/unknown" },
        { method: "GET" as const, path: "/api/session/../credential" },
        { method: "GET" as const, path: "/api/%63redential" },
        { method: "GET" as const, path: "/api/session?x=1" },
        { method: "GET" as const, path: "/api/session#x" },
        { method: "GET" as const, path: "http://127.0.0.1:3737/api/info" },
        { method: "POST" as const, path: "/api/rpc/other-plugin/x", body: { input: {} } },
        { method: "POST" as const, path: "/api/rpc/opencode-improved/peer.launch", body: {} },
        // Removed in an earlier version; older clients still send them.
        {
          method: "POST" as const,
          path: "/api/rpc/opencode-improved/terminal.catalog.invalidate",
          body: { input: {} },
        },
        {
          method: "POST" as const,
          path: "/api/rpc/opencode-improved/terminal.catalog.list",
          body: { input: {} },
        },
        {
          method: "POST" as const,
          path: "/api/rpc/opencode-improved/git.branches",
          query: { "location[directory]": folder },
          body: { input: { query: "", limit: 20 } },
        },
        // Removed in an earlier version; older clients still send them.
        {
          method: "POST" as const,
          path: "/api/rpc/opencode-improved/usage.codex.get",
          body: { input: {} },
        },
        {
          method: "POST" as const,
          path: "/api/rpc/opencode-improved/usage.codex.refresh",
          body: { input: {} },
        },
        {
          method: "POST" as const,
          path: "/api/rpc/opencode-improved/accounts.preferences.get",
          body: { input: {} },
        },
        {
          method: "POST" as const,
          path: "/api/rpc/opencode-improved/accounts.preferences.set",
          body: { input: {} },
        },
        // ChatGPT sign-in went with Codex; the four native routes are refused.
        {
          method: "POST" as const,
          path: "/api/integration/openai/connect/oauth",
          body: {},
        },
        { method: "GET" as const, path: "/api/integration/openai/connect/oauth/att_1" },
        { method: "DELETE" as const, path: "/api/integration/openai/connect/oauth/att_1" },
        {
          method: "POST" as const,
          path: "/api/integration/openai/connect/oauth/att_1/complete",
          body: {},
        },
        // Raw catalogs carry provider settings and headers with resolved {env:}/{file:} values.
        { method: "GET" as const, path: "/api/agent" },
        { method: "GET" as const, path: "/api/model" },
        { method: "GET" as const, path: "/api/model/default" },
        { method: "GET" as const, path: "/api/provider/openai" },
        { method: "GET" as const, path: "/api/reference" },
        { method: "GET" as const, path: "/api/plugin" },
        { method: "GET" as const, path: "/api/plugin/gui" },
        { method: "POST" as const, path: "/api/credential/cred_1/activate" },
        { method: "GET" as const, path: "/api/integration/x/connect/command/att_1" },
        {
          method: "POST" as const,
          path: "/api/integration/claude-agent/connect/external",
          body: {},
        },
        {
          method: "POST" as const,
          path: "/api/integration/opencode-improved.host:x/connect/key",
          body: { key: "k" },
        },
      ];
      const olderOwner: readonly OpenCodePermission[] = [...OWNER];
      for (const attempt of refused) {
        const reply = await bridge.call(olderOwner, call(attempt));
        expect({ path: attempt.path, error: reply.payload.error?.code }).toEqual({
          path: attempt.path,
          error: "not_allowed",
        });
        expect(reply.payload.status).toBe(0);
      }
      expect(native.seen).toEqual([]);
      // The bridge still serves an allowlisted method after the refusals.
      const kept = await bridge.call(
        olderOwner,
        call({
          method: "POST",
          path: "/api/rpc/opencode-improved/mcp.folder.get",
          query: { "location[directory]": folder },
          body: { input: {} },
        }),
      );
      expect(kept.payload.error).toBeNull();
      expect(native.seen.map(({ path }) => path)).toContain(
        "/api/rpc/opencode-improved/mcp.folder.get",
      );
    },
    {
      rpcMethods: openCodeRpcMethods,
      replies: () => ({
        "/api/rpc/opencode-improved/mcp.folder.get": { output: { servers: [] } },
      }),
    },
  );
});

test("a path only the route table used to refuse gets the generic refusal, even with a bad parameter", async () => {
  await withBridge(async ({ native, bridge }) => {
    for (const path of ["/api/provider/%ZZ", "/api/agent/%00"]) {
      const reply = await bridge.call([...OWNER], call({ method: "GET", path }));
      expect(reply.payload.error).toEqual({
        code: "not_allowed",
        message: "Native operation is not allowlisted",
      });
    }
    expect(native.seen).toEqual([]);
  });
});

test("session.background requires session.write and forwards the native POST", async () => {
  await withBridge(
    async ({ native, bridge }) => {
      const background = call({ method: "POST", path: "/api/session/ses_1/background" });
      const viewer = await bridge.call(VIEWER, background);
      expect(viewer.payload.error?.code).toBe("permission_denied");
      expect(native.seen).toEqual([]);
      const writer = await bridge.call(["session.write"], background);
      expect(writer.payload.error).toBeNull();
      expect(writer.payload.status).toBe(204);
      expect(writer.payload.body).toEqual({ encoding: "empty" });
      expect(native.seen).toHaveLength(1);
      expect(native.seen[0]).toMatchObject({
        method: "POST",
        path: "/api/session/ses_1/background",
        body: "",
      });
    },
    {
      script: (path) =>
        path === "/api/session/ses_1/background" ? new Response(null, { status: 204 }) : undefined,
    },
  );
});

// Editing an automation can rewrite a code or shell action that runs with its creating session's
// authority, so the update needs what create needs.
test("automation.update needs automation.manage and session.write and forwards the native PATCH", async () => {
  await withBridge(async ({ native, bridge }) => {
    const body = { name: "Renamed", timeout: "10 minutes" };
    const update = call({ method: "PATCH", path: "/api/experimental/automation/aut_1", body });
    for (const permissions of [
      VIEWER,
      ["automation.manage"],
      ["session.read", "session.write"],
    ] as const) {
      const denied = await bridge.call(permissions, update);
      expect({ permissions, error: denied.payload.error?.code }).toEqual({
        permissions,
        error: "permission_denied",
      });
    }
    expect(native.seen).toEqual([]);
    const writer = await bridge.call(OWNER, update);
    expect(writer.payload.error).toBeNull();
    expect(writer.payload.status).toBe(200);
    expect(native.seen).toHaveLength(1);
    expect(native.seen[0]).toMatchObject({
      method: "PATCH",
      path: "/api/experimental/automation/aut_1",
    });
    expect(JSON.parse(native.seen[0].body)).toEqual(body);
    // Only the update is allowed: the automation's other methods stay as they were (its allowlisted sub-routes, Run now
    // among them, are protocol/src/opencode-routes.test.ts's).
    const put = await bridge.call(
      OWNER,
      call({ method: "PUT", path: "/api/experimental/automation/aut_1", body }),
    );
    expect(put.payload.error?.code).toBe("not_allowed");
    const collection = await bridge.call(
      OWNER,
      call({ method: "PATCH", path: "/api/experimental/automation", body }),
    );
    expect(collection.payload.error?.code).toBe("not_allowed");
  });
});

test("a read-only principal reads but cannot mutate, and OpenCode is never asked", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    const read = await bridge.call(VIEWER, call({ method: "GET", path: "/api/session" }));
    expect(read.payload.error).toBeNull();
    expect(read.payload.status).toBe(200);
    expect(read.payload.body).toEqual({
      encoding: "json",
      data: { data: { echo: "/api/session" } },
    });
    native.seen.length = 0;
    const mutations = [
      call({ method: "POST", path: "/api/experimental/automation", body: {} }),
      call({ method: "POST", path: "/api/experimental/automation/aut_1/pause", body: {} }),
      call({ method: "POST", path: "/api/experimental/automation/aut_1/resume", body: {} }),
      call({ method: "DELETE", path: "/api/experimental/automation/aut_1" }),
      call({ method: "PATCH", path: "/api/experimental/automation/aut_1", body: { name: "x" } }),
      call({ method: "POST", path: "/api/session/ses_1/fork", body: {} }),
      call({ method: "POST", path: "/api/session/ses_1/background" }),
      call({ method: "POST", path: "/api/session/ses_1/generate", body: {} }),
      call({ method: "POST", path: "/api/session/ses_1/prompt", body: { text: "hi" } }),
      call({ method: "PATCH", path: "/api/session/ses_1", body: { title: "x" } }),
      call({ method: "DELETE", path: "/api/session/ses_1" }),
      call({ method: "POST", path: "/api/session", body: { location: { directory: folder } } }),
      call({ method: "POST", path: "/api/rpc/opencode-improved/git.commit", body: { input: {} } }),
    ];
    for (const mutation of mutations) {
      const reply = await bridge.call(VIEWER, mutation);
      expect({ path: mutation.path, error: reply.payload.error?.code }).toEqual({
        path: mutation.path,
        error: "permission_denied",
      });
    }
    expect(native.seen).toEqual([]);
  });
});

test("forged ancestry, metadata and permission escalation are refused before forwarding", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    const attempts = [
      call({
        method: "POST",
        path: "/api/session",
        body: { location: { directory: folder }, parentID: "ses_parent" },
      }),
      call({
        method: "POST",
        path: "/api/session",
        body: { location: { directory: folder }, metadata: { "opencode-improved": {} } },
      }),
      call({
        method: "POST",
        path: "/api/session",
        body: {
          location: { directory: folder },
          permissions: [{ action: "*", resource: "*", effect: "invalid" }],
        },
      }),
      call({ method: "POST", path: "/api/session", body: { title: "no folder" } }),
      call({ method: "POST", path: "/api/session", body: { location: { directory: "rel" } } }),
      call({ method: "PATCH", path: "/api/session/ses_1", body: { metadata: {} } }),
      call({
        method: "PATCH",
        path: "/api/session/ses_1",
        body: { permissions: [{ action: "*", effect: "allow" }] },
      }),
      call({ method: "PATCH", path: "/api/session/ses_1", body: { archived: true } }),
      call({ method: "PATCH", path: "/api/session/ses_1", body: { title: "t", archived: false } }),
      call({ method: "POST", path: "/api/session/ses_1/prompt", body: { text: "no id" } }),
      call({ method: "GET", path: "/api/session", query: { auth_token: "x" } }),
      call({ method: "GET", path: "/api/session", body: {} }),
      call({ method: "GET", path: "/api/vcs/status" }),
      call({ method: "GET", path: "/api/vcs/status", query: { "location[directory]": "rel" } }),
      call({
        method: "GET",
        path: "/api/vcs/status",
        query: { "location[directory]": [folder, folder] },
      }),
    ];
    for (const attempt of attempts) {
      const reply = await bridge.call(OWNER, attempt);
      expect({ attempt, error: reply.payload.error?.code }).toEqual({
        attempt,
        error: "bad_request",
      });
    }
    expect(native.seen).toEqual([]);
  });
});

test("native session permission choices require session.manage and preserve their rules", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    const permissions = [{ action: "*", resource: "*", effect: "allow" }];
    for (const request of [
      call({ method: "PATCH", path: "/api/session/ses_1", body: { permissions } }),
      call({
        method: "POST",
        path: "/api/session",
        body: { location: { directory: folder }, permissions },
      }),
    ]) {
      const refused = await bridge.call(["session.read", "session.write"], request);
      expect(refused.payload.error?.code).toBe("permission_denied");
      expect(native.seen).toHaveLength(0);
      const accepted = await bridge.call(OWNER, request);
      expect(accepted.payload.error).toBeNull();
      expect(JSON.parse(native.seen.at(-1)!.body)).toEqual(request.body);
      native.seen.length = 0;
    }
  });
});

test("folders are checked and forwarded exactly as given, never left to OpenCode's cwd", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    // OpenCode keys a Location by its directory string; a symlinked folder stays itself.
    const link = join(folder, "..", "link");
    await symlink(folder, link);
    const created = await bridge.call(
      OWNER,
      call({
        method: "POST",
        path: "/api/session",
        body: { id: "ses_client", title: "t", location: { directory: link } },
      }),
    );
    expect(created.payload.error).toBeNull();
    expect(JSON.parse(native.seen[0].body)).toEqual({
      id: "ses_client",
      title: "t",
      location: { directory: link },
    });
    await bridge.call(
      OWNER,
      call({ method: "GET", path: "/api/vcs/status", query: { "location[directory]": link } }),
    );
    expect(native.seen[1].search.get("location[directory]")).toBe(link);
    for (const directory of [`${folder}/`, `${folder}/./x/..`, join(folder, "absent"), "rel"]) {
      const refused = await bridge.call(
        OWNER,
        call({
          method: "GET",
          path: "/api/vcs/status",
          query: { "location[directory]": directory },
        }),
      );
      expect({ directory, error: refused.payload.error?.code }).toEqual({
        directory,
        error: "bad_request",
      });
    }
    expect(native.seen.length).toBe(2);
  });
});

test("only range and cache validators reach OpenCode; its credentials never leave the daemon", async () => {
  await withBridge(async ({ native, bridge }) => {
    const reply = await bridge.call(
      OWNER,
      call({
        method: "GET",
        path: "/api/session/ses_1",
        headers: { "if-none-match": '"tag"' },
      }),
    );
    expect(reply.payload.status).toBe(200);
    const forwarded = native.seen[0].headers;
    expect(forwarded.get("if-none-match")).toBe('"tag"');
    expect(forwarded.get("x-opencode-directory")).toBeNull();
    expect(JSON.stringify(reply)).not.toContain(native.endpoint.password);
    expect(JSON.stringify(reply)).not.toContain(
      Buffer.from(`opencode:${native.endpoint.password}`).toString("base64"),
    );
  });
});

test("plugin RPC: control methods run in the daemon's control folder, target methods need one", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    const info = await bridge.call(
      VIEWER,
      call({ method: "POST", path: "/api/rpc/opencode-improved/info.get", body: { input: {} } }),
    );
    expect(info.payload.error).toBeNull();
    const control = native.seen.at(-1)!.search.get("location[directory]")!;
    expect(control.endsWith("/control")).toBe(true);
    const clientChosen = await bridge.call(
      VIEWER,
      call({
        method: "POST",
        path: "/api/rpc/opencode-improved/info.get",
        query: { "location[directory]": folder },
        body: { input: {} },
      }),
    );
    expect(clientChosen.payload.error?.code).toBe("bad_request");
    const noFolder = await bridge.call(
      OWNER,
      call({ method: "POST", path: "/api/rpc/opencode-improved/git.commit", body: { input: {} } }),
    );
    expect(noFolder.payload.error?.code).toBe("bad_request");
    const target = await bridge.call(
      OWNER,
      call({
        method: "POST",
        path: "/api/rpc/opencode-improved/git.commit",
        query: { "location[directory]": folder },
        body: { input: { message: "m" } },
      }),
    );
    expect(target.payload.error).toBeNull();
    expect(native.seen.at(-1)!.search.get("location[directory]")).toBe(folder);
  });
});

test.each(["2.2.4", "unrecognized"])(
  "reported older/unknown runtime keeps admitted canonical read RPCs (%s)",
  async (version) => {
    const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
    await withBridge(
      async ({ native, bridge, folder }) => {
        for (const name of [
          "config.read",
          "sessions.pending.list",
          "projects.hidden.list",
          "catalog.agent.list",
        ] as const) {
          const target = openCodeRpcMethods[name].folder === "target";
          const reply = await bridge.call(
            VIEWER,
            call({
              method: "POST",
              path: `/api/rpc/opencode-improved/${name}`,
              ...(target ? { query: { "location[directory]": folder } } : {}),
              body: { input: {} },
            }),
          );
          expect(reply.payload.error).toBeNull();
          expect(native.seen.at(-1)?.path).toBe(`/api/rpc/opencode-improved/${name}`);
        }
        const before = native.seen.length;
        for (const input of [
          { method: "POST", path: "/api/rpc/opencode-improved/config.write", body: { input: {} } },
          { method: "POST", path: "/api/session", body: { location: { directory: folder } } },
          { method: "PATCH", path: "/api/session/ses_1", body: { title: "blocked" } },
        ] as const)
          expect((await bridge.call(OWNER, call(input))).payload.error?.code).toBe(
            "version_mismatch",
          );
        expect(native.seen).toHaveLength(before);
        const denied = await bridge.call(
          [],
          call({
            method: "POST",
            path: "/api/rpc/opencode-improved/config.read",
            body: { input: {} },
          }),
        );
        expect(denied.payload.error?.code).toBe("permission_denied");
        const unknown = await bridge.call(
          OWNER,
          call({
            method: "POST",
            path: "/api/rpc/opencode-improved/unknown.read",
            body: { input: {} },
          }),
        );
        expect(unknown.payload.error).not.toBeNull();
        expect(native.seen).toHaveLength(before);
      },
      { version, rpcMethods: openCodeRpcMethods },
    );
  },
);

test.each([
  { name: "config.read", permissions: ["daemon.manage"] },
  { name: "config.read", permissions: ["daemon.read", "files.write"] },
  { name: "config.read", permissions: [] },
  { name: "config.write", permissions: ["daemon.read"] },
  { name: "custom.get", permissions: ["daemon.read"] },
] as const)(
  "old-version exemption refuses custom and altered RPC authority (%j)",
  async ({ name, permissions }) => {
    await withBridge(
      async ({ native, bridge }) => {
        const reply = await bridge.call(
          OWNER,
          call({ method: "POST", path: `/api/rpc/opencode-improved/${name}`, body: { input: {} } }),
        );
        expect(reply.payload.error?.code).toBe("version_mismatch");
        expect(native.seen).toEqual([]);
      },
      { version: "2.2.4", rpcMethods: { [name]: { permissions, folder: "control" } } },
    );
  },
);

function captureLogger() {
  const lines: {
    level: "debug" | "warn" | "error";
    fields: Record<string, unknown>;
    msg: string;
  }[] = [];
  const logger: OpenCodeLogger = {
    debug: (fields, msg) => lines.push({ level: "debug", fields, msg }),
    info: (fields, msg) => lines.push({ level: "debug", fields, msg }),
    warn: (fields, msg) => lines.push({ level: "warn", fields, msg }),
    error: (fields, msg) => lines.push({ level: "error", fields, msg }),
  };
  return { logger, problems: () => lines.filter((line) => line.level !== "debug") };
}

test("version problems: one error per older instance and one warning per newer one", async () => {
  const { logger, problems } = captureLogger();
  await withBridge(
    async ({ native, bridge }) => {
      // The stream's first connect checks the version, before anyone tries a change.
      await waitFor(() => expect(problems()).toHaveLength(1));
      const write = call({ method: "PATCH", path: "/api/session/ses_1", body: { title: "t" } });
      for (let attempt = 0; attempt < 3; attempt++)
        expect((await bridge.call(OWNER, write)).payload.error?.code).toBe("version_mismatch");
      expect(
        (await bridge.call(OWNER, call({ method: "GET", path: "/api/session" }))).payload.error,
      ).toBeNull();
      expect(problems()).toEqual([
        {
          level: "error",
          fields: {
            code: "opencode.version.older",
            version: "2.2.4",
            tested: TESTED_OPENCODE_VERSION,
          },
          msg: `OpenCode 2.2.4 is older than the tested ${TESTED_OPENCODE_VERSION}. Update OpenCode to make changes.`,
        },
      ]);
      native.setVersion(newerThanTested());
      native.drop();
      await waitFor(() => expect(problems()).toHaveLength(2), { timeout: 5_000 });
      expect((await bridge.call(OWNER, write)).payload.error).toBeNull();
      // The same instance reconnecting is not a new problem.
      native.drop();
      await waitFor(() => expect(native.connections).toBe(3), { timeout: 5_000 });
      expect((await bridge.call(OWNER, write)).payload.error).toBeNull();
      expect(problems()[1]).toEqual({
        level: "warn",
        fields: {
          code: "opencode.version.newer",
          version: newerThanTested(),
          tested: TESTED_OPENCODE_VERSION,
        },
        msg: `OpenCode ${newerThanTested()} is newer than the tested ${TESTED_OPENCODE_VERSION}.`,
      });
      expect(problems()).toHaveLength(2);
    },
    { version: "2.2.4", logger },
  );
});

test("upstream fetches turn off Bun's idle timeout; each call's AbortSignal stays the deadline", async () => {
  using sent = spyOn(globalThis, "fetch");
  await withBridge(
    async ({ native, bridge }) => {
      // A long plugin RPC (sessions.archive, up to 10 minutes) can be quiet longer than Bun's
      // 5-minute idle limit, so the forwarded request and the bridge's own reads disable it.
      const path = "/api/rpc/opencode-improved/sessions.archive";
      const reply = await bridge.call(OWNER, call({ method: "POST", path, body: { input: {} } }));
      expect(reply.payload.error).toBeNull();
      const urlOf = (target: RequestInfo | URL) =>
        target instanceof Request ? target.url : String(target);
      const upstream = sent.mock.calls.filter(([target]) =>
        urlOf(target).startsWith(native.endpoint.url),
      );
      expect(upstream.map(([target]) => new URL(urlOf(target)).pathname)).toContain(
        "/api/rpc/opencode-improved/sessions.archive",
      );
      for (const [, init] of upstream) expect(init).toMatchObject({ timeout: false });

      // The caller's signal still ends a request OpenCode never answers.
      const connection = new OpenCodeConnection({ endpoint: native.endpoint });
      const failure = await connection
        .fetch(native.endpoint, "/api/slow", { signal: AbortSignal.timeout(100) })
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ name: "TimeoutError" });
      await waitFor(() => expect(native.aborted).toEqual(["/api/slow"]));
    },
    {
      slowPaths: ["/api/slow"],
      rpcMethods: {
        "sessions.archive": {
          permissions: ["session.write"],
          folder: "control",
          timeoutMs: 600_000,
        },
      },
    },
  );
});

const READY = "/api/plugin";
const LIMITS = "/api/experimental/usage/limits";
const COMMIT = "/api/rpc/opencode-improved/git.commit";
function activating() {
  return Response.json({ data: [] });
}
function activePlugins() {
  return Response.json({ data: [{ id: "opencode-improved" }] });
}
const paths = (native: ReturnType<typeof nativeService>) => native.seen.map((entry) => entry.path);

test("DELETE goes to native without a terminal-owner guard or plugin activation", async () => {
  await withBridge(
    async ({ native, bridge }) => {
      const reply = await bridge.call(
        OWNER,
        call({ method: "DELETE", path: "/api/session/ses_1" }),
      );
      expect(reply.payload.error).toBeNull();
      expect(paths(native)).toEqual(["/api/session/ses_1"]);
    },
    {
      activationWaitMs: 100,
      script: (path) => (path === READY ? activating() : undefined),
    },
  );
});

test("a stuck admitted DELETE times out its reply without aborting native work", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await withBridge(
    async ({ bridge }) => {
      const deadlines = new Map<number, AbortController>();
      const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        deadlines.set(ms, controller);
        return controller.signal;
      });
      const fetched = spyOn(OpenCodeConnection.prototype, "fetch");
      const pending = bridge.call(OWNER, call({ method: "DELETE", path: "/api/session/stuck" }));
      try {
        await entered.promise;
        expect(deadlines.has(180_000)).toBe(true);
        deadlines.get(180_000)!.abort();
        const reply = await pending;
        expect(reply.payload.error).toEqual({
          code: "timeout",
          message:
            "OpenCode is still deleting; the outcome is unknown until the session list refreshes.",
        });
        const native = fetched.mock.calls.find(([, path]) => path === "/api/session/stuck");
        expect(native![2].signal.aborted).toBe(false);
        let drained = false;
        const closed = bridge.close().then(() => {
          drained = true;
          return undefined;
        });
        await Promise.resolve();
        expect(drained).toBe(false);
        release.resolve();
        await closed;
        expect(drained).toBe(true);
      } finally {
        release.resolve();
        await pending;
        fetched.mockRestore();
        timeout.mockRestore();
      }
    },
    {
      script: (path) => {
        if (path !== "/api/session/stuck") return undefined;
        entered.resolve();
        return release.promise.then(() => new Response(null, { status: 204 }));
      },
    },
  );
});

test("close bounds its admitted-delete drain and reports unfinished session IDs", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { logger, problems } = captureLogger();
  await withBridge(
    async ({ bridge }) => {
      const deadlines = new Map<number, AbortController>();
      const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        deadlines.set(ms, controller);
        return controller.signal;
      });
      const fetched = spyOn(OpenCodeConnection.prototype, "fetch");
      const pending = bridge.call(OWNER, call({ method: "DELETE", path: "/api/session/stuck" }));
      let closed: Promise<void> | undefined;
      try {
        await entered.promise;
        closed = bridge.close();
        expect(deadlines.has(8_000)).toBe(true);
        deadlines.get(8_000)!.abort();
        await closed;
        expect(problems()).toContainEqual(
          expect.objectContaining({
            level: "warn",
            fields: { sessionIDs: ["stuck"], timeoutMs: 8_000 },
          }),
        );
        const native = fetched.mock.calls.find(([, path]) => path === "/api/session/stuck");
        expect(native![2].signal.aborted).toBe(false);
      } finally {
        release.resolve();
        await pending;
        await closed;
        fetched.mockRestore();
        timeout.mockRestore();
      }
    },
    {
      logger,
      script: (path) => {
        if (path !== "/api/session/stuck") return undefined;
        entered.resolve();
        return release.promise.then(() => new Response(null, { status: 204 }));
      },
    },
  );
});

test.each(["disconnect", "cancel", "deadline"] as const)(
  "an admitted native tree delete completes after client %s",
  async (ending) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const remaining = new Set(["parent", "child", "grandchild"]);
    let interrupted = false;
    await withBridge(
      async ({ bridge }) => {
        const fetched = spyOn(OpenCodeConnection.prototype, "fetch");
        const deadlines: AbortController[] = [];
        const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => {
          const controller = new AbortController();
          deadlines.push(controller);
          return controller.signal;
        });
        const messages: OpenCodeOutbound[] = [];
        const deleting = bridge.handle({
          connectionID: "deleting-client",
          permissions: OWNER,
          message: call({
            method: "DELETE",
            path: "/api/session/parent",
            requestId: "delete-tree",
          }),
          send: (message) => void messages.push(message),
        });
        try {
          await entered.promise;
          expect([...remaining]).toEqual(["child", "grandchild"]);
          if (ending === "disconnect") bridge.detach("deleting-client");
          else if (ending === "cancel")
            await bridge.handle({
              connectionID: "deleting-client",
              permissions: OWNER,
              message: {
                type: "opencode.call.cancel.request",
                requestId: "cancel-delete",
                target: "delete-tree",
              },
              send: (message) => void messages.push(message),
            });
          else deadlines.forEach((controller) => controller.abort());
          const deletion = fetched.mock.calls.find(([, path]) => path === "/api/session/parent");
          expect(deletion).toBeDefined();
          expect(deletion![2].signal.aborted).toBe(false);
          release.resolve();
          await deleting;
          await bridge.close();
          expect(interrupted).toBe(false);
          expect([...remaining]).toEqual([]);
          expect(
            messages.find((message) => message.type === "opencode.call.response"),
          ).toMatchObject({
            payload:
              ending === "deadline" ? { error: { code: "timeout" } } : { status: 204, error: null },
          });
        } finally {
          release.resolve();
          await deleting;
          fetched.mockRestore();
          timeout.mockRestore();
        }
      },
      {
        script: (path, _count, signal) => {
          if (path !== "/api/session/parent") return undefined;
          remaining.delete("parent");
          entered.resolve();
          const cancelled = new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => {
              interrupted = true;
              resolve();
            }),
          );
          return Promise.race([release.promise, cancelled]).then(() => {
            if (interrupted) return new Response(null, { status: 499 });
            remaining.clear();
            return new Response(null, { status: 204 });
          });
        },
      },
    );
  },
);

test("a read that needs the folder's plugins waits for their activation, then gets its whole deadline", async () => {
  const activation = Promise.withResolvers<void>();
  await withBridge(
    async ({ native, bridge, folder }) => {
      const pending = bridge.call(
        OWNER,
        call({ method: "GET", path: LIMITS, query: { "location[directory]": folder } }),
      );
      // Nothing is asked of the route while the folder activates.
      await waitFor(() => expect(paths(native)).toEqual([READY]));
      expect(native.seen[0].search.get("location[directory]")).toBe(folder);
      expect(await Promise.race([pending, Bun.sleep(100).then(() => "pending")])).toBe("pending");
      activation.resolve();
      const reply = await pending;
      expect(reply.payload).toMatchObject({ status: 200, error: null });
      expect(reply.payload.body).toEqual({ encoding: "json", data: { data: null } });
      expect(paths(native)).toEqual([READY, LIMITS]);
    },
    {
      script: (path) => {
        if (path === LIMITS) return Response.json({ data: null });
        if (path === READY) return activation.promise.then(activePlugins);
        return undefined;
      },
    },
  );
});

test("a plugin call waits for its own inventory row, then is sent once", async () => {
  let asks = 0;
  await withBridge(
    async ({ native, bridge, folder }) => {
      const reply = await bridge.call(
        OWNER,
        call({
          method: "POST",
          path: COMMIT,
          query: { "location[directory]": folder },
          body: { input: {} },
        }),
      );
      expect(reply.payload).toMatchObject({ status: 200, error: null });
      expect(paths(native)).toEqual([READY, READY, READY, COMMIT]);
      // Host-wide methods wait for the control folder they run in.
      native.seen.length = 0;
      await bridge.call(
        OWNER,
        call({ method: "POST", path: "/api/rpc/opencode-improved/info.get", body: { input: {} } }),
      );
      expect(paths(native)).toEqual([READY, "/api/rpc/opencode-improved/info.get"]);
      expect(native.seen[0].search.get("location[directory]")).toEndWith("/control");
    },
    {
      script: (path) => {
        if (path !== READY) return undefined;
        if (++asks === 1) return activating();
        if (asks === 2)
          return Response.json({ data: [{ id: "different-plugin", state: { status: "active" } }] });
        return undefined;
      },
    },
  );
});

test("a failed row for the requested plugin leaves the RPC response authoritative", async () => {
  await withBridge(
    async ({ native, bridge, folder }) => {
      const reply = await bridge.call(
        OWNER,
        call({
          method: "POST",
          path: COMMIT,
          query: { "location[directory]": folder },
          body: { input: {} },
        }),
      );
      expect(reply.payload).toMatchObject({ status: 200, error: null });
      expect(paths(native)).toEqual([READY, COMMIT]);
    },
    {
      script: (path) => {
        if (path === READY)
          return Response.json({
            data: [
              { id: "opencode-improved", state: { status: "failed", message: "Load failed" } },
            ],
          });
        return undefined;
      },
    },
  );
});

test("any other readiness answer ends the wait, and the call gives OpenCode's own answer", async () => {
  const other = [
    { status: 503, body: { _tag: "ServiceUnavailableError", service: "opencode" } },
    { status: 200, body: { data: null } },
    { status: 404, body: { _tag: "LocationNotFoundError" } },
  ];
  let answer = other[0];
  await withBridge(
    async ({ native, bridge, folder }) => {
      for (answer of other) {
        native.seen.length = 0;
        const reply = await bridge.call(
          OWNER,
          call({ method: "GET", path: LIMITS, query: { "location[directory]": folder } }),
        );
        expect(reply.payload).toMatchObject({ status: 200, error: null });
        expect(paths(native)).toEqual([READY, LIMITS]);
      }
    },
    {
      script: (path) => {
        if (path === READY) return Response.json(answer.body, { status: answer.status });
        if (path === LIMITS) return Response.json({ data: null });
        return undefined;
      },
    },
  );
});

test("routes that don't need plugins and host routes are sent without a wait", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await bridge.call(
      OWNER,
      call({ method: "POST", path: "/api/session", body: { location: { directory: folder } } }),
    );
    await bridge.call(OWNER, call({ method: "GET", path: "/api/session" }));
    await bridge.call(
      OWNER,
      call({ method: "GET", path: "/api/command", query: { "location[directory]": folder } }),
    );
    expect(paths(native)).toEqual(["/api/session", "/api/session", "/api/command"]);
  });
});

// Virtual time for the readiness pacing: a sleep advances it at once.
function controlledClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

/**
 * Sleepers park until the test advances time. Moving the clock only once every folder loop sleeps
 * keeps two loops' asks on the same instants, whatever order their native replies arrive in.
 */
function steppedClock() {
  let now = 0;
  const sleepers: { at: number; wake: () => void }[] = [];
  return {
    now: () => now,
    sleep: (ms: number) =>
      new Promise<void>((wake) => {
        sleepers.push({ at: now + ms, wake });
      }),
    sleeping: () => sleepers.length,
    advance() {
      now = Math.min(...sleepers.map((sleeper) => sleeper.at));
      for (const sleeper of sleepers.filter((entry) => entry.at <= now)) {
        sleepers.splice(sleepers.indexOf(sleeper), 1);
        sleeper.wake();
      }
    },
  };
}

test("readiness asks are paced and concurrent waiters share them per Location", async () => {
  const clock = steppedClock();
  const asked = new Map<string, number[]>();
  await using native = closing(
    nativeService({
      script: (path, _count, _signal, search) => {
        if (path !== READY) return undefined;
        const folder = search.get("location[directory]")!;
        const times = asked.get(folder) ?? [];
        times.push(clock.now());
        asked.set(folder, times);
        return times.length < 3 ? activating() : activePlugins();
      },
    }),
  );
  const connection = new OpenCodeConnection({ endpoint: native.endpoint });
  const wait = (folder: string) =>
    awaitLocationReady(connection, native.endpoint, folder, {
      pluginID: "opencode-improved",
      clock,
    });
  const waiting = Promise.all([
    ...Array.from({ length: 8 }, () => wait("/project")),
    wait("/other"),
  ]);
  // Two empty inventories per folder: advance once both folder loops are asleep.
  for (let step = 0; step < 2; step++) {
    await waitFor(() => expect(clock.sleeping()).toBe(2), { timeout: 5_000, interval: 1 });
    clock.advance();
  }
  const ready = await waiting;
  expect(ready).toHaveLength(9);
  // Eight waiters for one folder share its asks; another folder paces its own.
  expect(asked.get("/project")).toEqual([0, 50, 100]);
  expect(asked.get("/other")).toEqual([0, 50, 100]);
  expect(paths(native)).toHaveLength(6);
});

test("a socket opening starts the control folder's activation before any call or hello, once for sockets close together", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "warm-control-")));
  const native = nativeService();
  const daemon = await createTestHoorseDaemon({
    opencodeBridge: { endpoint: native.endpoint, controlFolder: join(root, "control") },
  });
  const sockets: WebSocket[] = [];
  try {
    for (let index = 0; index < 3; index++) {
      const socket = new WebSocket(`ws://127.0.0.1:${daemon.port}/ws`);
      sockets.push(socket);
      await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    }
    // No hello and no call: the inventory read of the control Location is the daemon's own. (The
    // daemon's own event stream lists sessions too; only the readiness reads count here.)
    const reads = () => native.seen.filter((entry) => entry.path === READY);
    await waitFor(() => expect(reads()).toHaveLength(1));
    expect(reads()[0].search.get("location[directory]")).toBe(join(root, "control"));
    await Bun.sleep(100);
    expect(reads()).toHaveLength(1);
  } finally {
    for (const socket of sockets) socket.close();
    await daemon.close();
    await native.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a control-folder call that follows the warm-up joins its wait instead of polling again", async () => {
  await withBridge(
    async ({ native, bridge }) => {
      bridge.warmControlFolder();
      await waitFor(() => expect(paths(native)).toEqual([READY]));
      const reply = await bridge.call(
        OWNER,
        call({
          method: "POST",
          path: "/api/rpc/opencode-improved/info.get",
          body: { input: null },
        }),
      );
      expect(reply.payload.error).toBeNull();
      // Three inventory reads in all, the warm-up's; the call asked for none of its own.
      expect(paths(native)).toEqual([READY, READY, READY, "/api/rpc/opencode-improved/info.get"]);
    },
    {
      script: (path, count) => (path === READY && count < 3 ? activating() : undefined),
    },
  );
}, 10_000);

test("a bound with no room for another poll ends with a named error", async () => {
  const clock = controlledClock();
  const asked: number[] = [];
  await using native = closing(
    nativeService({
      script: (path) => {
        if (path !== READY) return undefined;
        asked.push(clock.now());
        return activating();
      },
    }),
  );
  const connection = new OpenCodeConnection({ endpoint: native.endpoint });
  await expect(
    awaitLocationReady(connection, native.endpoint, "/project", { waitMs: 500, clock }),
  ).rejects.toMatchObject({
    code: "location_not_ready",
    message: "OpenCode is still activating this folder's plugins. Try again in a moment.",
  });
  // Fifty milliseconds apart through the bound; the poll at 500 would leave no room.
  expect(asked).toEqual(Array.from({ length: 10 }, (_, index) => index * 50));
});

test("readiness is read every 50 ms for two seconds, then every 250 ms", async () => {
  const clock = controlledClock();
  const asked: number[] = [];
  await using native = closing(
    nativeService({
      script: (path) => {
        if (path !== READY) return undefined;
        asked.push(clock.now());
        return activating();
      },
    }),
  );
  const connection = new OpenCodeConnection({ endpoint: native.endpoint });
  await expect(
    awaitLocationReady(connection, native.endpoint, "/project", { waitMs: 3_000, clock }),
  ).rejects.toMatchObject({ code: "location_not_ready" });
  expect(asked.filter((at) => at < 2_000)).toEqual(
    Array.from({ length: 40 }, (_, index) => index * 50),
  );
  expect(asked.filter((at) => at >= 2_000)).toEqual([2_000, 2_250, 2_500, 2_750]);
});

test("a readiness response whose body stalls past the bound ends with a named error, and the call is not sent", async () => {
  await withBridge(
    async ({ native, bridge, folder }) => {
      const reply = await bridge.call(
        OWNER,
        call({ method: "GET", path: LIMITS, query: { "location[directory]": folder } }),
      );
      expect(reply.payload).toMatchObject({
        status: 0,
        error: {
          code: "location_not_ready",
          message: "OpenCode is still activating this folder's plugins. Try again in a moment.",
        },
      });
      expect(paths(native)).toEqual([READY]);
    },
    {
      activationWaitMs: 200,
      script: (path) => {
        if (path !== READY) return undefined;
        // The headers arrive; the body never finishes.
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"data":['));
          },
        });
        return new Response(body, { headers: { "content-type": "application/json" } });
      },
    },
  );
});

test("an activation that outlasts the bounded wait ends with a named error and stops waiting", async () => {
  const heldAbort = mock(() => {});
  await withBridge(
    async ({ native, bridge, folder }) => {
      const reply = await bridge.call(
        OWNER,
        call({ method: "GET", path: LIMITS, query: { "location[directory]": folder } }),
      );
      expect(reply.payload).toMatchObject({
        status: 0,
        error: {
          code: "location_not_ready",
          message: "OpenCode is still activating this folder's plugins. Try again in a moment.",
        },
      });
      expect(paths(native)).toEqual([READY]);
      // The parked readiness read is dropped with the wait.
      await waitFor(() => expect(heldAbort).toHaveBeenCalledTimes(1));
    },
    {
      activationWaitMs: 100,
      script: (path, _count, signal) => {
        if (path === READY)
          return new Promise<Response>((_resolve, reject) =>
            signal.addEventListener("abort", () => {
              heldAbort();
              reject(signal.reason);
            }),
          );
        return undefined;
      },
    },
  );
});

test("cancelling a call that is waiting for activation answers cancelled", async () => {
  await withBridge(
    async ({ native, bridge, folder }) => {
      const cancel = new AbortController();
      const pending = bridge.call(
        OWNER,
        call({ method: "GET", path: LIMITS, query: { "location[directory]": folder } }),
        cancel.signal,
      );
      await waitFor(() => expect(paths(native)).toEqual([READY]));
      cancel.abort();
      expect((await pending).payload).toMatchObject({
        status: 0,
        error: { code: "cancelled" },
      });
    },
    {
      script: (path, _count, signal) => {
        if (path === READY)
          return new Promise<Response>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          );
        return undefined;
      },
    },
  );
});

test("cancel aborts the upstream request and the call answers cancelled", async () => {
  await withBridge(
    async ({ native, bridge }) => {
      const messages: OpenCodeOutbound[] = [];
      const send = (message: OpenCodeOutbound) => {
        messages.push(message);
      };
      const pending = bridge.handle({
        connectionID: "phone",
        permissions: OWNER,
        message: call({
          requestId: "slow",
          method: "POST",
          path: "/api/session/ses_1/generate",
          body: { prompt: "btw" },
        }),
        send,
      });
      await waitFor(() => expect(native.seen.length).toBe(1));
      await bridge.handle({
        connectionID: "other-phone",
        permissions: OWNER,
        message: { type: "opencode.call.cancel.request", requestId: "c0", target: "slow" },
        send,
      });
      await bridge.handle({
        connectionID: "phone",
        permissions: OWNER,
        message: { type: "opencode.call.cancel.request", requestId: "c1", target: "slow" },
        send,
      });
      await pending;
      await waitFor(() => expect(native.aborted).toEqual(["/api/session/ses_1/generate"]));
      expect(messages).toEqual([
        {
          type: "opencode.call.cancel.response",
          payload: { requestId: "c0", target: "slow", cancelled: false },
        },
        {
          type: "opencode.call.cancel.response",
          payload: { requestId: "c1", target: "slow", cancelled: true },
        },
        {
          type: "opencode.call.response",
          payload: {
            requestId: "slow",
            status: 0,
            headers: {},
            body: { encoding: "empty" },
            error: { code: "cancelled", message: expect.any(String) },
          },
        },
      ]);
    },
    { slowPaths: ["/api/session/ses_1/generate"] },
  );
});

type Message = OpenCodeOutbound;
function eventsOf(messages: Message[]) {
  return messages.flatMap((message) =>
    message.type === "opencode.event" ? message.payload.events : [],
  );
}
function gapsOf(messages: Message[]) {
  return messages.flatMap((message) =>
    message.type === "opencode.events.gap" ? [message.payload] : [],
  );
}
function folderOf(event: OpenCodeNativeEvent) {
  const { location } = event;
  return isRecord(location) && typeof location.directory === "string"
    ? location.directory
    : undefined;
}
function reasonsOf(messages: Message[]) {
  return gapsOf(messages).map((gap) => gap.reason);
}
function summary(message: Message): unknown[] {
  if (message.type === "opencode.event")
    return [message.payload.epoch, ...message.payload.events.map(titleOf)];
  if (message.type === "opencode.events.gap")
    return [message.payload.epoch, message.payload.reason];
  return [message.type];
}
function titleOf(event: OpenCodeNativeEvent | undefined) {
  const data = event?.data;
  return isRecord(data) && typeof data.title === "string" ? data.title : undefined;
}
function subscribe(
  bridge: OpenCodeBridge,
  connectionID: string,
  demand: {
    discovery?: boolean;
    folders?: string[];
    sessions?: string[];
    resume?: OpenCodeReplayCursor;
    replayDemand?: { discovery: boolean; folders: string[]; sessions: string[] };
  },
  messages: Message[],
  options: {
    permissions?: readonly OpenCodePermission[];
    send?: (message: Message) => Promise<void> | undefined;
  } = {},
) {
  return bridge.handle({
    connectionID,
    permissions: options.permissions ?? OWNER,
    message: {
      type: "opencode.events.subscribe.request",
      requestId: `${connectionID}-${messages.length}`,
      discovery: demand.discovery ?? false,
      folders: demand.folders ?? [],
      sessions: demand.sessions ?? [],
      ...(demand.resume ? { resume: demand.resume } : {}),
      ...(demand.replayDemand ? { replayDemand: demand.replayDemand } : {}),
    },
    send: async (message) => {
      messages.push(message);
      await options.send?.(message);
    },
  });
}
function responseOf(messages: Message[]) {
  const response = messages.find(
    (message) => message.type === "opencode.events.subscribe.response",
  );
  if (response?.type !== "opencode.events.subscribe.response") throw new Error("no response");
  return response.payload;
}
// The cursor of the last event message: where a reconnecting app resumes.
function cursorOf(messages: Message[]) {
  const last = messages.findLast((message) => message.type === "opencode.event");
  if (last?.type !== "opencode.event" || !last.payload.cursor) throw new Error("no cursor");
  return last.payload.cursor;
}
// Resolves once the bridge's upstream stream is delivering events.
async function connected(native: ReturnType<typeof nativeService>, bridge: OpenCodeBridge) {
  const seen: OpenCodeNativeEvent[] = [];
  const stop = bridge.observeEvents((event) => {
    seen.push(event);
  });
  await waitFor(() => expect(native.connections).toBeGreaterThan(0));
  // No tier forwards pty events, so stray probes never reach a subscription.
  await waitFor(() => {
    native.emit({ type: "pty.exited", data: { id: "pty_probe" } });
    expect(seen.length).toBeGreaterThan(0);
  });
  stop();
}

test("events fan out by tier: discovery, selected folders, viewed sessions", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const other = join(folder, "..");
    const discovery: Message[] = [];
    const folders: Message[] = [];
    const sessions: Message[] = [];
    await subscribe(bridge, "d", { discovery: true }, discovery);
    await subscribe(bridge, "f", { folders: [folder] }, folders);
    await subscribe(bridge, "s", { sessions: ["ses_a"] }, sessions);
    const at = { directory: folder };
    native.emit(
      { type: "session.created", data: { sessionID: "ses_a", location: at }, location: at },
      { type: "session.text.delta", data: { sessionID: "ses_a", delta: "hi" }, location: at },
      { type: "session.text.delta", data: { sessionID: "ses_b", delta: "no" }, location: at },
      { type: "session.execution.started", data: { sessionID: "ses_b" } },
      { type: "vcs.branch.updated", data: {}, location: at },
      { type: "vcs.branch.updated", data: {}, location: { directory: other } },
      { type: "config.updated", data: {} },
      { type: "credential.updated", data: {} },
      { type: "credential.switched", data: { integrationID: "openai", credentialID: "public-id" } },
      {
        type: "rpc.opencode-improved.ccproxy.event",
        data: {},
        location: { directory: other },
      },
      { type: "form.created", data: { form: { id: "frm_g", sessionID: "global" } }, location: at },
      { type: "form.created", data: { form: { id: "frm_a", sessionID: "ses_a" } }, location: at },
      { type: "permission.asked", data: { id: "per_1", sessionID: "ses_a" }, location: at },
      { type: "pty.created", data: { info: {} }, location: at },
      { type: "filesystem.changed", data: { path: "x" }, location: at },
      { type: "rpc.other-plugin.changed", data: { sessionID: "ses_a" }, location: at },
      { type: "rpc.opencode-improved.edges.changed", data: {}, location: { directory: other } },
      { type: "rpc.opencode-improved.config.changed", data: {}, location: { directory: other } },
      { type: "rpc.opencode-improved.mcp.changed", data: {}, location: at },
      { type: "rpc.opencode.goal.changed", data: { sessionID: "ses_a", goal: "g" }, location: at },
    );
    native.emit(
      { type: "session.deleted", data: { sessionID: "barrier" } },
      { type: "location.shutdown", data: {}, location: at },
      { type: "session.inbox.enqueued", data: { sessionID: "ses_a" } },
    );
    const types = (messages: Message[]) => eventsOf(messages).map((event) => event.type);
    await waitFor(() => expect(types(discovery)).toContain("session.deleted"));
    await waitFor(() => expect(types(folders)).toContain("location.shutdown"));
    await waitFor(() => expect(types(sessions)).toContain("session.inbox.enqueued"));
    expect(types(discovery)).toEqual([
      "session.created",
      "session.execution.started",
      "hoorse.background-shells.changed",
      "credential.updated",
      "credential.switched",
      "rpc.opencode-improved.ccproxy.event",
      "form.created",
      "form.created",
      "permission.asked",
      "rpc.opencode-improved.config.changed",
      "session.deleted",
      "rpc.hoorse.notifications.activity",
    ]);
    expect(eventsOf(folders).map((event) => [event.type, folderOf(event)])).toEqual([
      ["vcs.branch.updated", folder],
      ["config.updated", undefined],
      ["credential.updated", undefined],
      ["credential.switched", undefined],
      ["form.created", folder],
      ["rpc.opencode-improved.mcp.changed", folder],
      ["location.shutdown", folder],
    ]);
    expect(types(sessions)).toEqual([
      "session.created",
      "session.text.delta",
      "form.created",
      "permission.asked",
      "rpc.opencode.goal.changed",
      "session.inbox.enqueued",
    ]);
    // Native envelopes arrive unchanged.
    expect(eventsOf(sessions)[1]).toEqual({
      type: "session.text.delta",
      data: { sessionID: "ses_a", delta: "hi" },
      location: at,
    });
  });
});

test("events no client reads are not forwarded, and a chat a client holds keeps its retries", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const app: Message[] = [];
    await subscribe(
      bridge,
      "a",
      { discovery: true, folders: [folder], sessions: ["ses_held"] },
      app,
    );
    const location = { directory: folder };
    native.emit(
      { type: "rpc.opencode-improved.edges.changed", data: {}, location },
      { type: "installation.updated", data: { version: "9.9.9" } },
      { type: "session.retry.scheduled", data: { sessionID: "ses_other", attempt: 1 }, location },
      { type: "session.retry.scheduled", data: { sessionID: "ses_held", attempt: 2 }, location },
      { type: "session.deleted", data: { sessionID: "barrier" } },
    );
    const received = () => eventsOf(app).map(({ type, data }) => [type, field(data, "attempt")]);
    await waitFor(() => expect(received()).toHaveLength(2));
    expect(received()).toEqual([
      ["session.retry.scheduled", 2],
      ["session.deleted", undefined],
    ]);
  });
});

test("removed plugin events stay out of discovery and reach only their folder", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const discovery: Message[] = [];
    const folders: Message[] = [];
    await subscribe(bridge, "d", { discovery: true }, discovery);
    await subscribe(bridge, "f", { folders: [folder] }, folders);
    const at = { directory: folder };
    native.emit(
      { type: "rpc.opencode-improved.usage.codex.changed", data: {}, location: at },
      { type: "rpc.opencode-improved.accounts.changed", data: {}, location: at },
    );
    native.emit(
      { type: "rpc.opencode-improved.sign_in.changed", data: {}, location: at },
      { type: "session.created", data: { sessionID: "barrier", location: at }, location: at },
    );
    const types = (messages: Message[]) => eventsOf(messages).map((event) => event.type);
    await waitFor(() => expect(types(discovery)).toContain("session.created"));
    expect(types(discovery)).not.toContain("rpc.opencode-improved.usage.codex.changed");
    expect(types(discovery)).not.toContain("rpc.opencode-improved.accounts.changed");
    expect(types(discovery)).not.toContain("rpc.opencode-improved.sign_in.changed");
    // A folder's own subscription still gets any plugin event emitted at that folder.
    await waitFor(() => expect(types(folders)).toHaveLength(3));
    expect(types(folders)).toEqual([
      "rpc.opencode-improved.usage.codex.changed",
      "rpc.opencode-improved.accounts.changed",
      "rpc.opencode-improved.sign_in.changed",
    ]);
  });
});

const delta = (sessionID: string, text: string) => ({
  type: "session.text.delta",
  data: { sessionID, delta: text },
});

test("native job updates reach the owning session, not discovery or the folder, during live delivery and replay", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const discovery: Message[] = [];
    const viewer: Message[] = [];
    const other: Message[] = [];
    const location = { directory: folder };
    const demand = { sessions: ["ses_job"] };
    await subscribe(bridge, "job-discovery", { discovery: true }, discovery);
    await subscribe(bridge, "job-viewer", demand, viewer);
    await subscribe(bridge, "job-other", { sessions: ["ses_other"], folders: [folder] }, other);
    native.emit(delta("ses_job", "start"));
    await waitFor(() => expect(eventsOf(viewer)).toHaveLength(1));
    const cursor = cursorOf(viewer);
    const job = {
      type: "experimental.job.updated",
      id: "evt_job",
      created: 1,
      location,
      data: {
        info: {
          id: "shell_job",
          kind: "shell",
          sessionID: "ses_job",
          status: "running",
          time: { started: 1 },
          shellID: "shell_1",
          command: "private-command",
        },
      },
    };
    // Waiting counts every running job kind, so a Code Mode job invalidates the inventory too.
    const codemode = {
      type: "experimental.job.updated",
      id: "evt_codemode",
      created: 2,
      location,
      data: {
        info: {
          id: "codemode_job",
          kind: "codemode",
          sessionID: "ses_job",
          status: "running",
          time: { started: 2 },
        },
      },
    };
    const last = delta("ses_job", "end");
    const discoveryBarrier = { type: "session.created", data: { sessionID: "barrier" } };
    const folderBarrier = { type: "location.shutdown", data: {}, location };
    native.emit(job, codemode, last, discoveryBarrier, folderBarrier);
    await waitFor(() => expect(eventsOf(viewer).at(-1)).toEqual(last));
    await waitFor(() => expect(eventsOf(discovery).at(-1)).toEqual(discoveryBarrier));
    await waitFor(() => expect(eventsOf(other).at(-1)).toEqual(folderBarrier));
    expect(eventsOf(viewer)).toEqual([delta("ses_job", "start"), job, codemode, last]);
    expect(eventsOf(discovery)).toEqual([
      { type: "hoorse.background-shells.changed", data: {} },
      { type: "hoorse.background-shells.changed", data: {} },
      discoveryBarrier,
    ]);
    expect(eventsOf(other)).toEqual([folderBarrier]);

    const replay: Message[] = [];
    await subscribe(bridge, "job-replay", { ...demand, resume: cursor }, replay);
    expect(responseOf(replay).replayed).toBe(true);
    await waitFor(() => expect(eventsOf(replay).at(-1)).toEqual(last));
    expect(eventsOf(replay)).toEqual([job, codemode, last]);
  });
});

// OpenCode publishes a job's update when it starts in the background and when any job ends; with full
// Code Mode that is every Code Mode call and shell command, foreground ones included. Apps re-read
// the running job list on each invalidation, and that list holds background jobs only.
test("job updates invalidate host discovery only when the running job list changes", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const discovery: Message[] = [];
    await subscribe(bridge, "jobs-discovery", { discovery: true }, discovery);
    const job = (id: string, status: string, started: number) => ({
      type: "experimental.job.updated",
      location: { directory: folder },
      data: { info: { id, kind: "codemode", sessionID: "ses_job", status, time: { started } } },
    });
    const now = Date.now();
    // Past the clock allowance, a start is after this stream began.
    const later = now + 2 * 60_000;
    const barrier = { type: "session.created", data: { sessionID: "barrier" } };
    native.emit(
      job("background", "running", now),
      job("background", "running", now),
      job("foreground", "completed", later),
      job("background", "completed", now),
      // Listed before this stream began, so its end can change what an app read.
      job("earlier", "completed", 1),
      barrier,
    );
    await waitFor(() => expect(eventsOf(discovery).at(-1)).toEqual(barrier));
    const invalidation = { type: "hoorse.background-shells.changed", data: {} };
    expect(eventsOf(discovery)).toEqual([invalidation, invalidation, invalidation, barrier]);
  });
});

test("native job cancellation requires session.write and passes the native 204 through", async () => {
  const path = "/api/experimental/job/job_1/cancel";
  await withBridge(
    async ({ native, bridge }) => {
      const request = call({ method: "POST", path });
      expect((await bridge.call(VIEWER, request)).payload.error?.code).toBe("permission_denied");
      expect(native.seen).toEqual([]);
      expect((await bridge.call(OWNER, request)).payload).toMatchObject({
        status: 204,
        error: null,
        body: { encoding: "empty" },
      });
      expect(native.seen).toEqual([expect.objectContaining({ method: "POST", path, body: "" })]);
    },
    { script: (seen) => (seen === path ? new Response(null, { status: 204 }) : undefined) },
  );
});

test("shell lifecycle traffic does not invalidate the host job list, including replay", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const discovery: Message[] = [];
    const viewer: Message[] = [];
    const folderOnly: Message[] = [];
    await subscribe(bridge, "shell-discovery", { discovery: true }, discovery);
    await subscribe(bridge, "shell-viewer", { sessions: ["ses_shell"] }, viewer);
    await subscribe(bridge, "shell-folder", { folders: [folder] }, folderOnly);
    native.emit({ type: "session.created", data: { sessionID: "barrier" } });
    await waitFor(() => expect(eventsOf(discovery)).toHaveLength(1));
    const cursor = cursorOf(discovery);
    const success = {
      type: "session.tool.success",
      location: { directory: folder },
      data: {
        sessionID: "ses_shell",
        metadata: { shellID: "shell_1" },
        content: [{ type: "text", text: "private-output" }],
      },
    };
    const barrier = { type: "session.created", data: { sessionID: "barrier-end" } };
    native.emit(
      { type: "shell.created", data: { id: "shell_1", command: "private-command" } },
      success,
      { type: "shell.exited", data: { id: "shell_1", output: "private-output" } },
      { type: "shell.deleted", data: { id: "shell_1" } },
      { type: "session.tool.success", data: { sessionID: "ses_shell", metadata: {} } },
      { type: "shell.output", data: { id: "shell_1", output: "private-output" } },
      {
        type: "session.inbox.enqueued",
        data: {
          sessionID: "ses_shell",
          item: {
            type: "synthetic",
            payload: { text: "private-output", metadata: { source: "shell" } },
          },
        },
      },
      {
        type: "session.inbox.enqueued",
        data: {
          sessionID: "ses_shell",
          item: { type: "user", payload: { text: "private-output" } },
        },
      },
      {
        type: "hoorse.background-shells.changed",
        data: { command: "private-command" },
        location: { directory: folder },
      },
      ...["started", "succeeded", "failed", "interrupted"].map((state) => ({
        type: `session.execution.${state}`,
        data: { sessionID: "ses_other" },
      })),
      barrier,
    );
    const invalidations = () =>
      eventsOf(discovery).filter((event) => event.type === "hoorse.background-shells.changed");
    await waitFor(() => expect(eventsOf(discovery).at(-1)).toEqual(barrier));
    expect(invalidations()).toEqual(
      Array.from({ length: 6 }, () => ({
        type: "hoorse.background-shells.changed",
        data: {},
      })),
    );
    expect(JSON.stringify(discovery)).not.toContain("private-");
    expect(JSON.stringify(discovery)).not.toContain("shell_1");
    expect(
      eventsOf(discovery).filter((event) => event.type === "rpc.hoorse.notifications.activity"),
    ).toEqual([
      { type: "rpc.hoorse.notifications.activity", data: { sessionID: "ses_shell" } },
      { type: "rpc.hoorse.notifications.activity", data: { sessionID: "ses_shell" } },
    ]);
    expect(eventsOf(viewer)[0]).toEqual(success);
    expect(eventsOf(folderOnly)).toEqual([]);
    const replay: Message[] = [];
    await subscribe(bridge, "shell-replay", { discovery: true, resume: cursor }, replay);
    expect(responseOf(replay).replayed).toBe(true);
    await waitFor(() => expect(eventsOf(replay).at(-1)).toEqual(barrier));
    expect(eventsOf(replay)).toEqual(eventsOf(discovery).slice(1));
  });
});

test("a short drop replays exactly the missed events through the resumed demand, then goes live", async () => {
  await withBridge(async ({ native, bridge }) => {
    await connected(native, bridge);
    const steady: Message[] = [];
    const dropped: Message[] = [];
    const viewer = { sessions: ["ses_a"] };
    await subscribe(bridge, "steady", { ...viewer, discovery: true }, steady);
    await subscribe(bridge, "app", viewer, dropped);
    expect(responseOf(dropped)).toMatchObject({
      stream: { cursor: { epoch: expect.any(String) }, startedAt: expect.any(Number) },
    });
    native.emit(delta("ses_a", "1"), delta("ses_b", "x"), delta("ses_a", "2"));
    await waitFor(() => expect(eventsOf(dropped)).toHaveLength(2));
    const cursor = cursorOf(dropped);
    // The socket closes; the shared stream keeps going.
    bridge.detach("app");
    const answer = { type: "form.replied", data: { sessionID: "ses_a", answer: "token" } };
    native.emit(delta("ses_a", "3"), delta("ses_b", "y"), answer, delta("ses_a", "4"));
    await waitFor(() => expect(eventsOf(steady).at(-1)).toEqual(delta("ses_a", "4")));

    const resumed: Message[] = [];
    await subscribe(bridge, "app", { ...viewer, resume: cursor }, resumed);
    expect(responseOf(resumed)).toMatchObject({ replayed: true, error: null });
    await waitFor(() => expect(eventsOf(resumed)).toHaveLength(3));
    expect(eventsOf(resumed)).toEqual([delta("ses_a", "3"), answer, delta("ses_a", "4")]);
    // A discovery-only app gets the same suffix with discovery's filter: no deltas, no answer.
    const discovery: Message[] = [];
    await subscribe(bridge, "discovery", { discovery: true, resume: cursor }, discovery);
    expect(responseOf(discovery).replayed).toBe(true);
    await waitFor(() => expect(eventsOf(discovery)).toHaveLength(1));
    expect(eventsOf(discovery)).toEqual([{ type: "form.replied", data: { sessionID: "ses_a" } }]);

    // Live events follow the replay once, in order.
    native.emit(delta("ses_a", "5"));
    await waitFor(() => expect(eventsOf(resumed)).toHaveLength(4));
    expect(eventsOf(resumed).at(-1)).toEqual(delta("ses_a", "5"));
    expect(cursorOf(resumed)).toEqual(cursorOf(steady));
    expect(cursorOf(resumed).lastEventId).toBe(cursor.lastEventId + 5);
  });
});

test("a widened demand replays only the demand the cursor was earned under, then the added session goes live", async () => {
  await withBridge(async ({ native, bridge }) => {
    await connected(native, bridge);
    const first: Message[] = [];
    await subscribe(bridge, "app", { sessions: ["ses_a"] }, first);
    native.emit(delta("ses_a", "1"), delta("ses_b", "x"));
    await waitFor(() => expect(eventsOf(first)).toHaveLength(1));
    const cursor = cursorOf(first);
    // The demand is about to widen to ses_b; events happen while the request is on its way.
    native.emit(delta("ses_a", "2"), delta("ses_b", "y"), delta("ses_a", "3"));
    await waitFor(() => expect(eventsOf(first)).toHaveLength(3));

    const widened: Message[] = [];
    await subscribe(
      bridge,
      "app",
      {
        sessions: ["ses_a", "ses_b"],
        resume: cursor,
        replayDemand: { discovery: false, folders: [], sessions: ["ses_a"] },
      },
      widened,
    );
    expect(responseOf(widened)).toMatchObject({
      replayed: true,
      replayedEvents: 2,
      error: null,
    });
    await waitFor(() => expect(eventsOf(widened)).toHaveLength(2));
    // ses_a's missed events, and none of ses_b's: its read starts after this response.
    expect(eventsOf(widened)).toEqual([delta("ses_a", "2"), delta("ses_a", "3")]);

    // Both sessions are live from here, in order, once.
    native.emit(delta("ses_b", "z"), delta("ses_a", "4"));
    await waitFor(() => expect(eventsOf(widened)).toHaveLength(4));
    expect(eventsOf(widened).slice(2)).toEqual([delta("ses_b", "z"), delta("ses_a", "4")]);

    // Nothing missed under the replay demand: the response says so, and the app can hold the
    // widened demand at its position without waiting for an event.
    const quiet: Message[] = [];
    await subscribe(
      bridge,
      "quiet",
      {
        sessions: ["ses_a", "ses_b"],
        resume: cursorOf(widened),
        replayDemand: { discovery: false, folders: [], sessions: ["ses_a"] },
      },
      quiet,
    );
    expect(responseOf(quiet)).toMatchObject({ replayed: true, replayedEvents: 0 });

    // Without the field the replay takes the widened demand, as it always did.
    const plain: Message[] = [];
    await subscribe(bridge, "plain", { sessions: ["ses_a", "ses_b"], resume: cursor }, plain);
    expect(responseOf(plain)).toMatchObject({ replayed: true });
    await waitFor(() => expect(eventsOf(plain)).toHaveLength(5));
    expect(eventsOf(plain)).toEqual([
      delta("ses_a", "2"),
      delta("ses_b", "y"),
      delta("ses_a", "3"),
      delta("ses_b", "z"),
      delta("ses_a", "4"),
    ]);
  });
});

test("a replay demand outside the request's demand is refused", async () => {
  await withBridge(async ({ native, bridge }) => {
    await connected(native, bridge);
    const first: Message[] = [];
    await subscribe(bridge, "app", { sessions: ["ses_a"] }, first);
    native.emit(delta("ses_a", "1"));
    await waitFor(() => expect(eventsOf(first)).toHaveLength(1));
    const refused: Message[] = [];
    await subscribe(
      bridge,
      "app",
      {
        sessions: ["ses_a"],
        resume: cursorOf(first),
        replayDemand: { discovery: true, folders: [], sessions: ["ses_a", "ses_b"] },
      },
      refused,
    );
    expect(responseOf(refused)).toMatchObject({
      subscriptionId: null,
      error: { code: "bad_request" },
    });
  });
});

test("a cursor the suffix no longer covers gets an explicit reset with the current position", async () => {
  await withBridge(
    async ({ native, bridge }) => {
      await connected(native, bridge);
      const first: Message[] = [];
      await subscribe(bridge, "app", { sessions: ["ses_a"] }, first);
      native.emit(delta("ses_a", "1"));
      await waitFor(() => expect(eventsOf(first)).toHaveLength(1));
      const cursor = cursorOf(first);
      bridge.detach("app");
      const watch: Message[] = [];
      await subscribe(bridge, "watch", { sessions: ["ses_a"] }, watch);
      // A long drop: more events than the suffix keeps.
      native.emit(...["2", "3", "4", "5", "6"].map((text) => delta("ses_a", text)));
      await waitFor(() => expect(eventsOf(watch)).toHaveLength(5));
      const latest = cursorOf(watch);

      for (const resume of [
        cursor,
        { epoch: "an-earlier-daemon-run", lastEventId: latest.lastEventId },
        { epoch: latest.epoch, lastEventId: latest.lastEventId + 1 },
      ]) {
        const reset: Message[] = [];
        const before = Date.now();
        await subscribe(bridge, `reset-${reset.length}`, { sessions: ["ses_a"], resume }, reset);
        const response = responseOf(reset);
        expect({ resume, replayed: response.replayed }).toEqual({ resume, replayed: false });
        expect(response.stream).toEqual({
          cursor: latest,
          startedAt: expect.any(Number),
          serverTime: expect.any(Number),
        });
        expect(response.stream!.startedAt!).toBeLessThanOrEqual(before);
        expect(response.stream!.serverTime).toBeGreaterThanOrEqual(before);
        bridge.detach(`reset-${reset.length}`);
      }
      // Nothing from before the reset is sent; live events continue.
      const reset: Message[] = [];
      await subscribe(bridge, "fresh", { sessions: ["ses_a"], resume: cursor }, reset);
      expect(responseOf(reset).replayed).toBe(false);
      native.emit(delta("ses_a", "7"));
      await waitFor(() => expect(eventsOf(reset)).toEqual([delta("ses_a", "7")]));
    },
    { replayEvents: 3 },
  );
});

test("an oversized event reaches live apps but ends replay coverage before it", async () => {
  await withBridge(
    async ({ native, bridge }) => {
      await connected(native, bridge);
      const before: Message[] = [];
      const steady: Message[] = [];
      await subscribe(bridge, "app", { sessions: ["ses_a"] }, before);
      await subscribe(bridge, "steady", { sessions: ["ses_a"] }, steady);
      native.emit(delta("ses_a", "1"));
      await waitFor(() => expect(eventsOf(before)).toHaveLength(1));
      const cursor = cursorOf(before);
      bridge.detach("app");
      const large = delta("ses_a", "L".repeat(4096));
      native.emit(large);
      await waitFor(() => expect(eventsOf(steady).at(-1)).toEqual(large));
      const atLarge = cursorOf(steady);
      native.emit(delta("ses_a", "2"));
      await waitFor(() => expect(eventsOf(steady)).toHaveLength(3));

      const reset: Message[] = [];
      await subscribe(bridge, "app", { sessions: ["ses_a"], resume: cursor }, reset);
      expect(responseOf(reset).replayed).toBe(false);
      // An app that received the large event live resumes after it.
      const after: Message[] = [];
      await subscribe(bridge, "late", { sessions: ["ses_a"], resume: atLarge }, after);
      expect(responseOf(after).replayed).toBe(true);
      await waitFor(() => expect(eventsOf(after)).toEqual([delta("ses_a", "2")]));
    },
    { replayBytes: 1024 },
  );
});

test("a resume replays retained events without parsing them again", async () => {
  await withBridge(async ({ native, bridge }) => {
    await connected(native, bridge);
    const live: Message[] = [];
    await subscribe(bridge, "app", { sessions: ["ses_a"] }, live);
    native.emit(delta("ses_a", "live"));
    await waitFor(() => expect(eventsOf(live)).toHaveLength(1));
    const cursor = cursorOf(live);
    bridge.detach("app");
    const watch: Message[] = [];
    await subscribe(bridge, "watch", { sessions: ["ses_a"] }, watch);
    const missed = Array.from({ length: 5 }, (_, n) => delta("ses_a", "missed-" + n));
    native.emit(...missed);
    await waitFor(() => expect(eventsOf(watch)).toEqual(missed));

    const resumed: Message[] = [];
    const parse = spyOn(JSON, "parse");
    let parsedReplay = 0;
    try {
      await subscribe(bridge, "resumed", { sessions: ["ses_a"], resume: cursor }, resumed);
      parsedReplay = parse.mock.calls.filter(
        ([text]) => typeof text === "string" && text.includes("ses_a") && text.includes("missed-"),
      ).length;
    } finally {
      parse.mockRestore();
    }
    expect(parsedReplay).toBe(0);
    expect(responseOf(resumed)).toMatchObject({ replayed: true, replayedEvents: 5 });
    expect(eventsOf(resumed)).toEqual(missed);
  });
});

test("a cursor at the oldest retained event replays the wrapped suffix", async () => {
  await withBridge(
    async ({ native, bridge }) => {
      await connected(native, bridge);
      const app: Message[] = [];
      await subscribe(bridge, "app", { sessions: ["ses_a"] }, app);
      const cursors: OpenCodeReplayCursor[] = [];
      for (let n = 0; n < 3; n++) {
        native.emit(delta("ses_a", "wrapped-" + n));
        await waitFor(() => expect(eventsOf(app)).toHaveLength(n + 1));
        cursors.push(cursorOf(app));
      }
      bridge.detach("app");
      const watch: Message[] = [];
      await subscribe(bridge, "watch", { sessions: ["ses_a"] }, watch);
      native.emit(delta("ses_a", "wrapped-3"), delta("ses_a", "wrapped-4"));
      await waitFor(() => expect(eventsOf(watch)).toHaveLength(2));
      const atFloor: Message[] = [];
      await subscribe(bridge, "floor", { sessions: ["ses_a"], resume: cursors[1] }, atFloor);
      expect(responseOf(atFloor).replayed).toBe(true);
      expect(eventsOf(atFloor)).toEqual([
        delta("ses_a", "wrapped-2"),
        delta("ses_a", "wrapped-3"),
        delta("ses_a", "wrapped-4"),
      ]);
      const beforeFloor: Message[] = [];
      await subscribe(bridge, "before", { sessions: ["ses_a"], resume: cursors[0] }, beforeFloor);
      expect(responseOf(beforeFloor).replayed).toBe(false);
    },
    { replayEvents: 3 },
  );
});

test("an OpenCode stream reconnect starts a new epoch: gaps carry it and older cursors reset", async () => {
  await withBridge(async ({ native, bridge }) => {
    await connected(native, bridge);
    const live: Message[] = [];
    await subscribe(bridge, "live", { sessions: ["ses_a"] }, live);
    native.emit(delta("ses_a", "1"));
    await waitFor(() => expect(eventsOf(live)).toHaveLength(1));
    const cursor = cursorOf(live);
    native.drop();
    await waitFor(() => expect(reasonsOf(live)).toContain("upstream_reconnect"));
    const gaps = gapsOf(live);
    expect(gaps.find((gap) => gap.reason === "upstream_down")?.stream).toMatchObject({
      cursor: null,
      startedAt: null,
    });
    const reconnect = gaps.find((gap) => gap.reason === "upstream_reconnect")!;
    expect(reconnect.stream).toMatchObject({
      cursor: { lastEventId: 0 },
      startedAt: expect.any(Number),
    });
    expect(reconnect.stream!.cursor!.epoch).not.toBe(cursor.epoch);
    const resumed: Message[] = [];
    await subscribe(bridge, "app", { sessions: ["ses_a"], resume: cursor }, resumed);
    expect(responseOf(resumed)).toMatchObject({
      replayed: false,
      stream: { cursor: { epoch: reconnect.stream!.cursor!.epoch } },
    });
  });
});

test("subscribe checks permissions and limits, replaces demand and releases", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const messages: Message[] = [];
    await subscribe(bridge, "p", { discovery: true }, messages, { permissions: ["session.read"] });
    await subscribe(bridge, "p", { folders: Array<string>(9).fill(folder) }, messages);
    await subscribe(
      bridge,
      "p",
      { sessions: Array.from({ length: 33 }, (_, index) => `ses_${index}`) },
      messages,
    );
    await subscribe(bridge, "p", { folders: ["relative"] }, messages);
    expect(
      messages.map((message) =>
        message.type === "opencode.events.subscribe.response" ? message.payload.error?.code : null,
      ),
    ).toEqual(["permission_denied", "bad_request", "bad_request", "bad_request"]);
    messages.length = 0;
    await subscribe(bridge, "p", { discovery: true }, messages);
    await subscribe(bridge, "p", { sessions: ["ses_a"] }, messages);
    const [first, second] = messages.flatMap((message) =>
      message.type === "opencode.events.subscribe.response" ? [message.payload] : [],
    );
    expect(first.error).toBeNull();
    expect(second.subscriptionId).toBe(first.subscriptionId);
    expect(second.epoch).not.toBe(first.epoch);
    native.emit(
      { type: "session.created", data: { sessionID: "ses_other" } },
      { type: "session.renamed", data: { sessionID: "ses_a", title: "t" } },
    );
    await waitFor(() => expect(eventsOf(messages).length).toBe(1));
    expect(messages.at(-1)).toEqual({
      type: "opencode.event",
      payload: {
        subscriptionId: first.subscriptionId!,
        epoch: second.epoch!,
        events: [{ type: "session.renamed", data: { sessionID: "ses_a", title: "t" } }],
        cursor: expect.any(Object),
      },
    });
    bridge.detach("p");
    await subscribe(bridge, "q", {}, messages);
    expect(messages.at(-1)).toEqual({
      type: "opencode.events.subscribe.response",
      payload: { requestId: expect.any(String), subscriptionId: null, epoch: null, error: null },
    });
    const count = messages.length;
    native.emit({ type: "session.renamed", data: { sessionID: "ses_a", title: "after" } });
    const probe: Message[] = [];
    await subscribe(bridge, "r", { sessions: ["ses_a"] }, probe);
    native.emit({ type: "session.renamed", data: { sessionID: "ses_a", title: "barrier" } });
    await waitFor(() => expect(titleOf(eventsOf(probe).at(-1))).toBe("barrier"));
    expect(messages.length).toBe(count);
    expect(native.connections).toBe(1);
  });
});

test("a slow phone overflows alone: its queue is dropped for a gap, the shared stream stays", async () => {
  await using native = closing(nativeService());
  await using bridge = closing(
    new OpenCodeBridge({ endpoint: native.endpoint, maxQueuedEvents: 2 }),
  );
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  using _release = { [Symbol.dispose]: release };
  await connected(native, bridge);
  const slow: Message[] = [];
  const fast: Message[] = [];
  await subscribe(bridge, "slow", { discovery: true }, slow, {
    send: (message) =>
      message.type === "opencode.event" &&
      message.payload.events.some((event) => titleOf(event) === "held")
        ? held
        : undefined,
  });
  await subscribe(bridge, "fast", { discovery: true }, fast);
  native.emit({ type: "session.renamed", data: { sessionID: "ses_a", title: "held" } });
  await waitFor(() => expect(eventsOf(slow).length).toBe(1));
  for (const title of ["one", "two", "three", "four"]) {
    native.emit({ type: "session.renamed", data: { sessionID: "ses_a", title } });
    await waitFor(() => expect(eventsOf(fast).map(titleOf)).toContain(title));
  }
  release();
  await waitFor(() => expect(gapsOf(slow).map((gap) => gap.reason)).toEqual(["overflow"]));
  native.emit({ type: "session.renamed", data: { sessionID: "ses_a", title: "after" } });
  await waitFor(() => expect(titleOf(eventsOf(slow).at(-1))).toBe("after"));
  // "one" and "two" filled the queue, "three" overflowed it; "four" follows the gap.
  expect(slow.map(summary)).toEqual([
    ["opencode.events.subscribe.response"],
    [expect.any(String), "held"],
    [gapsOf(slow)[0].epoch, "overflow"],
    [gapsOf(slow)[0].epoch, "four"],
    [gapsOf(slow)[0].epoch, "after"],
  ]);
  expect(gapsOf(fast)).toEqual([]);
  expect(native.connections).toBe(1);
});

test("SSE loss keeps the app connection: upstream_down, then upstream_reconnect, new epochs", async () => {
  await withBridge(async ({ native, bridge }) => {
    await connected(native, bridge);
    const messages: Message[] = [];
    await subscribe(bridge, "phone", { discovery: true }, messages);
    const response = messages[0];
    if (response.type !== "opencode.events.subscribe.response") throw new Error("no response");
    native.drop();
    await waitFor(
      () => expect(reasonsOf(messages)).toEqual(["upstream_down", "upstream_reconnect"]),
      { timeout: 5_000 },
    );
    const [down, back] = gapsOf(messages);
    expect(new Set([response.payload.epoch, down.epoch, back.epoch]).size).toBe(3);
    expect(down.subscriptionId).toBe(response.payload.subscriptionId!);
    native.emit({ type: "session.created", data: { sessionID: "ses_after" } });
    await waitFor(() => expect(eventsOf(messages).length).toBe(1));
    const last = messages.at(-1)!;
    expect(last.type === "opencode.event" && last.payload.epoch).toBe(back.epoch);
    expect(
      messages.filter((message) => message.type === "opencode.events.subscribe.response").length,
    ).toBe(1);
  });
});

test("a silent stream past the idle timeout is reconnected the same way", async () => {
  await using native = closing(nativeService());
  await using bridge = closing(
    new OpenCodeBridge({ endpoint: native.endpoint, eventIdleTimeoutMs: 80 }),
  );
  const messages: Message[] = [];
  await waitFor(() => expect(native.connections).toBe(1));
  await subscribe(bridge, "phone", { discovery: true }, messages);
  await waitFor(() => expect(native.connections).toBeGreaterThan(1), { timeout: 5_000 });
  await waitFor(() => expect(reasonsOf(messages)).toContain("upstream_reconnect"));
  expect(reasonsOf(messages)).toContain("upstream_down");
});

test("a sleeping SSE reader gets one awake idle window to receive buffered traffic", async () => {
  await using native = closing(nativeService());
  const timer: { wake?: () => void; wall: number; awake: number } = { wall: 0, awake: 0 };
  const expire = (wall: number, awake: number) => {
    timer.wall += wall;
    timer.awake += awake;
    const callback = timer.wake;
    if (!callback) throw new Error("No idle timer armed");
    timer.wake = undefined;
    callback();
  };
  await using bridge = closing(
    new OpenCodeBridge({
      endpoint: native.endpoint,
      eventIdleClock: {
        wallNow: () => timer.wall,
        awakeNow: () => timer.awake,
        schedule(callback) {
          timer.wake = callback;
          return () => {
            if (timer.wake === callback) timer.wake = undefined;
          };
        },
      },
    }),
  );
  await connected(native, bridge);
  const messages: Message[] = [];
  await subscribe(bridge, "phone", { discovery: true }, messages);
  expire(120_000, 1_000);
  expect(timer.wake).toBeDefined();
  native.emit({ type: "session.created", data: { sessionID: "ses_wake" } });
  await waitFor(() => expect(eventsOf(messages)).toHaveLength(1));
  expect(reasonsOf(messages)).toEqual([]);
  expect(native.connections).toBe(1);

  // The byte received after wake rearms grace for a later sleep. Without further bytes,
  // even a second clock gap cannot grant another grace to the same silent stream.
  expire(120_000, 1_000);
  expect(timer.wake).toBeDefined();
  expire(120_000, 1_000);
  await waitFor(() => expect(reasonsOf(messages)).toContain("upstream_down"));

  await waitFor(() => expect(reasonsOf(messages)).toContain("upstream_reconnect"));
  messages.length = 0;
  // Even with a wall-clock gap, an awake deadline that has really elapsed is a real stall.
  expire(120_000, 45_000);
  await waitFor(() => expect(reasonsOf(messages)).toContain("upstream_down"));
});

test("an event stream whose headers never come is retried; a talking stream stays open", async () => {
  // Upstream fetches turn Bun's idle timer off, so the stream's own deadline must cover the
  // wait for headers as well as silence after them.
  let attempts = 0;
  const stalled = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/api/info")
        return Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION });
      attempts++;
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return new Response(null, { status: 499 });
    },
  });
  const quiet = new OpenCodeBridge({
    endpoint: { url: `http://127.0.0.1:${stalled.port}`, password: "fixture-not-a-credential" },
    eventIdleTimeoutMs: 50,
  });
  try {
    await waitFor(() => expect(attempts).toBeGreaterThan(1), { timeout: 3_000 });
  } finally {
    await quiet.close();
    await stalled.stop(true);
  }

  // A healthy stream outlives many idle windows while it keeps sending.
  const native = nativeService();
  const talking = new OpenCodeBridge({ endpoint: native.endpoint, eventIdleTimeoutMs: 100 });
  const beat = setInterval(() => native.emit({ type: "pty.exited", data: {} }), 20);
  try {
    await waitFor(() => expect(native.connections).toBe(1));
    await Bun.sleep(600);
    expect(native.connections).toBe(1);
  } finally {
    clearInterval(beat);
    await talking.close();
    await native.close();
  }
});

test("notification discovery learns about queued parent input without receiving its content", async () => {
  await withBridge(async ({ native, bridge }) => {
    await connected(native, bridge);
    const discovery: Message[] = [];
    const viewer: Message[] = [];
    await subscribe(bridge, "d", { discovery: true }, discovery);
    await subscribe(bridge, "s", { sessions: ["ses_a"] }, viewer);
    const input = {
      type: "session.inbox.enqueued",
      data: {
        sessionID: "ses_a",
        inboxID: "input",
        item: { type: "user", payload: { text: "PRIVATE_QUEUED_PROMPT" }, delivery: "queue" },
      },
    };
    const passive = {
      type: "session.inbox.enqueued",
      data: {
        sessionID: "ses_a",
        item: {
          type: "synthetic",
          payload: {
            text: "PRIVATE_REMOTE_NOTICE",
            metadata: { source: "subagent", hostID: "remote", state: "permission-required" },
          },
        },
      },
    };
    native.emit(input, passive);
    await waitFor(() => expect(eventsOf(discovery)).toHaveLength(1));
    await waitFor(() => expect(eventsOf(viewer)).toHaveLength(2));
    expect(eventsOf(discovery)[0]).toEqual({
      type: "rpc.hoorse.notifications.activity",
      data: { sessionID: "ses_a" },
    });
    expect(eventsOf(viewer)[0]).toEqual(input);
    expect(eventsOf(viewer)[1]).toEqual(passive);
    expect(JSON.stringify(discovery)).not.toContain("PRIVATE_QUEUED_PROMPT");
  });
});

test("form answers reach only the viewers of that session; others learn the form settled", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const discovery: Message[] = [];
    const folders: Message[] = [];
    const viewer: Message[] = [];
    const refused: Message[] = [];
    await subscribe(bridge, "global-viewer", { sessions: ["global"] }, refused);
    expect(refused[0]).toMatchObject({ payload: { error: { code: "bad_request" } } });
    await subscribe(bridge, "d", { discovery: true }, discovery);
    await subscribe(bridge, "f", { folders: [folder] }, folders);
    await subscribe(bridge, "s", { sessions: ["ses_a"] }, viewer);
    const at = { directory: folder };
    const sessionReply = {
      type: "form.replied",
      data: { id: "frm_a", sessionID: "ses_a", answer: { token: "typed-session-secret" } },
      location: at,
    };
    const globalReply = {
      type: "form.replied",
      data: { id: "frm_g", sessionID: "global", answer: { token: "typed-mcp-secret" } },
      location: at,
    };
    native.emit(sessionReply, globalReply, { type: "location.shutdown", data: {}, location: at });
    native.emit({ type: "session.deleted", data: { sessionID: "ses_a" } });
    await waitFor(() => expect(eventsOf(discovery).at(-1)?.type).toBe("session.deleted"));
    await waitFor(() => expect(eventsOf(folders).at(-1)?.type).toBe("location.shutdown"));
    await waitFor(() => expect(eventsOf(viewer).at(-1)?.type).toBe("session.deleted"));
    expect(eventsOf(viewer).filter((event) => event.type === "form.replied")).toEqual([
      sessionReply,
    ]);
    const settled = (sessionID: string, id: string) => ({
      type: "form.replied",
      data: { id, sessionID },
      location: at,
    });
    expect(eventsOf(discovery).filter((event) => event.type === "form.replied")).toEqual([
      settled("ses_a", "frm_a"),
      settled("global", "frm_g"),
    ]);
    expect(eventsOf(folders).filter((event) => event.type === "form.replied")).toEqual([
      settled("global", "frm_g"),
    ]);
    expect(JSON.stringify([discovery, folders])).not.toContain("typed-");
    expect(JSON.stringify(viewer)).not.toContain("typed-mcp-secret");
  });
});

// A diff row as OpenCode returns it: `file` relative to the git worktree root.
function diffRow(file: string, patch: string) {
  return { file, patch, additions: 1, deletions: 0, status: "modified" };
}
test.each([
  { rows: {} },
  { rows: [{ file: "src/file.ts", patch: 123 }] },
  { rows: [{ file: "src/file.ts", patch: "PRIVATE_PATCH_SENTINEL", oldPath: 123 }] },
])(
  "a malformed diff has its own invalid-diff fault rather than a host outage: %j",
  async ({ rows }) => {
    await withBridge(
      async ({ bridge, folder }) => {
        const response = await bridge.call(
          OWNER,
          call({
            method: "GET",
            path: "/api/vcs/diff",
            query: { "location[directory]": folder, mode: "working" },
          }),
        );
        expect(response.payload).toMatchObject({
          status: 0,
          error: { code: "invalid_diff", message: "Unexpected diff shape" },
          body: { encoding: "empty" },
        });
      },
      { replies: () => ({ "/api/vcs/diff": { data: rows } }) },
    );
  },
);

test("diffs withhold patches of OpenCode's and Hoorse's private files and their descendants", async () => {
  const rows = [
    diffRow("src/app.ts", "+const ok = 1;"),
    diffRow("opencode.jsonc", '+  "apiKey": "sk-diff-secret"'),
    diffRow("nested/auth.json", '+{"token":"sk-diff-secret"}'),
    diffRow("private/keys/a.txt", "+sk-diff-secret"),
    diffRow("private/", ""),
  ];
  await withBridge(
    async ({ bridge, folder }) => {
      const location = { "location[directory]": folder };
      const reply = await bridge.call(
        OWNER,
        call({ method: "GET", path: "/api/vcs/diff", query: { ...location, mode: "working" } }),
      );
      expect(reply.payload.error).toBeNull();
      expect(field(field(reply.payload.body, "data"), "data")).toEqual([
        diffRow("src/app.ts", "+const ok = 1;"),
        diffRow("opencode.jsonc", ""),
        diffRow("nested/auth.json", ""),
        diffRow("private/keys/a.txt", ""),
        diffRow("private/", ""),
      ]);
      expect(JSON.stringify(reply)).not.toContain("sk-diff-secret");
    },
    {
      protectedPaths: (folder) => [join(folder, "private")],
      replies: (folder) => ({
        "/api/vcs/diff": { location: { directory: folder }, data: rows },
      }),
    },
  );
});

test("encoded parameters are decoded once, checked, and re-encoded; static segments stay literal", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    const location = { "location[directory]": folder };
    const wellKnown = await bridge.call(
      OWNER,
      call({ method: "GET", path: "/api/shell/https%3A%2F%2Fexample.com", query: location }),
    );
    expect(wellKnown.payload.error).toBeNull();
    expect(native.seen.at(-1)?.path).toBe("/api/shell/https%3A%2F%2Fexample.com");
    const refused = [
      // Managed IDs are checked after decoding.
      { path: "/api/integration/claude%2Dagent/connect/external", body: {}, code: "not_allowed" },
      {
        path: "/api/integration/opencode-improved%2Ehost/connect/key",
        body: {},
        code: "not_allowed",
      },
      // A decoded parameter can't be a dot segment.
      { path: "/api/shell/%2E%2E", code: "not_allowed" },
      { path: "/api/session/%2e/message", code: "not_allowed" },
      // Static segments never decode.
      { path: "/api/%63redential", code: "not_allowed" },
      { path: "/api/session%2Factive", code: "not_allowed" },
      { path: "/api/shell/%ZZ", code: "not_allowed" },
    ];
    const before = native.seen.length;
    for (const attempt of refused) {
      const reply = await bridge.call(
        OWNER,
        call({
          method: attempt.body ? "POST" : "GET",
          path: attempt.path,
          query: location,
          body: attempt.body,
        }),
      );
      expect({ path: attempt.path, code: reply.payload.error?.code }).toEqual({
        path: attempt.path,
        code: attempt.code,
      });
    }
    expect(native.seen.length).toBe(before);
  });
});

test("concurrent subscribes on one connection: the superseded request is answered cancelled", async () => {
  await withBridge(async ({ native, bridge, folder }) => {
    await connected(native, bridge);
    const messages: Message[] = [];
    const send = (message: Message) => {
      messages.push(message);
    };
    const request = (requestId: string, folders: string[]) =>
      bridge.handle({
        connectionID: "phone",
        permissions: OWNER,
        message: {
          type: "opencode.events.subscribe.request",
          requestId,
          discovery: true,
          folders,
          sessions: [],
        },
        send,
      });
    await Promise.all([request("first", [folder]), request("second", [])]);
    const responses = messages.flatMap((message) =>
      message.type === "opencode.events.subscribe.response" ? [message.payload] : [],
    );
    // Responses correlate by requestId; the second, quicker request may answer first.
    expect(
      responses
        .map((response) => [response.requestId, response.error?.code ?? null])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      ["first", "cancelled"],
      ["second", null],
    ]);
  });
});

function pacingTimers(now: () => number) {
  const timers: { at: number; wait: number; wake(): void }[] = [];
  const handles: ReturnType<typeof setTimeout>[] = [];
  const realTimeout = globalThis.setTimeout;
  const runtime: {
    setTimeout(
      callback: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ): ReturnType<typeof setTimeout>;
  } = globalThis;
  const noop = () => {};
  function implementation(callback: TimerHandler, ms?: number, ...args: unknown[]) {
    if (typeof callback !== "function") throw new Error("Pacing fixtures use callback timers");
    const invoke = () => callback(...args);
    // Only pacing timers use this range; waitFor below polls at 1ms and native deadlines
    // are >=1s. Keep real handles so bridge teardown exercises its ordinary cancellation.
    if (ms !== undefined && ms > 1 && ms <= 100) {
      const handle = realTimeout(noop, 60_000);
      handles.push(handle);
      timers.push({ at: now(), wait: ms, wake: invoke });
      return handle;
    }
    return realTimeout(invoke, ms);
  }
  const timeout = spyOn(runtime, "setTimeout").mockImplementation(implementation);
  return {
    timers,
    restore: () => {
      timeout.mockRestore();
      for (const handle of handles) clearTimeout(handle);
    },
  };
}

for (const gapSendMs of [0, 8]) {
  test(`event pacing rechecks an early timer and starts at event send after a ${gapSendMs}ms gap send`, async () => {
    await withBridge(
      async ({ native, bridge }) => {
        await connected(native, bridge);
        let now = 1000;
        const frames: { at: number; events: number }[] = [];
        const clock = spyOn(performance, "now").mockImplementation(() => now);
        const { timers, restore } = pacingTimers(() => now);
        const response = Promise.withResolvers<void>();
        let received = 0;
        const stop = bridge.observeEvents((event) => {
          if (event.type === "session.text.delta") received++;
        });
        try {
          const subscribing = subscribe(bridge, "phone", { sessions: ["ses_a"] }, [], {
            send: (message) => {
              if (message.type === "opencode.events.subscribe.response") return response.promise;
              if (message.type === "opencode.events.gap") now += gapSendMs;
              if (message.type === "opencode.event")
                frames.push({ at: now, events: message.payload.events.length });
              return undefined;
            },
          });
          native.emit(
            { type: "server.connected", data: { serverID: "srv" } },
            ...Array.from({ length: 1025 }, (_, index) => ({
              type: "session.text.delta",
              data: { sessionID: "ses_a", delta: `${index}` },
            })),
          );
          await waitFor(() => expect(received).toBe(1025), { interval: 1 });
          response.resolve();
          await subscribing;
          await waitFor(() => expect(timers.length).toBe(1), { interval: 1 });
          expect(frames).toEqual([{ at: 1000 + gapSendMs, events: 512 }]);
          expect(timers[0]).toMatchObject({ at: frames[0].at, wait: 100 });
          now = frames[0].at + 94;
          timers.shift()!.wake();
          await Promise.resolve();
          expect(frames).toHaveLength(1);
          expect(timers[0]).toMatchObject({ at: now, wait: 6 });
          now = frames[0].at + 100;
          timers.shift()!.wake();
          await waitFor(() => expect(frames).toHaveLength(2), { interval: 1 });
          now += 100;
          timers.shift()!.wake();
          await waitFor(() => expect(frames).toHaveLength(3), { interval: 1 });
          expect(frames.map((frame) => frame.at)).toEqual([
            1000 + gapSendMs,
            1100 + gapSendMs,
            1200 + gapSendMs,
          ]);
          expect(frames.map((frame) => frame.events)).toEqual([512, 512, 1]);
        } finally {
          response.resolve();
          stop();
          restore();
          clock.mockRestore();
        }
      },
      { batchWindowMs: 100 },
    );
  });
}

test("native subscriptions belong to physical sockets and replacements get fresh release IDs", async () => {
  const native = nativeService();
  const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];
  const daemon = await createTestHoorseDaemon({ opencodeBridge: { endpoint: native.endpoint } });
  try {
    const one = await openSessionSocket(daemon.port, "same-client");
    sockets.push(one);
    const two = await openSessionSocket(daemon.port, "same-client");
    sockets.push(two);
    await waitFor(() => expect(native.connections).toBe(1));
    const watch = (socket: typeof one, requestId: string) => {
      socket.send({
        type: "opencode.events.subscribe.request",
        requestId,
        discovery: true,
        folders: [],
        sessions: [],
      });
      return socket.reply("opencode.events.subscribe.response", requestId);
    };
    const first = await watch(one, "shared");
    const second = await watch(two, "shared");
    expect(first.payload.error).toBeNull();
    expect(first.payload.subscriptionId).toBeString();
    expect(first.payload.subscriptionId).not.toBe(second.payload.subscriptionId);
    const events = (socket: typeof one) =>
      socket.messages.flatMap((message) =>
        message.type === "opencode.event" ? message.payload.events : [],
      );
    native.emit({ type: "session.created", data: { sessionID: "ses_first" } });
    await waitFor(() => {
      expect(events(one)).toHaveLength(1);
      expect(events(two)).toHaveLength(1);
    });
    if (!first.payload.subscriptionId || !second.payload.subscriptionId)
      throw new Error("Missing owned subscriptions");
    one.send({
      type: "subscription.release.request",
      requestId: "release-first",
      subscriptionId: first.payload.subscriptionId,
    });
    await one.reply("subscription.release.response", "release-first");
    const replaced = await watch(two, "replacement");
    expect(replaced.payload.subscriptionId).not.toBe(second.payload.subscriptionId);
    two.send({
      type: "subscription.release.request",
      requestId: "release-old",
      subscriptionId: second.payload.subscriptionId,
    });
    await two.reply("subscription.release.response", "release-old");
    native.emit({ type: "session.created", data: { sessionID: "ses_second" } });
    const sessionIDs = (socket: typeof one) =>
      events(socket).map((event) => SessionEventDataSchema.assert(event.data).sessionID);
    await waitFor(() => expect(sessionIDs(two)).toEqual(["ses_first", "ses_second"]));
    expect(sessionIDs(one)).toEqual(["ses_first"]);
    expect<string | null | undefined>(
      two.messages.findLast((message) => message.type === "opencode.event")?.payload.subscriptionId,
    ).toBe(replaced.payload.subscriptionId);
  } finally {
    for (const socket of sockets) await socket.close();
    await daemon.close();
    await native.close();
  }
}, 30_000);

// The daemon's own problem-log read: the control folder's readiness, then `info.get`.
const PROBLEM_READS = new Set([READY, "/api/rpc/opencode-improved/info.get"]);
// What a daemon reads on its own, apart from any socket: problem snapshots and the catch-up's one
// inventory read for its event stream.
const daemonRead = (request: Seen) =>
  PROBLEM_READS.has(request.path) || isCatchUpInventory(request);

test("native cancellation, close and permission changes follow the physical source lifetime", async () => {
  const path = "/api/session/ses_wire/generate";
  const native = nativeService({ slowPaths: [path] });
  const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];
  const daemon = await createTestHoorseDaemon({
    opencodeBridge: { endpoint: native.endpoint },
    sessionReconnectGraceMs: 60_000,
  });
  // Bootstrap reads problems and catches up independently of physical socket lifetimes.
  const socketCalls = () => native.seen.filter((request) => !daemonRead(request));
  try {
    const one = await openSessionSocket(daemon.port, "lifetime");
    sockets.push(one);
    const slow = (socket: typeof one, requestId: string) =>
      socket.send({
        type: "opencode.call.request",
        requestId,
        method: "POST",
        path,
        body: { kind: "title" },
      });
    slow(one, "shared");
    await waitFor(() => expect(socketCalls()).toHaveLength(1));
    const two = await openSessionSocket(daemon.port, "lifetime");
    sockets.push(two);
    two.send({
      type: "opencode.call.cancel.request",
      requestId: "foreign-cancel",
      target: "shared",
    });
    expect(
      (await two.reply("opencode.call.cancel.response", "foreign-cancel")).payload.cancelled,
    ).toBe(false);
    one.send({
      type: "opencode.events.subscribe.request",
      requestId: "events",
      discovery: true,
      folders: [],
      sessions: [],
    });
    const sub = await one.reply("opencode.events.subscribe.response", "events");
    if (!sub.payload.subscriptionId) throw new Error("Missing subscription");
    one.send({
      type: "subscription.release.request",
      requestId: "release",
      subscriptionId: sub.payload.subscriptionId,
    });
    await one.reply("subscription.release.response", "release");
    one.send({ type: "opencode.call.cancel.request", requestId: "own-cancel", target: "shared" });
    expect((await one.reply("opencode.call.cancel.response", "own-cancel")).payload.cancelled).toBe(
      true,
    );
    expect((await one.reply("opencode.call.response", "shared")).payload.error?.code).toBe(
      "cancelled",
    );
    await waitFor(() => expect(native.aborted).toHaveLength(1));
    slow(one, "closed");
    slow(two, "survivor");
    await waitFor(() => expect(socketCalls()).toHaveLength(3));
    await one.close();
    await waitFor(() => expect(native.aborted).toHaveLength(2));
    two.send({
      type: "opencode.call.cancel.request",
      requestId: "survivor-cancel",
      target: "survivor",
    });
    expect(
      (await two.reply("opencode.call.cancel.response", "survivor-cancel")).payload.cancelled,
    ).toBe(true);
    await two.reply("opencode.call.response", "survivor");
    await waitFor(() => expect(native.aborted).toHaveLength(3));
    slow(two, "revoked");
    await waitFor(() => expect(socketCalls()).toHaveLength(4));
    two.send({
      type: "opencode.events.subscribe.request",
      requestId: "revoke-events",
      discovery: true,
      folders: [],
      sessions: [],
    });
    const revokedSubscription = await two.reply(
      "opencode.events.subscribe.response",
      "revoke-events",
    );
    const { subscriptionId: revokedSubscriptionId } = revokedSubscription.payload;
    if (!revokedSubscriptionId) throw new Error("Missing revoked subscription");
    const viewer = await openSessionSocket(daemon.port, "lifetime", VIEWER);
    sockets.push(viewer);
    await waitFor(() => expect(native.aborted).toHaveLength(4));
    viewer.send({
      type: "opencode.call.request",
      requestId: "denied",
      method: "POST",
      path: "/api/session",
      body: {},
    });
    expect((await viewer.reply("opencode.call.response", "denied")).payload.error?.code).toBe(
      "permission_denied",
    );
    expect(socketCalls()).toHaveLength(4);
    expect((await two.reply("opencode.call.response", "revoked")).payload).toMatchObject({
      status: 0,
      body: { encoding: "empty" },
      error: { code: "cancelled" },
    });
    await waitFor(() =>
      expect(two.messages).toContainEqual({
        type: "opencode.events.gap",
        payload: {
          subscriptionId: revokedSubscriptionId,
          epoch: expect.any(String),
          reason: "permissions_changed",
        },
      }),
    );
    // One stream, one catch-up: the empty inventory leaves it nothing to retry.
    expect(native.connections).toBe(1);
    await waitFor(() => expect(native.seen.filter(isCatchUpInventory)).toHaveLength(1));
  } finally {
    for (const socket of sockets) await socket.close();
    await daemon.close();
    await native.close();
  }
}, 30_000);

test("a call in flight on a dropped socket ends there; the app's next socket never sees its reply", async () => {
  const held = "/api/session/ses_held";
  const reply = Promise.withResolvers<Response>();
  await using native = closing(
    nativeService({ script: (path) => (path === held ? reply.promise : undefined) }),
  );
  await using daemon = await createTestHoorseDaemon({
    opencodeBridge: { endpoint: native.endpoint },
  });
  const get = (path: string) => call({ requestId: "same", method: "GET", path });
  const dropped = await openSessionSocket(daemon.port, "dropping");
  dropped.send(get(held));
  await waitFor(() => expect(paths(native)).toContain(held));
  await dropped.close();
  await using next = closing(await openSessionSocket(daemon.port, "dropping"));
  reply.resolve(Response.json({ data: "late" }));
  next.send(get("/api/session/ses_next"));
  const { payload } = await next.reply("opencode.call.response", "same");
  expect(payload.body).toEqual({
    encoding: "json",
    data: { data: { echo: "/api/session/ses_next" } },
  });
  next.send({ type: "ping", requestId: "after" });
  await next.reply("pong", "after");
  expect(next.messages.filter((message) => message.type === "opencode.call.response")).toHaveLength(
    1,
  );
}, 30_000);

test("each person sees through their own scope, on every socket and after a reconnect, whatever their client ID", async () => {
  const rows = ["sam", "robin"].map((name) => ({
    id: `ses_${name}`,
    location: { directory: `/home/${name}` },
  }));
  await using native = closing(nativeService({ replies: { "/api/session": { data: rows } } }));
  let context: DaemonExtensionContext | undefined;
  await using daemon = await createTestHoorseDaemon({
    opencodeBridge: { endpoint: native.endpoint },
    extension: {
      start: (started) => {
        context = started;
      },
      admitPassword: (password) => ({ principalId: password }),
      openCodeScope: (principalId) => ({
        hiddenFolders: () => new Set([principalId === "sam" ? "/home/robin" : "/home/sam"]),
      }),
    },
  });
  const open = (person: string) => openSessionSocket(daemon.port, "same-client", undefined, person);
  type Socket = Awaited<ReturnType<typeof open>>;
  const listed = async (socket: Socket) => {
    const requestId = crypto.randomUUID();
    socket.send(call({ requestId, method: "GET", path: "/api/session" }));
    const { payload } = await socket.reply("opencode.call.response", requestId);
    return payload.body;
  };
  const only = (name: string) => ({
    encoding: "json" as const,
    data: { data: rows.filter((row) => row.id === `ses_${name}`) },
  });
  const sam = await open("sam");
  const samToo = await open("sam");
  await using robin = closing(await open("robin"));
  expect(await listed(sam)).toEqual(only("sam"));
  expect(await listed(robin)).toEqual(only("robin"));
  expect(await listed(samToo)).toEqual(only("sam"));
  for (const socket of [sam, samToo, robin]) {
    socket.send({
      type: "opencode.events.subscribe.request",
      requestId: "watch",
      discovery: true,
      folders: [],
      sessions: [],
    });
    await socket.reply("opencode.events.subscribe.response", "watch");
  }
  for (const row of rows)
    native.emit({ type: "session.created", data: { sessionID: row.id }, location: row.location });
  const created = (socket: Socket) =>
    socket.messages.flatMap((message) =>
      message.type === "opencode.event"
        ? message.payload.events.map((event) => SessionEventDataSchema.assert(event.data).sessionID)
        : [],
    );
  await waitFor(() => {
    for (const socket of [sam, samToo]) expect(created(socket)).toEqual(["ses_sam"]);
    expect(created(robin)).toEqual(["ses_robin"]);
  });

  // Signing one person out closes all their sockets and nobody else's.
  context?.disconnect("sam");
  await Promise.all([sam.closed, samToo.closed]);
  expect(await listed(robin)).toEqual(only("robin"));
  await using back = closing(await open("sam"));
  expect(await listed(back)).toEqual(only("sam"));
}, 30_000);

test("bootstrap protects the configured daemon home even when it differs from the process environment", async () => {
  const native = nativeService();
  const daemon = await createTestHoorseDaemon({ opencodeBridge: { endpoint: native.endpoint } });
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    await writeFile(join(daemon.hoorseHome, "secret.txt"), "fixture-only");
    socket = await openSessionSocket(daemon.port);
    socket.send({
      type: "opencode.call.request",
      requestId: "private-home",
      method: "GET",
      path: "/api/fs/read/secret.txt",
      query: { "location[directory]": daemon.hoorseHome },
    });
    expect((await socket.reply("opencode.call.response", "private-home")).payload.error?.code).toBe(
      "not_allowed",
    );
    // Daemon-owned problem snapshots and the stream's catch-up run; the denied read must never
    // be forwarded.
    await waitFor(() => expect(native.seen.filter(isCatchUpInventory)).toHaveLength(1));
    expect(native.seen.filter((request) => !daemonRead(request))).toEqual([]);
  } finally {
    await socket?.close();
    await daemon.close();
    await native.close();
  }
}, 30_000);

test("a subscribe superseded before its response still answers without ending the replacement", async () => {
  const native = nativeService();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const original: typeof OpenCodeBridge.prototype.handle = Reflect.get(
    OpenCodeBridge.prototype,
    "handle",
  );
  const probe = spyOn(OpenCodeBridge.prototype, "handle").mockImplementation(async function (
    this: OpenCodeBridge,
    options,
  ) {
    await original.call(this, {
      ...options,
      send: async (response) => {
        if (
          response.type === "opencode.events.subscribe.response" &&
          response.payload.requestId === "first"
        ) {
          entered.resolve();
          await resume.promise;
        }
        await options.send(response);
      },
    });
  });
  const daemon = await createTestHoorseDaemon({ opencodeBridge: { endpoint: native.endpoint } });
  let socket: Awaited<ReturnType<typeof openSessionSocket>> | undefined;
  try {
    socket = await openSessionSocket(daemon.port);
    socket.send({
      type: "opencode.events.subscribe.request",
      requestId: "first",
      discovery: true,
      folders: [],
      sessions: [],
    });
    await entered.promise;
    socket.send({
      type: "opencode.events.subscribe.request",
      requestId: "second",
      discovery: true,
      folders: [],
      sessions: [],
    });
    const second = await socket.reply("opencode.events.subscribe.response", "second");
    const { subscriptionId, epoch } = second.payload;
    if (!subscriptionId || !epoch) throw new Error("Missing replacement subscription");
    resume.resolve();
    expect(
      (await socket.reply("opencode.events.subscribe.response", "first")).payload,
    ).toMatchObject({ subscriptionId: null, epoch: null, error: { code: "cancelled" } });
    await waitFor(() => expect(native.connections).toBe(1));
    native.emit({ type: "session.created", data: { sessionID: "ses_after_replace" } });
    const messages = socket.messages;
    await waitFor(() =>
      expect(messages).toContainEqual({
        type: "opencode.event",
        payload: {
          subscriptionId,
          epoch,
          events: [{ type: "session.created", data: { sessionID: "ses_after_replace" } }],
          cursor: expect.any(Object),
        },
      }),
    );
  } finally {
    resume.resolve();
    probe.mockRestore();
    await socket?.close();
    await daemon.close();
    await native.close();
  }
}, 30_000);

test("a permission change during replacement releases the cancelled request's late owner", async () => {
  const native = nativeService();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let target = "";
  let retained: () => readonly string[] = () => {
    throw new Error("Release was not reached");
  };
  const original: typeof SessionDelivery.prototype.release = Reflect.get(
    SessionDelivery.prototype,
    "release",
  );
  const probe = spyOn(SessionDelivery.prototype, "release").mockImplementation(async function (
    this: SessionDelivery,
    id,
  ) {
    if (id !== target) return original.call(this, id);
    target = "";
    retained = () => this.subscriptionIds("opencode.events");
    const result = await original.call(this, id);
    entered.resolve();
    await resume.promise;
    return result;
  });
  const daemon = await createTestHoorseDaemon({ opencodeBridge: { endpoint: native.endpoint } });
  const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];
  try {
    const socket = await openSessionSocket(daemon.port, "late-owner");
    sockets.push(socket);
    const watch = (requestId: string) =>
      socket.send({
        type: "opencode.events.subscribe.request",
        requestId,
        discovery: true,
        folders: [],
        sessions: [],
      });
    watch("old");
    const old = await socket.reply("opencode.events.subscribe.response", "old");
    if (!old.payload.subscriptionId) throw new Error("Missing first owner");
    target = old.payload.subscriptionId;
    watch("late");
    await entered.promise;
    const viewer = await openSessionSocket(daemon.port, "late-owner", VIEWER);
    sockets.push(viewer);
    resume.resolve();
    expect(
      (await socket.reply("opencode.events.subscribe.response", "late")).payload.error?.code,
    ).toBe("cancelled");
    expect(retained()).toEqual([]);
  } finally {
    resume.resolve();
    probe.mockRestore();
    for (const socket of sockets) await socket.close();
    await daemon.close();
    await native.close();
  }
}, 30_000);

test("project presentation is a host-wide read with no caller-selected folder", async () => {
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  await withBridge(
    async ({ bridge, native, folder }) => {
      const request = call({
        method: "POST",
        path: "/api/rpc/opencode-improved/projects.hidden.list",
        body: { input: null },
      });
      expect((await bridge.call(["session.read"], request)).payload.error).toBeNull();
      expect(native.seen.at(-1)?.search.get("location[directory]")).toMatch(/[\\/]control$/);
      const before = native.seen.length;
      expect((await bridge.call(["daemon.read"], request)).payload.error?.code).toBe(
        "permission_denied",
      );
      expect(
        (
          await bridge.call(["session.read"], {
            ...request,
            query: { "location[directory]": folder },
          })
        ).payload.error?.code,
      ).toBe("bad_request");
      expect(native.seen).toHaveLength(before);
    },
    { rpcMethods: openCodeRpcMethods },
  );
});

test("a target-folder RPC requires its permission and keeps the admitted target folder", async () => {
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  await withBridge(
    async ({ native, bridge, folder }) => {
      const request = call({
        method: "POST",
        path: "/api/rpc/opencode-improved/mcp.folder.get",
        query: { "location[directory]": folder },
        body: { input: { directory: "/must-not-override" } },
      });
      expect((await bridge.call(VIEWER, request)).payload.error).toBeNull();
      expect(native.seen.at(-1)?.search.get("location[directory]")).toBe(folder);
      const before = native.seen.length;
      expect((await bridge.call(["session.read"], request)).payload.error?.code).toBe(
        "permission_denied",
      );
      expect(
        (
          await bridge.call(
            VIEWER,
            call({ method: "POST", path: request.path, body: { input: {} } }),
          )
        ).payload.error?.code,
      ).toBe("bad_request");
      expect(
        (await bridge.call(VIEWER, { ...request, query: { "location[directory]": "relative" } }))
          .payload.error?.code,
      ).toBe("bad_request");
      expect(native.seen).toHaveLength(before);
    },
    { rpcMethods: openCodeRpcMethods },
  );
});

const promptCall = (sessionID: string) =>
  call({
    method: "POST",
    path: `/api/session/${sessionID}/prompt`,
    body: { id: "msg_00000000000000000000000000", text: "hi" },
  });
const nativeSession = (id: string, time: Record<string, number> = { created: 1 }) =>
  Response.json({ data: { id, time } });
const notFound = (sessionID: string) =>
  Response.json(
    { _tag: "SessionNotFoundError", sessionID, message: `Session not found: ${sessionID}` },
    { status: 404 },
  );

test("input goes on only for a session OpenCode reads as live, or after its own not-found", async () => {
  const UNREAD = {
    code: "opencode_unavailable",
    message: "OpenCode could not read the session, so nothing was sent.",
  };
  const reads: [string, () => Response, object | null][] = [
    ["ses_live", () => nativeSession("ses_live"), null],
    ["ses_gone", () => notFound("ses_gone"), null],
    [
      "ses_archived",
      () => nativeSession("ses_archived", { created: 1, archived: 2 }),
      { code: "session_archived", message: "This session is archived. Unarchive it to send." },
    ],
    ["ses_failed", () => new Response(null, { status: 500 }), UNREAD],
    ["ses_unauthorized", () => new Response(null, { status: 401 }), UNREAD],
    ["ses_limited", () => new Response(null, { status: 429 }), UNREAD],
    ["ses_empty", () => Response.json({ data: {} }), UNREAD],
    ["ses_null", () => Response.json({ data: null }), UNREAD],
    [
      "ses_wrongstatus",
      () =>
        new Response(notFound("ses_wrongstatus").body, {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      UNREAD,
    ],
    ["ses_other", () => nativeSession("ses_someone_else"), UNREAD],
    ["ses_text", () => new Response("not json", { status: 200 }), UNREAD],
    ["ses_bare404", () => new Response(null, { status: 404 }), UNREAD],
    ["ses_wrong404", () => notFound("ses_someone_else"), UNREAD],
  ];
  await withBridge(
    async ({ native, bridge }) => {
      const answers: Record<string, object | null> = {};
      for (const [sessionID] of reads)
        answers[sessionID] = (await bridge.call(OWNER, promptCall(sessionID))).payload.error;
      expect(answers).toEqual(Object.fromEntries(reads.map(([id, , answer]) => [id, answer])));
      expect(
        native.seen.filter((entry) => entry.method === "POST").map((entry) => entry.path),
      ).toEqual(["/api/session/ses_live/prompt", "/api/session/ses_gone/prompt"]);
    },
    {
      script(path) {
        const read = reads.find(([id]) => path === `/api/session/${id}`);
        return read?.[1]();
      },
    },
  );
  // A read that runs out of time is no answer either.
  const entered = Promise.withResolvers<void>();
  await withBridge(
    async ({ native, bridge }) => {
      const deadlines: AbortController[] = [];
      using _timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        if (ms === 30_000) deadlines.push(controller);
        return controller.signal;
      });
      const pending = bridge.call(OWNER, promptCall("ses_hung"));
      await entered.promise;
      deadlines.at(-1)!.abort();
      expect((await pending).payload.error).toEqual(UNREAD);
      expect(native.seen.filter((entry) => entry.method === "POST")).toEqual([]);
    },
    {
      script(path, _count, signal) {
        if (path !== "/api/session/ses_hung") return undefined;
        entered.resolve();
        return new Promise<Response>((resolve) => {
          signal.addEventListener("abort", () => resolve(new Response(null, { status: 499 })));
        });
      },
    },
  );
});
