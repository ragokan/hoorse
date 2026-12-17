import { startFakeModel } from "../../test-utils/opencode-model";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { testOpenCodeVersion } from "../../test-utils/opencode-binary";
import { copyPlugin } from "../delegation-catalog/fixtures/plugin-copy";
import { waitFor } from "../../test-utils/bun";
import { makeClient, NativeTransportError } from "./own-service";
import { createServer } from "node:http";

// What a host's own services listen on: Hoorse's daemon (3737, beta 3738), cc-proxy and OpenCode.
const PRODUCTION_PORTS = [3737, 3738, 6868, 6869, 49374];

test.each(["declared", "streamed", "error"] as const)(
  "own-service bounds %s JSON before decoding",
  async (kind) => {
    const closed = Promise.withResolvers<void>();
    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (kind === "error") response.statusCode = 500;
      if (kind !== "streamed") {
        const body = JSON.stringify({ text: "x".repeat(4096) });
        response.setHeader("content-length", Buffer.byteLength(body));
        response.end(body);
      } else {
        request.on("close", () => closed.resolve());
        response.write('{"text":"' + "x".repeat(4096));
      }
    });
    server.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected private port");
    try {
      const read = makeClient({ url: `http://127.0.0.1:${address.port}` }).request(
        "GET",
        "/api/probe",
        {
          maxResponseBytes: 1024,
          signal: AbortSignal.timeout(1000),
        },
      );
      await expect(read.then(() => "accepted")).rejects.toThrow(
        "Native API response exceeds 1024 bytes",
      );
      if (kind === "streamed") await closed.promise;
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test("host Effect scopes retain process work across Location reload and join explicit shutdown", async () => {
  const started = Promise.withResolvers<void>();
  const canceled = Promise.withResolvers<void>();
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch() {
      started.resolve();
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("held response"));
          },
          cancel() {
            canceled.resolve();
          },
        }),
      );
    },
  });
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  const call = async (method: string) => {
    if (!service) throw new Error("Lifecycle fixture did not start");
    return (
      await service.client.rpc.call({
        rpcID: "effect-lifecycle",
        method,
        input: null,
        location: { directory: service.directory },
      })
    ).output;
  };
  try {
    service = await startOpenCode({
      plugins: [
        {
          package: path.join(import.meta.dir, "fixtures/lifecycle"),
          options: { probeUrl: probe.url.origin },
        },
      ],
    });
    expect(await call("state")).toEqual({
      starts: 1,
      aborted: 0,
      released: 0,
      locations: 0,
      closed: false,
    });
    await started.promise;
    await service.client.location.reload();
    expect(await call("state")).toEqual({
      starts: 1,
      aborted: 0,
      released: 0,
      locations: 1,
      closed: false,
    });
    expect(await call("shutdown")).toEqual({
      failed: true,
      errors: ["Error: Injected process cleanup failure"],
      starts: 1,
      aborted: 1,
      released: 1,
      locations: 1,
      closed: true,
    });
    await canceled.promise;
    expect(await call("late")).toEqual({ refused: true });
  } finally {
    await service?.stop();
    await probe.stop(true);
  }
}, 30_000);

test("failed MCP initialization releases already acquired plugin resources", async () => {
  const plugin = await copyPlugin();
  const marker = path.join(plugin.directory, "released");
  await Bun.write(
    path.join(plugin.directory, "src/index.ts"),
    (await readFile(path.join(plugin.directory, "src/index.ts"), "utf8")).replace(
      'export default Plugin.define({ id: "opencode-improved", setup });',
      `export default Plugin.define({ id: "opencode-improved", async setup(ctx) {
        try {
          await setup({ ...ctx, mcp: { ...ctx.mcp, transform: async () => { throw new Error("MCP initialization failed"); } } }, {
            delegation: { tools: [], wrap: (tool) => tool, close: () => Bun.write(${JSON.stringify(marker)}, "released").then(() => {}) },
          });
          throw new Error("Expected setup failure");
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "MCP initialization failed") throw error;
        }
      } });`,
    ),
  );
  const model = startFakeModel({ turns: [{ text: "Service remains usable" }] });
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    service = await startOpenCode({ plugins: [plugin.directory], config: model.config });
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({
      sessionID: session.id,
      text: "Check failed initialization",
    });
    await service.client.experimental.session.wait({ sessionID: session.id });
    expect((await service.client.session.get({ sessionID: session.id })).outcome).toBe("succeeded");
    expect(await Bun.file(marker).exists()).toBe(true);
  } finally {
    await service?.stop();
    await model.stop();
    await plugin.stop();
  }
}, 30_000);

test("failed Claude hook registration aborts the acquired cc-proxy subscription", async () => {
  const plugin = await copyPlugin();
  const marker = path.join(plugin.directory, "cc-proxy-stopped");
  const events = path.join(plugin.directory, "src/accounts/claude/events.ts");
  // Instrument the real subscription fiber: it records that it ran, and its interruption cleanup
  // takes a moment, so `stopped` is set only if closing the subscription joined that cleanup
  // before setup failed.
  const fiber = "owner.fork(unrefTimers(attempt.pipe(Effect.repeat(reconnect))));";
  const source = await Bun.file(events).text();
  if (!source.includes(fiber)) throw new Error("The subscription fiber moved; update this hook");
  await Bun.write(
    events,
    source.replace(
      fiber,
      `owner.fork(unrefTimers(
        Effect.sync(() => { globalThis.testCcProxyRunning = true; }).pipe(
          Effect.andThen(attempt),
          Effect.repeat(reconnect),
          Effect.onInterrupt(() => Effect.promise(async () => {
            await Bun.sleep(100);
            globalThis.testCcProxyStopped = true;
          })),
        ),
      ));`,
    ),
  );
  const entry = path.join(plugin.directory, "src/index.ts");
  await Bun.write(
    entry,
    (await readFile(entry, "utf8")).replace(
      'export default Plugin.define({ id: "opencode-improved", setup });',
      `export default Plugin.define({ id: "opencode-improved", async setup(ctx) {
      try {
        await setup({ ...ctx,
          session: { ...ctx.session, hook(kind, ...args) {
            if (kind === "title" && args[1]?.providerID === "claude-agent") throw new Error("Claude hook failed");
            return ctx.session.hook(kind, ...args);
          } },
        }, { delegation: { tools: [], wrap: (tool) => tool } });
        throw new Error("Expected setup failure");
      } catch (error) {
        await Bun.write(${JSON.stringify(marker)}, JSON.stringify({ error: String(error), running: globalThis.testCcProxyRunning === true, stopped: globalThis.testCcProxyStopped === true }));
        if (!(error instanceof Error) || error.message !== "Claude hook failed") throw error;
      }
    } });`,
    ),
  );
  const model = startFakeModel({ turns: [{ text: "Service remains usable" }] });
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    service = await startOpenCode({ plugins: [plugin.directory], config: model.config });
    const session = await service.client.session.create({
      location: { directory: service.directory },
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Trigger plugin setup" });
    await service.client.experimental.session.wait({ sessionID: session.id });
    expect(await Bun.file(marker).json()).toEqual({
      error: "Error: Claude hook failed",
      running: true,
      stopped: true,
    });
  } finally {
    await service?.stop();
    await model.stop();
    await plugin.stop();
  }
}, 30_000);

test("peer transport preserves RPC refusals and distinguishes unreadable responses", async () => {
  let status = 200;
  let body = JSON.stringify({ output: { accepted: true } });
  let contentType = "application/json";
  let requested: URL | undefined;
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requested = new URL(request.url);
      paths.push(requested.pathname);
      return new Response(status === 204 ? null : body, {
        status,
        headers: { "content-type": contentType },
      });
    },
  });
  const client = makeClient({ url: `${server.url.origin}/peer` });
  const call = () => client.rpc.call({ rpcID: "opencode-improved", method: "probe", input: {} });
  try {
    expect(await call()).toEqual({ output: { accepted: true } });
    // The readiness wait (src/runtime/activation.ts) comes first, then the RPC.
    expect(paths).toEqual(["/peer/api/plugin", "/peer/api/rpc/opencode-improved/probe"]);
    expect(requested?.pathname).toBe("/peer/api/rpc/opencode-improved/probe");
    const refusal = { _tag: "RpcError", data: { message: "This form is human-only" } };
    body = JSON.stringify(refusal);
    contentType = "application/problem+json";
    for (status of [400, 500]) {
      await expect(call()).rejects.toMatchObject({
        ...refusal,
        name: "RpcError",
        message: refusal.data.message,
      });
    }
    for (const response of [
      { status: 503, body, contentType: "application/json" },
      { status: 202, body: '{"output":{}}', contentType: "application/json" },
      { status: 204, body: "", contentType: "application/json" },
      { status: 400, body: '{"_tag":', contentType: "application/json" },
      { status: 200, body: "not JSON", contentType: "application/json" },
      { status: 200, body: '{"output":{}}', contentType: "text/plain" },
    ]) {
      ({ status, body, contentType } = response);
      await expect(call()).rejects.toBeInstanceOf(NativeTransportError);
    }
  } finally {
    await server.stop(true);
  }
});

test("peer streams reject events beyond the native SDK size limit", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response(
        `data: ${JSON.stringify({ type: "probe", data: { text: "x".repeat(16 * 1024 * 1024) } })}\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const stream = makeClient({ url: server.url.origin }).event.subscribe({})[Symbol.asyncIterator]();
  try {
    await expect(stream.next().then(() => "accepted")).rejects.toBeInstanceOf(NativeTransportError);
  } finally {
    await stream.return?.();
    await server.stop(true);
  }
});

interface ContributedEvent {
  type: string;
  data: unknown;
}

test("runtime locks serialize folders, and the process keeps the latest hundred concurrent problems", async () => {
  const service = await startOpenCode({
    plugins: [path.join(import.meta.dir, "fixtures/probe")],
    // Keep native config replay from adding an unrelated revived-agent problem during writes.
    config: { agents: { general: { disabled: true }, explore: { disabled: true } } },
  });
  try {
    const folders = [service.directory, path.join(service.root, "other")];
    await mkdir(folders[1]);
    const call = async (method: string, input: string | null, index = 0) => {
      const reply = await service.client.rpc.call({
        rpcID: "opencode-improved",
        method,
        input,
        location: { directory: folders[index % 2] },
      });
      return reply.output;
    };
    // Warm both Locations before concurrent writes; each has its own plugin context.
    await call("test.counter", null, 0);
    await call("test.counter", null, 1);
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => call("test.increment", null, index)),
    );
    expect(await call("test.counter", null)).toEqual({ count: 20 });
    await call("test.problem", "old-1");
    await call("test.problem", "old-2");
    const codes = Array.from({ length: 100 }, (_, index) => `new-${index}`);
    await Promise.all(codes.map((code, index) => call("test.problem", code, index)));
    const recent = await call("test.problems", null, 1);
    const problems = (
      recent as {
        problems: { code: string; message: string; directory: string; at: string }[];
      }
    ).problems;
    expect(problems).toHaveLength(100);
    // A failed launch through the harness's Claude stand-in can take one slot in the buffer.
    const explicit = problems.filter(
      ({ code, message }) =>
        code !== "claude.catalog" || !message.includes("reason=native_probe_failed"),
    );
    expect(explicit.length).toBeGreaterThanOrEqual(99);
    const storedCodes = new Set(explicit.map((problem) => problem.code));
    expect(storedCodes.size).toBe(explicit.length);
    for (const problem of explicit) {
      expect(codes).toContain(problem.code);
      expect(problem.message).toBe(`Problem ${problem.code}`);
      expect(folders).toContain(problem.directory);
      expect(Number.isFinite(Date.parse(problem.at))).toBe(true);
    }
  } finally {
    await service.stop();
  }
}, 30_000);

test("own-service discovery reports unavailable and retries the same registration after recovery", async () => {
  const service = await startOpenCode({ plugins: [path.join(import.meta.dir, "fixtures/probe")] });
  let state: "unavailable" | "malformed" | "healthy" = "unavailable";
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (state === "unavailable") return new Response(null, { status: 503 });
      if (state === "malformed") return Response.json(null);
      return fetch(new URL(new URL(request.url).pathname, service.url), request);
    },
  });
  try {
    expect(PRODUCTION_PORTS).not.toContain(proxy.port);
    await register(service, proxy.url.origin);
    const input = {
      rpcID: "opencode-improved",
      method: "test.service",
      input: null,
      location: { directory: service.directory },
    };
    expect((await service.client.rpc.call(input)).output).toEqual({
      version: null,
      error: "service_unavailable",
    });
    state = "malformed";
    expect((await service.client.rpc.call(input)).output).toEqual({
      version: null,
      error: "service_unavailable",
    });
    state = "healthy";
    expect((await service.client.rpc.call(input)).output).toEqual({
      version: testOpenCodeVersion(),
      error: null,
    });
  } finally {
    await proxy.stop(true);
    await service.stop();
  }
}, 30_000);

test("plugin reload uses the updated own-service client implementation", async () => {
  const plugin = await copyPlugin();
  const manifest = path.join(plugin.directory, "package.json");
  const pkg = await Bun.file(manifest).json();
  await Bun.write(
    manifest,
    JSON.stringify({
      ...pkg,
      exports: "./src/runtime/fixtures/probe/index.ts",
    }),
  );
  const service = await startOpenCode({ plugins: [plugin.directory] });
  try {
    await register(service, service.url);
    const input = {
      rpcID: "opencode-improved",
      method: "test.service",
      input: null,
      location: { directory: service.directory },
    };
    expect((await service.client.rpc.call(input)).output).toEqual({
      version: testOpenCodeVersion(),
      error: null,
    });
    const file = path.join(plugin.directory, "src/runtime/own-service.ts");
    const source = await Bun.file(file).text();
    // Change executable client behavior in the copied plugin, then let OpenCode reload it.
    const updated = source.replace(
      'info: (options) => request("GET", "/api/info", options)',
      'info: async (options) => ({ ...await request("GET", "/api/info", options), version: "2.2.7+reloaded" })',
    );
    expect(updated).not.toBe(source);
    await Bun.write(file, updated);
    await plugin.reload();
    await waitFor(
      async () => {
        expect((await service.client.rpc.call(input)).output).toEqual({
          version: "2.2.7+reloaded",
          error: null,
        });
      },
      { timeout: 15_000 },
    );
  } finally {
    await service.stop();
    await plugin.stop();
  }
}, 30_000);

async function register(service: Awaited<ReturnType<typeof startOpenCode>>, url: string) {
  const folder = path.join(service.root, "state/opencode");
  await mkdir(folder, { recursive: true });
  await Bun.write(
    path.join(folder, "service.json"),
    JSON.stringify({
      url,
      pid: service.pid,
      password: service.password,
      version: "2.2.7",
    }),
  );
}

async function pendingFixture(
  options: { folders?: number; sessionsPerFolder?: number; latencyMs?: number } = {},
) {
  const service = await startOpenCode({ plugins: [path.join(import.meta.dir, "fixtures/probe")] });
  const folderCount = options.folders ?? 2;
  const perFolder = options.sessionsPerFolder ?? 12;
  const state = {
    active: 0,
    peak: 0,
    resets: 0,
    unavailable: false,
    /** A Location the registration still lists as live but native no longer has. */
    vanished: undefined as string | undefined,
    /** Location reads, by `<directory>/<permission|form>`. */
    reads: new Map<string, number>(),
    /** Reads of one session's inputs; a snapshot reads its Locations' lists instead. */
    sessionReads: 0,
    native: 0,
  };
  // Sessions `s0..` rotate over the Locations, as the app's catalog does.
  const folders: string[] = [service.directory];
  for (let index = 1; index < folderCount; index++)
    folders.push(path.join(service.root, `folder-${index}`));
  const sessionsOf = (directory: string) =>
    Array.from({ length: folderCount * perFolder }, (_, index) => index)
      .filter((index) => folders[index % folderCount] === directory)
      .map((index) => `s${index}`);
  const proxy = createServer(async (request, response) => {
    const url = new URL(request.url!, service.url);
    state.native++;
    const location = /^\/api\/(permission\/request|form)$/.exec(url.pathname);
    const single = /^\/api\/session\/(s\d+)\/(permission|form)$/.exec(url.pathname);
    if (single) {
      // One session's inputs: a snapshot reads its Locations' lists instead.
      state.sessionReads++;
      await new Promise((resolve) => setTimeout(resolve, options.latencyMs ?? 5));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ data: [{ id: `${single[1]}/${single[2]}`, sessionID: single[1] }] }),
      );
      return;
    }
    if (!location || !folders.includes(url.searchParams.get("location[directory]") ?? "")) {
      const controller = new AbortController();
      response.on("close", () => controller.abort());
      try {
        const result = await fetch(url, {
          headers: request.headers as Record<string, string>,
          signal: controller.signal,
        });
        response.writeHead(result.status, { "content-type": result.headers.get("content-type")! });
        await result.body?.pipeTo(
          new WritableStream({
            write(chunk) {
              response.write(chunk);
            },
            close() {
              response.end();
            },
          }),
          { signal: controller.signal },
        );
      } catch (error) {
        if (!controller.signal.aborted)
          response.destroy(error instanceof Error ? error : undefined);
      }
      return;
    }
    const directory = url.searchParams.get("location[directory]")!;
    const kind = location[1] === "form" ? "form" : "permission";
    const key = `${directory}/${kind}`;
    state.reads.set(key, (state.reads.get(key) ?? 0) + 1);
    if (state.resets > 0 && directory === folders[0] && kind === "permission") {
      state.resets--;
      request.socket.destroy();
      return;
    }
    state.active++;
    state.peak = Math.max(state.peak, state.active);
    await new Promise((resolve) => setTimeout(resolve, options.latencyMs ?? 5));
    state.active--;
    let status = 200;
    if (state.unavailable) status = 503;
    else if (directory === state.vanished) status = 404;
    else if (state.peak > 8) status = 500;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        status === 200
          ? {
              location: { directory },
              data: [
                ...sessionsOf(directory).map((sessionID) => ({
                  id: `${sessionID}/${kind}`,
                  sessionID,
                })),
                // A Location read also answers for sessions nobody asked about, and for global forms.
                { id: `other/${kind}`, sessionID: "other" },
                ...(kind === "form" ? [{ id: `${directory}/global`, sessionID: "global" }] : []),
              ],
            }
          : { _tag: status === 404 ? "LocationNotFoundError" : "ServiceUnavailableError" },
      ),
    );
  });
  try {
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("Missing proxy port");
    await register(service, `http://127.0.0.1:${address.port}`);
    for (const directory of folders.slice(1)) await mkdir(directory);
    for (const directory of folders)
      await service.client.rpc.call({
        rpcID: "opencode-improved",
        method: "test.service",
        input: null,
        location: { directory },
      });
    const sessions = Array.from({ length: folderCount * perFolder }, (_, index) => ({
      id: `s${index}`,
      location: { directory: folders[index % folderCount] },
    }));
    const read = (index = 0, input = sessions) =>
      service.client.rpc
        .call({
          rpcID: "opencode-improved",
          method: "sessions.pending.list",
          input: { sessions: input },
          location: { directory: folders[index % folderCount] },
        })
        .then(
          (reply) =>
            reply.output as {
              permissions: { id: string; sessionID: string }[];
              forms: { id: string; sessionID: string }[];
            },
        );
    return {
      state,
      sessions,
      folders,
      service,
      read,
      async close() {
        proxy.closeAllConnections();
        await new Promise<void>((resolve) => proxy.close(() => resolve()));
        await service.stop();
      },
    };
  } catch (error) {
    proxy.closeAllConnections();
    proxy.close();
    await service.stop();
    throw error;
  }
}

test("pending snapshots read each live Location once for all its sessions, bounded across clients, without booting cold folders", async () => {
  const fixture = await pendingFixture();
  try {
    const sessions = [
      ...fixture.sessions,
      fixture.sessions[0],
      { id: "cold", location: { directory: "/not-a-live-location" } },
    ];
    const snapshots = await Promise.allSettled(
      Array.from({ length: 4 }, (_, index) => fixture.read(index, sessions)),
    );
    expect(fixture.state.peak).toBeLessThanOrEqual(8);
    expect(
      [...fixture.state.reads.keys()].some((key) => key.startsWith("/not-a-live-location")),
    ).toBe(false);
    for (const result of snapshots) {
      expect(result.status).toBe("fulfilled");
      if (result.status !== "fulfilled") throw result.reason;
      const snapshot = result.value;
      // Only what was asked for, in the order it was asked for: not the Location's other sessions
      // and not its global forms.
      expect(snapshot.permissions.map((input) => input.id)).toEqual(
        fixture.sessions.map((session) => `${session.id}/permission`),
      );
      expect(snapshot.forms.map((input) => input.id)).toEqual(
        fixture.sessions.map((session) => `${session.id}/form`),
      );
    }
    // 24 sessions over two Locations is four native reads per client, and none of them per session.
    expect(fixture.state.sessionReads).toBe(0);
    for (const directory of fixture.folders)
      for (const kind of ["permission", "form"])
        expect(fixture.state.reads.get(`${directory}/${kind}`)).toBe(4);
  } finally {
    await fixture.close();
  }
}, 30_000);

test("a pending snapshot of many Locations costs two native reads per Location whatever the session count", async () => {
  const fixture = await pendingFixture({ folders: 6, sessionsPerFolder: 20 });
  try {
    const snapshot = await fixture.read(0);
    expect(snapshot.permissions).toHaveLength(120);
    expect(snapshot.forms).toHaveLength(120);
    expect(fixture.state.sessionReads).toBe(0);
    expect([...fixture.state.reads.values()]).toEqual(Array(12).fill(1));
  } finally {
    await fixture.close();
  }
}, 60_000);

test("a pending snapshot leaves out a session OpenCode just deleted and a Location it no longer has", async () => {
  const fixture = await pendingFixture();
  try {
    const deleted = await fixture.service.client.session.create({
      location: { directory: fixture.service.directory },
    });
    await fixture.service.client.session.remove({ sessionID: deleted.id });
    // The deleted session is in no Location read; the vanished Location answers LocationNotFound.
    fixture.state.vanished = fixture.folders[1];
    const live = fixture.sessions.filter(
      (session) => session.location.directory === fixture.folders[0],
    );
    const snapshot = await fixture.read(0, [
      live[0],
      { id: deleted.id, location: { directory: fixture.service.directory } },
      ...fixture.sessions.filter((session) => session.location.directory === fixture.folders[1]),
      live[1],
    ]);
    expect(snapshot.permissions.map((input) => input.id)).toEqual(
      [live[0], live[1]].map((session) => `${session.id}/permission`),
    );
    expect(snapshot.forms.map((input) => input.id)).toEqual(
      [live[0], live[1]].map((session) => `${session.id}/form`),
    );
  } finally {
    await fixture.close();
  }
}, 30_000);

test("pending reads retry a connection reset once and preserve native failures", async () => {
  const fixture = await pendingFixture();
  const permission = () => fixture.state.reads.get(`${fixture.folders[0]}/permission`);
  const asked = [fixture.sessions[0]];
  try {
    // Bun retries a disconnected GET itself once; exhaust that attempt too.
    fixture.state.resets = 2;
    const snapshot = await fixture.read(0, asked);
    expect(snapshot.permissions).toEqual([{ id: "s0/permission", sessionID: "s0" }]);
    expect(permission()).toBe(3);
    fixture.state.unavailable = true;
    await expect(fixture.read(0, asked)).rejects.toBeDefined();
    expect(permission()).toBe(4);
    fixture.state.unavailable = false;
    fixture.state.resets = Infinity;
    await expect(fixture.read(0, asked)).rejects.toBeDefined();
    expect(permission()).toBeLessThanOrEqual(8);
    fixture.state.resets = 0;
    expect((await fixture.read(0, asked)).permissions).toEqual(snapshot.permissions);
  } finally {
    await fixture.close();
  }
}, 30_000);

test("a pending snapshot still answers for a live Location whose folder was deleted from disk, and for none once it is evicted", async () => {
  const service = await startOpenCode({ plugins: [path.join(import.meta.dir, "fixtures/probe")] });
  const directory = path.join(service.root, "doomed");
  try {
    await register(service, service.url);
    await mkdir(directory);
    const session = await service.client.session.create({
      location: { directory },
      permissions: [{ action: "*", resource: "*", effect: "ask" }],
    });
    const request = await service.client.permission.create({
      sessionID: session.id,
      action: "shell",
      resources: ["echo retained"],
    });
    expect(request.effect).toBe("ask");
    const form = await service.client.session.form.create({
      sessionID: session.id,
      title: "Retained question",
      fields: [{ key: "answer", type: "string" }],
    });
    const snapshot = async () =>
      (
        await service.client.rpc.call({
          rpcID: "opencode-improved",
          method: "sessions.pending.list",
          input: { sessions: [{ id: session.id, location: { directory } }] },
          location: { directory: service.directory },
        })
      ).output as { permissions: { id: string }[]; forms: { id: string }[] };
    await rm(directory, { recursive: true, force: true });
    expect(await snapshot()).toMatchObject({
      permissions: [{ id: request.id }],
      forms: [{ id: form.id }],
    });
    // Once native drops the Location nothing is read: it is no longer live, and a read would boot it.
    await service.client.debug.location.evict({ location: { directory } });
    expect(await snapshot()).toEqual({ permissions: [], forms: [] });
    expect(
      (await service.client.debug.location.list()).map((location) => location.directory),
    ).not.toContain(directory);
  } finally {
    await service.stop();
  }
}, 60_000);

test("two areas register and emit their events through one composed RPC registration", async () => {
  const service = await startOpenCode({ plugins: [path.join(import.meta.dir, "fixtures/events")] });
  const abort = new AbortController();
  const ready = Promise.withResolvers<void>();
  const received: ContributedEvent[] = [];
  const consuming = (async () => {
    for await (const event of service.client.event.subscribe({
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
    })) {
      if (event.type === "server.connected") ready.resolve();
      if (
        event.type === "rpc.opencode-improved.alpha.changed" ||
        event.type === "rpc.opencode-improved.beta.changed"
      )
        received.push({ type: event.type, data: event.data });
    }
  })();
  void consuming.catch(ready.reject);
  try {
    await ready.promise;
    for (const area of ["alpha", "beta"]) {
      const reply = await service.client.rpc.call({
        rpcID: "opencode-improved",
        method: `test.${area}`,
        input: null,
        location: { directory: service.directory },
      });
      expect(reply.output).toEqual({ shared: true });
    }
    await waitFor(() =>
      expect(received).toEqual([
        { type: "rpc.opencode-improved.alpha.changed", data: { area: "alpha" } },
        { type: "rpc.opencode-improved.beta.changed", data: { area: "beta" } },
      ]),
    );
  } finally {
    abort.abort();
    try {
      await consuming;
    } finally {
      await service.stop();
    }
  }
}, 30_000);

test("RPC calls wait for a cold Location's plugins, the server's default Location included", async () => {
  // Setup spans multiple inventory polls; an unrelated partial catalog is not readiness.
  const slow = await mkdtemp(path.join(tmpdir(), "opencode-improved-slow-plugin-"));
  await Bun.write(
    path.join(slow, "server.mjs"),
    `export default { id: "slow", setup: () => new Promise((resolve) => setTimeout(resolve, 5_500)) };\n`,
  );
  const service = await startOpenCode({
    plugins: [path.join(import.meta.dir, "fixtures/events"), pathToFileURL(slow).href],
  });
  try {
    // The client the plugin uses for its own service and for peers, not the harness's.
    const client = makeClient({ url: service.url, password: service.password });
    const cold = path.join(service.root, "cold");
    await mkdir(cold);
    const call = (location?: { directory: string }) =>
      client.rpc.call({ rpcID: "opencode-improved", method: "test.alpha", input: null, location });
    // Both Locations are cold: asked together, each waits out its own 5.5 s setup.
    expect(await Promise.all([call({ directory: cold }), call()])).toEqual([
      { output: { shared: true } },
      { output: { shared: true } },
    ]);
  } finally {
    await service.stop();
    await rm(slow, { recursive: true, force: true });
  }
}, 60_000);
