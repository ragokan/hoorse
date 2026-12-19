import "@hoorse/protocol/arktype.config";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { field, isNonNullObject, isRecord } from "@hoorse/protocol/guards";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TESTED_OPENCODE_VERSION } from "@hoorse/protocol/opencode-version";
import type { OpenCodeNativeEvent, OpenCodeOutbound } from "@hoorse/protocol/opencode";
import { waitFor } from "../../../../test-utils/bun.js";
import { OpenCodeBridge, type OpenCodePermission } from "./index.js";
import {
  FolderIndex,
  namedStrings,
  underFolder,
  withoutHidden,
  type OpenCodeScope,
} from "./scope.js";
import { closing } from "../../../../test-utils/closing.js";

// The session an event names; "" for an event without one.
function sessionIDOf(event: { data: unknown }) {
  return isRecord(event.data) && typeof event.data.sessionID === "string"
    ? event.data.sessionID
    : "";
}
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

let root: string;
let shared: string;
let hidden: string;
let elsewhere: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "opencode-scope-")));
  shared = join(root, "agents", "shared");
  hidden = join(root, "agents", "private");
  elsewhere = join(root, "elsewhere");
  await mkdir(shared, { recursive: true });
  await mkdir(hidden, { recursive: true });
  await mkdir(elsewhere, { recursive: true });
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function session(id: string, directory: string) {
  return { id, title: id, time: { created: 1 }, location: { directory } };
}

function nativeService(extra: Record<string, ReturnType<typeof session>> = {}) {
  const encoder = new TextEncoder();
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const seen: { method: string; path: string; body: string }[] = [];
  let connections = 0;
  const sessions: Record<string, ReturnType<typeof session>> = {
    ses_shared1: session("ses_shared1", shared),
    ses_private1: session("ses_private1", hidden),
    ...extra,
  };
  const automations: Record<string, { id: string; directory: string }> = {
    aut_shared1: { id: "aut_shared1", directory: shared },
    aut_private1: { id: "aut_private1", directory: hidden },
    aut_outside1: { id: "aut_outside1", directory: elsewhere },
  };
  const server = Bun.serve({
    development: true,
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/event") {
        connections++;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streams.add(controller);
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`,
                ),
              );
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname === "/api/info")
        return Response.json({ version: TESTED_OPENCODE_VERSION, pid: process.pid });
      seen.push({ method: request.method, path: url.pathname, body: await request.text() });
      if (url.pathname === "/api/session")
        return Response.json({ data: Object.values(sessions), cursor: {} });
      const automation = /^\/api\/experimental\/automation\/(aut_[A-Za-z0-9]+)(\/.*)?$/.exec(
        url.pathname,
      );
      if (automation) {
        const found = automations[automation[1]];
        if (!found)
          return Response.json(
            { name: "NotFoundError", data: { message: "Automation not found" } },
            { status: 404 },
          );
        return Response.json({ data: automation[2] ? {} : found });
      }
      const match = /^\/api\/session\/(ses_[A-Za-z0-9]+)(\/.*)?$/.exec(url.pathname);
      const row = match ? sessions[match[1]] : undefined;
      if (row && !match![2]) return Response.json({ data: row });
      if (row && match![2] === "/prompt") return Response.json({});
      if (row && match![2] === "/message") return Response.json({ data: [], cursor: {} });
      return Response.json({ data: { echo: url.pathname } });
    },
  });
  return {
    endpoint: { url: `http://127.0.0.1:${server.port}`, password: "fixture-not-a-credential" },
    seen,
    connected: () => connections > 0,
    emit(...events: OpenCodeNativeEvent[]) {
      const frames = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
      for (const controller of streams) controller.enqueue(encoder.encode(frames));
    },
    async close() {
      for (const controller of streams) controller.close();
      await server.stop(true);
    },
  };
}

const scope = (folders: () => ReadonlySet<string>): OpenCodeScope => ({
  hiddenFolders: folders,
  async answer(call) {
    return call.path === "/api/rpc/opencode-improved/extension.ping"
      ? { status: 200, body: { output: { pong: true } } }
      : undefined;
  },
  prompt: (body) => ({
    ...body,
    metadata: {
      ...(isNonNullObject(body.metadata) ? body.metadata : {}),
      stamp: { author: "alex" },
    },
  }),
});

async function withBridge(
  run: (bridge: OpenCodeBridge, native: ReturnType<typeof nativeService>) => Promise<void>,
  options: {
    extra?: Record<string, ReturnType<typeof session>>;
    bridge?: Partial<ConstructorParameters<typeof OpenCodeBridge>[0]>;
  } = {},
) {
  await using native = closing(nativeService(options.extra));
  await using bridge = closing(
    new OpenCodeBridge({ endpoint: native.endpoint, ...options.bridge }),
  );
  await run(bridge, native);
}

test("the scope's helpers find folders, names and rows", () => {
  const folders = new Set(["/a/private"]);
  expect(underFolder("/a/private", folders)).toBe(true);
  expect(underFolder("/a/private/notes.md", folders)).toBe(true);
  expect(underFolder("/a/private-other", folders)).toBe(false);
  expect([...namedStrings({ ses_1: [1, "x"], y: { z: "/a" } })]).toEqual([
    "ses_1",
    "x",
    "y",
    "z",
    "/a",
  ]);
  const index = new FolderIndex();
  index.learn({ data: [session("ses_a", "/a/private"), { id: "prj_1", worktree: "/a/private" }] });
  expect(index.session("ses_a")).toBe("/a/private");
  expect(index.project("prj_1")).toBe("/a/private");
  const hiddenTest = {
    folder: (path: string) => underFolder(path, folders),
    session: (id: string) =>
      index.session(id) !== undefined && underFolder(index.session(id)!, folders),
    project: (id: string) => index.project(id) === "/a/private",
  };
  const list = {
    data: [session("ses_a", "/a/private"), session("ses_b", "/b")],
    marks: { ses_a: 1, ses_b: 2 },
  };
  expect(withoutHidden(list, hiddenTest)).toEqual({
    data: [session("ses_b", "/b")],
    marks: { ses_b: 2 },
  });
  const untouched = { data: [session("ses_b", "/b")] };
  expect(withoutHidden(untouched, hiddenTest)).toBe(untouched);
  // OpenCode's own project list names a project's folder `canonical`.
  index.learn([{ id: "prj_2", canonical: "/a/private", sandboxes: [] }]);
  expect(index.project("prj_2")).toBe("/a/private");
  expect(
    withoutHidden(
      [
        { id: "prj_2", canonical: "/a/private", sandboxes: [] },
        { id: "prj_3", canonical: "/b", sandboxes: [] },
      ],
      hiddenTest,
    ),
  ).toEqual([{ id: "prj_3", canonical: "/b", sandboxes: [] }]);
});

test("a scope refuses a hidden folder's sessions and locations, and drops them from lists", async () => {
  await withBridge(async (bridge, native) => {
    const scoped = scope(() => new Set([hidden]));
    const read = (path: string, query?: Record<string, string>) =>
      bridge.call(
        OWNER,
        {
          type: "opencode.call.request",
          requestId: path,
          method: "GET",
          path,
          ...(query ? { query } : {}),
        },
        undefined,
        undefined,
        scoped,
      );

    const messages = await read("/api/session/ses_private1/message");
    expect(messages.payload.error?.code).toBe("permission_denied");
    expect(native.seen.map((entry) => entry.path)).not.toContain(
      "/api/session/ses_private1/message",
    );

    const location = await read("/api/location", { "location[directory]": hidden });
    expect(location.payload.error?.code).toBe("permission_denied");
    // Spelled from the host's home, the folder is as hidden: the scope sees it expanded.
    const previousHome = process.env.HOME;
    process.env.HOME = root;
    try {
      const typed = await read("/api/location", { "location[directory]": "~/agents/private" });
      expect(typed.payload.error?.code).toBe("permission_denied");
      expect(
        (await read("/api/location", { "location[directory]": "~/agents/shared" })).payload.status,
      ).toBe(200);
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }

    expect((await read("/api/session/ses_shared1/message")).payload.status).toBe(200);

    const list = await read("/api/session");
    expect(list.payload.body).toEqual({
      encoding: "json",
      data: { data: [session("ses_shared1", shared)], cursor: {} },
    });

    // Unscoped (Hoorse's owner): the same list is OpenCode's own.
    const all = await bridge.call(OWNER, {
      type: "opencode.call.request",
      requestId: "all",
      method: "GET",
      path: "/api/session",
    });
    expect(field(field(all.payload.body, "data"), "data")).toHaveLength(2);
  });
});

test("a scope answers its own calls and stamps prompts over what the client sent", async () => {
  await withBridge(async (bridge, native) => {
    const scoped = scope(() => new Set());
    const ping = await bridge.call(
      OWNER,
      {
        type: "opencode.call.request",
        requestId: "ping",
        method: "POST",
        path: "/api/rpc/opencode-improved/extension.ping",
        body: { input: {} },
      },
      undefined,
      undefined,
      scoped,
    );
    expect(ping.payload.body).toEqual({ encoding: "json", data: { output: { pong: true } } });
    expect(native.seen.some((entry) => entry.path.includes("extension.ping"))).toBe(false);

    const prompt = await bridge.call(
      OWNER,
      {
        type: "opencode.call.request",
        requestId: "prompt",
        method: "POST",
        path: "/api/session/ses_shared1/prompt",
        body: {
          id: "msg_1",
          parts: [{ type: "text", text: "hi" }],
          metadata: { stamp: { author: "mallory" }, kept: 1 },
        },
      },
      undefined,
      undefined,
      scoped,
    );
    expect(prompt.payload.error).toBeNull();
    const sent = native.seen.find((entry) => entry.path === "/api/session/ses_shared1/prompt");
    expect(JSON.parse(sent!.body).metadata).toEqual({ stamp: { author: "alex" }, kept: 1 });
  });
});

test("an RPC read asked with if-none-match gets an etag and, while unchanged, a 304; an older app's call is as before", async () => {
  const control = join(root, "control-etag");
  await withBridge(
    async (bridge) => {
      let pong = 1;
      const scoped: OpenCodeScope = {
        hiddenFolders: () => new Set(),
        async answer(call) {
          return call.path === "/api/rpc/opencode-improved/extension.ping"
            ? { status: 200, body: { output: { pong } } }
            : undefined;
        },
      };
      const ask = (requestId: string, path: string, headers?: Record<string, string>) =>
        bridge.call(
          OWNER,
          {
            type: "opencode.call.request",
            requestId,
            method: "POST",
            path,
            body: { input: null },
            ...(headers ? { headers } : {}),
          },
          undefined,
          undefined,
          scoped,
        );
      const PING = "/api/rpc/opencode-improved/extension.ping";

      // An older app sends no validator: the whole answer, and no etag.
      const old = await ask("old", PING);
      expect(old.payload.status).toBe(200);
      expect(old.payload.body).toEqual({ encoding: "json", data: { output: { pong: 1 } } });
      expect(old.payload.headers.etag).toBeUndefined();

      // A first read with nothing kept: the whole answer and its tag.
      const first = await ask("first", PING, { "if-none-match": '""' });
      expect(first.payload.status).toBe(200);
      expect(first.payload.body).toEqual(old.payload.body);
      const etag = first.payload.headers.etag;
      expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);

      // Unchanged: no body.
      expect((await ask("same", PING, { "if-none-match": etag })).payload).toEqual({
        requestId: "same",
        status: 304,
        headers: { etag },
        body: { encoding: "empty" },
        error: null,
      });

      // Changed: the whole answer under a new tag.
      pong = 2;
      const changed = await ask("changed", PING, { "if-none-match": etag });
      expect(changed.payload.status).toBe(200);
      expect(changed.payload.body).toEqual({ encoding: "json", data: { output: { pong: 2 } } });
      expect(changed.payload.headers.etag).not.toBe(etag);

      // An answer OpenCode gives (forwarded, then filtered by the scope) is tagged the same way.
      const INFO = "/api/rpc/opencode-improved/info.get";
      const native1 = await ask("info1", INFO, { "if-none-match": '""' });
      expect(native1.payload.status).toBe(200);
      const infoTag = native1.payload.headers.etag;
      expect(infoTag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
      const native2 = await ask("info2", INFO, { "if-none-match": infoTag });
      expect(native2.payload.status).toBe(304);
      expect(native2.payload.body).toEqual({ encoding: "empty" });
      expect((await ask("info-old", INFO)).payload.body).toEqual(native1.payload.body);
    },
    {
      bridge: {
        controlFolder: control,
        activationWaitMs: 50,
        rpcMethods: { "info.get": { permissions: ["daemon.read"], folder: "control" } },
      },
    },
  );
});
test("a scoped subscription gets no events from a hidden folder", async () => {
  await withBridge(async (bridge, native) => {
    const messages: OpenCodeOutbound[] = [];
    await bridge.handle({
      connectionID: "phone",
      permissions: OWNER,
      scope: scope(() => new Set([hidden])),
      message: {
        type: "opencode.events.subscribe.request",
        requestId: "sub",
        discovery: true,
        folders: [],
        sessions: [],
      },
      send: (message) => {
        messages.push(message);
      },
    });
    await waitFor(() => expect(native.connected()).toBe(true));
    await Bun.sleep(50);
    native.emit(
      {
        type: "session.created",
        data: { sessionID: "ses_private2", info: session("ses_private2", hidden) },
        location: { directory: hidden },
      },
      {
        type: "session.created",
        data: { sessionID: "ses_shared2", info: session("ses_shared2", shared) },
        location: { directory: shared },
      },
    );
    bridge.publish({ type: "extension.changed", data: {} });
    const events = () =>
      messages.flatMap((message) =>
        message.type === "opencode.event" ? message.payload.events : [],
      );
    await waitFor(() => expect(events().length).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
    // The daemon's own event and the shared folder's arrive in either order; the hidden folder's never does.
    expect(
      events()
        .map((event) => `${event.type} ${sessionIDOf(event)}`)
        .sort(),
    ).toEqual(["extension.changed ", "session.created ses_shared2"]);
  });
});

test("a scope that names the folders it shows hides every other one, except for host-wide plugin calls", async () => {
  const control = join(root, "control");
  await withBridge(
    async (bridge, native) => {
      const scoped: OpenCodeScope = {
        hiddenFolders: () => new Set([hidden]),
        visibleFolders: () => new Set([shared]),
      };
      const call = (path: string, extra: { query?: Record<string, string>; body?: unknown } = {}) =>
        bridge.call(
          OWNER,
          {
            type: "opencode.call.request",
            requestId: path,
            method: extra.body === undefined ? "GET" : "POST",
            path,
            ...extra,
          },
          undefined,
          undefined,
          scoped,
        );

      expect((await call("/api/session/ses_outside1/message")).payload.error?.code).toBe(
        "permission_denied",
      );
      expect(
        (await call("/api/location", { query: { "location[directory]": elsewhere } })).payload.error
          ?.code,
      ).toBe("permission_denied");
      expect(
        (await call("/api/location", { query: { "location[directory]": shared } })).payload.status,
      ).toBe(200);

      const list = await call("/api/session");
      expect(list.payload.body).toEqual({
        encoding: "json",
        data: { data: [session("ses_shared1", shared)], cursor: {} },
      });

      // A path written in a prompt is only text: it names no folder the call runs in.
      const prompt = await call("/api/session/ses_shared1/prompt", {
        body: { id: "msg_1", parts: [{ type: "text", text: elsewhere }] },
      });
      expect(prompt.payload.error).toBeNull();

      // A host-wide plugin call runs in the control folder, outside every agent's.
      const info = await call("/api/rpc/opencode-improved/info.get", { body: { input: null } });
      expect(info.payload.error).toBeNull();
      expect(native.seen.some((entry) => entry.path.endsWith("/info.get"))).toBe(true);
    },
    {
      extra: { ses_outside1: session("ses_outside1", elsewhere) },
      bridge: {
        controlFolder: control,
        activationWaitMs: 50,
        rpcMethods: { "info.get": { permissions: ["daemon.read"], folder: "control" } },
      },
    },
  );
});

test("a scope refuses an automation of a folder it hides or doesn't show, named by its id alone", async () => {
  await withBridge(async (bridge, native) => {
    const scoped: OpenCodeScope = {
      hiddenFolders: () => new Set([hidden]),
      visibleFolders: () => new Set([shared]),
    };
    const call = (method: "GET" | "POST" | "DELETE", path: string) =>
      bridge.call(
        OWNER,
        {
          type: "opencode.call.request",
          requestId: method + path,
          method,
          path,
          ...(method === "POST" ? { body: {} } : {}),
        },
        undefined,
        undefined,
        scoped,
      );
    const routes = [
      ["GET", ""],
      ["POST", "/pause"],
      ["POST", "/resume"],
      ["POST", "/run"],
      ["DELETE", ""],
    ] as const;
    for (const id of ["aut_private1", "aut_outside1"]) {
      for (const [method, suffix] of routes) {
        const reply = await call(method, `/api/experimental/automation/${id}${suffix}`);
        expect({ id, method, suffix, code: reply.payload.error?.code }).toEqual({
          id,
          method,
          suffix,
          code: "permission_denied",
        });
      }
    }
    // Only the lookups reached OpenCode: no refused write did.
    const writes = () =>
      native.seen.filter((entry) => entry.method !== "GET" && entry.path.includes("/automation/"));
    expect(writes()).toEqual([]);
    // The agent's own automation runs; an id OpenCode doesn't know gets OpenCode's own 404.
    expect(
      (await call("POST", "/api/experimental/automation/aut_shared1/run")).payload.error,
    ).toBeNull();
    expect(writes().map((entry) => entry.path)).toEqual([
      "/api/experimental/automation/aut_shared1/run",
    ]);
    expect(
      (await call("POST", "/api/experimental/automation/aut_missing1/run")).payload.status,
    ).toBe(404);
  });
});

test("a scope that names the folders it shows gets no events from any other, but its control folder's", async () => {
  const control = join(root, "control-events");
  await withBridge(
    async (bridge, native) => {
      const messages: OpenCodeOutbound[] = [];
      await bridge.handle({
        connectionID: "phone",
        permissions: OWNER,
        scope: { hiddenFolders: () => new Set(), visibleFolders: () => new Set([shared]) },
        message: {
          type: "opencode.events.subscribe.request",
          requestId: "sub",
          discovery: true,
          folders: [],
          sessions: [],
        },
        send: (message) => {
          messages.push(message);
        },
      });
      await waitFor(() => expect(native.connected()).toBe(true));
      await Bun.sleep(50);
      native.emit(
        {
          type: "session.created",
          data: { sessionID: "ses_else2", info: session("ses_else2", elsewhere) },
          location: { directory: elsewhere },
        },
        {
          type: "session.created",
          data: { sessionID: "ses_control1", info: session("ses_control1", control) },
          location: { directory: control },
        },
        {
          type: "session.created",
          data: { sessionID: "ses_shared3", info: session("ses_shared3", shared) },
          location: { directory: shared },
        },
      );
      const events = () =>
        messages.flatMap((message) =>
          message.type === "opencode.event" ? message.payload.events : [],
        );
      await waitFor(() => expect(events().length).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
      await Bun.sleep(50);
      expect(
        events()
          .map((event) => `${event.type} ${sessionIDOf(event)}`)
          .sort(),
      ).toEqual(["session.created ses_control1", "session.created ses_shared3"]);
    },
    { bridge: { controlFolder: control } },
  );
});

test("a scoped subscription gets no event that names only a session in a hidden folder", async () => {
  await withBridge(async (bridge, native) => {
    const hiddenOnly = scope(() => new Set([hidden]));
    // After a list read the bridge knows each session's folder.
    await bridge.call(
      OWNER,
      { type: "opencode.call.request", requestId: "list", method: "GET", path: "/api/session" },
      undefined,
      undefined,
      hiddenOnly,
    );
    const messages: OpenCodeOutbound[] = [];
    await bridge.handle({
      connectionID: "phone",
      permissions: OWNER,
      scope: hiddenOnly,
      message: {
        type: "opencode.events.subscribe.request",
        requestId: "sub",
        discovery: true,
        folders: [],
        sessions: [],
      },
      send: (message) => {
        messages.push(message);
      },
    });
    await waitFor(() => expect(native.connected()).toBe(true));
    await Bun.sleep(50);
    // No `location`: only the session says which folder the event belongs to.
    native.emit(
      { type: "session.created", data: { sessionID: "ses_private1" } },
      { type: "session.created", data: { sessionID: "ses_shared1" } },
    );
    bridge.publish({ type: "extension.changed", data: {} });
    const events = () =>
      messages.flatMap((message) =>
        message.type === "opencode.event" ? message.payload.events : [],
      );
    await waitFor(() => expect(events().length).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
    expect(
      events()
        .map((event) => `${event.type} ${sessionIDOf(event)}`)
        .sort(),
    ).toEqual(["extension.changed ", "session.created ses_shared1"]);
  });
});
