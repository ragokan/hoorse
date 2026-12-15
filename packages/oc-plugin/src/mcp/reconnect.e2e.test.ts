import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { startOpenCode } from "../delegation-catalog/test-server";
import { eventually, requests } from "../../test-utils/fixtures";
import { startFakeModel } from "../../test-utils/opencode-model";

test("failed reconnect emits a folder invalidation for observers", async () => {
  const endpoint = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const url = endpoint.url.toString();
  await endpoint.stop(true);
  const server = await startOpenCode({
    managed: true,
    config: { mcp: { servers: { closed: { type: "remote", url, oauth: false } } } },
  });
  const api = requests(server);
  const abort = new AbortController();
  const ready = Promise.withResolvers<void>();
  const changes: string[] = [];
  const consuming = (async () => {
    for await (const event of server.client.event.subscribe({ signal: abort.signal })) {
      if (event.type === "server.connected") ready.resolve();
      if (event.type === "rpc.opencode-improved.mcp.changed")
        changes.push(event.location?.directory ?? "");
    }
  })().catch((error) => {
    if (!abort.signal.aborted) throw error;
  });
  try {
    await ready.promise;
    await api.rpc(server.directory, "mcp.folder.get", null);
    await expect(
      api.rpc(server.directory, "mcp.folder.reconnect", { server: "closed" }),
    ).rejects.toThrow("reconnect_failed");
    await eventually(async () => {
      expect(changes).toEqual([server.directory]);
    });
  } finally {
    abort.abort();
    await consuming;
    await server.stop();
  }
}, 20_000);

test("native MCP watch wakes a session without another prompt or a plugin poller", async () => {
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          {
            name: "execute",
            args: {
              code: `return await tools.automation.create({
                name: "Watch the fixture job",
                trigger: { type: "event", server: "events", event: "job.finished" },
                action: { type: "prompt", prompt: "Report the fixture job result." }
              });`,
            },
          },
        ],
      },
      { text: "Watcher is ready" },
      { text: "Event received" },
    ],
  });
  const server = await startOpenCode({
    managed: true,
    config: {
      ...model.config,
      mcp: {
        servers: {
          events: {
            type: "local",
            command: [process.execPath, path.resolve(import.meta.dir, "fixtures/stdio.ts")],
            environment: { MCP_FIXTURE_EVENTS: "1", MCP_FIXTURE_PROTOCOL: "2026-07-28" },
          },
        },
      },
    },
  });
  try {
    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    await server.client.session.prompt({ sessionID: session.id, text: "Watch the fixture job" });
    await eventually(async () => {
      const context = await server.client.session.context({ sessionID: session.id });
      expect(JSON.stringify(context)).toContain('"automation":{"id":"aut_');
      expect(JSON.stringify(context)).toContain("fixture-event");
    });
  } finally {
    await server.stop();
    await model.stop();
  }
}, 30_000);

test("stalled enable/reconnect keeps status readable; a real peer toggle completes during reconnect", async () => {
  let entered = Promise.withResolvers<void>();
  let release = Promise.withResolvers<void>();
  const endpoint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json();
      if (message.method === "initialize") {
        entered.resolve();
        await release.promise;
      }
      if (message.id === undefined) return new Response(null, { status: 202 });
      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        result:
          message.method === "initialize"
            ? {
                protocolVersion: "2025-11-25",
                capabilities: {},
                serverInfo: { name: "held", version: "1" },
              }
            : {},
      });
    },
  });
  const server = await startOpenCode({
    managed: true,
    config: {
      mcp: {
        timeout: { startup: 5_000 },
        servers: {
          held: { type: "remote", url: endpoint.url.toString(), oauth: false, disabled: true },
          peer: {
            type: "local",
            command: [process.execPath, path.resolve(import.meta.dir, "fixtures/stdio.ts")],
            disabled: true,
          },
        },
      },
    },
  });
  const api = requests(server);
  const get = () => api.rpc(server.directory, "mcp.folder.get", null);
  let action: Promise<unknown> | undefined;
  try {
    const policy = await get();
    action = api.rpc(server.directory, "mcp.folder.set", {
      server: "held",
      enabled: true,
      expectedRevision: policy.revision,
    });
    await entered.promise;
    const duringEnable = await Promise.race([
      get(),
      Bun.sleep(500).then(() => {
        throw new Error("folder status waited on MCP enable");
      }),
    ]);
    expect(duringEnable.servers.held.enabled).toBe(true);
    release.resolve();
    await action;
    entered = Promise.withResolvers<void>();
    release = Promise.withResolvers<void>();
    action = api.rpc(server.directory, "mcp.folder.reconnect", { server: "held" });
    await entered.promise;
    const duringReconnect = await Promise.race([
      get(),
      Bun.sleep(500).then(() => {
        throw new Error("folder status waited on MCP reconnect");
      }),
    ]);
    await Promise.race([
      api.rpc(server.directory, "mcp.folder.set", {
        server: "peer",
        enabled: true,
        expectedRevision: duringReconnect.revision,
      }),
      Bun.sleep(500).then(() => {
        throw new Error("another server waited on MCP reconnect");
      }),
    ]);
    expect((await get()).servers.peer.connection.status).toBe("connected");
    release.resolve();
    await action;
  } finally {
    release.resolve();
    await action?.catch(() => {});
    await server.stop();
    await endpoint.stop(true);
  }
}, 20_000);

test("MCP reconnect restarts only its enabled server and refuses disabled/control folders", async () => {
  const server = await startOpenCode({
    config: (root) => ({
      mcp: {
        servers: {
          fixture: {
            type: "local",
            command: [process.execPath, path.resolve(import.meta.dir, "fixtures/stdio.ts")],
            codemode: false,
            environment: { MCP_FIXTURE_LOG: path.join(root, "reconnect.jsonl") },
          },
          peer: {
            type: "local",
            command: [process.execPath, path.resolve(import.meta.dir, "fixtures/stdio.ts")],
            codemode: false,
            environment: { MCP_FIXTURE_LOG: path.join(root, "peer.jsonl") },
          },
        },
      },
    }),
  });
  const api = requests(server);
  async function rpc(method: string, input: unknown, folder = server.directory) {
    return { output: await api.rpc(folder, method, input) };
  }
  async function starts(name: string) {
    return (await Bun.file(path.join(server.root, name)).text()).trim().split("\n").length;
  }
  try {
    await api.json("/api/mcp", server.directory);
    await eventually(async () => {
      expect(await starts("reconnect.jsonl")).toBe(1);
      expect(await starts("peer.jsonl")).toBe(1);
    });
    expect((await rpc("mcp.folder.reconnect", { server: "fixture" })).output).toEqual({});
    await eventually(async () => {
      expect(await starts("reconnect.jsonl")).toBe(2);
    });
    expect(await starts("peer.jsonl")).toBe(1);
    await rpc("mcp.folder.set", {
      server: "fixture",
      enabled: false,
      expectedRevision: (await rpc("mcp.folder.get", null)).output.revision,
    });
    await expect(rpc("mcp.folder.reconnect", { server: "fixture" })).rejects.toThrow(
      "server_disabled",
    );
    expect(await starts("reconnect.jsonl")).toBe(2);
    const control = path.join(server.root, "data/opencode-improved/control");
    await mkdir(control, { recursive: true });
    await expect(rpc("mcp.folder.reconnect", { server: "fixture" }, control)).rejects.toThrow(
      "control_folder_refused",
    );
    expect(await starts("reconnect.jsonl")).toBe(2);
  } finally {
    await server.stop();
  }
}, 35000);

for (const { pool, modern } of [
  { pool: false, modern: true },
  { pool: true, modern: true },
  { pool: true, modern: false },
])
  test(`MCP pool=${pool}, modern=${modern} preserves folder overrides and reconnect ownership`, async () => {
    const shared = pool && modern;
    const probe = pool && !modern ? 1 : 0;
    const server = await startOpenCode({
      config: (root) => ({
        mcp: {
          servers: {
            fixture: {
              type: "local",
              command: [process.execPath, path.resolve(import.meta.dir, "fixtures/stdio.ts")],
              cwd: root,
              pool,
              protocol: "auto",
              codemode: false,
              environment: {
                MCP_FIXTURE_LOG: path.join(root, "pooled.jsonl"),
                MCP_FIXTURE_PROTOCOL: modern ? "2026-07-28" : "2024-11-05",
              },
            },
          },
        },
      }),
    });
    const api = requests(server);
    const other = path.join(server.root, "other");
    const control = path.join(server.root, "data/opencode-improved/control");
    await mkdir(other);
    await mkdir(control, { recursive: true });
    async function status(folder: string, expected: string) {
      await eventually(async () => {
        const catalog = await api.json("/api/mcp", folder);
        expect(
          catalog.data.find((entry: { name: string }) => entry.name === "fixture").status,
        ).toEqual({ status: expected });
      });
    }
    async function starts(expected: number) {
      await eventually(async () => {
        const log = await Bun.file(path.join(server.root, "pooled.jsonl")).text();
        expect(log.trim().split("\n")).toHaveLength(expected);
      });
    }
    try {
      await status(server.directory, "connected");
      await status(other, "connected");
      await starts(shared ? 1 : 2 + probe);
      await api.rpc(server.directory, "mcp.folder.reconnect", { server: "fixture" });
      await status(server.directory, "connected");
      await starts(shared ? 1 : 3 + probe);
      await api.rpc(server.directory, "mcp.folder.set", {
        server: "fixture",
        enabled: false,
        expectedRevision: (await api.rpc(server.directory, "mcp.folder.get", null)).revision,
      });
      await status(server.directory, "disabled");
      await status(other, "connected");
      await expect(
        api.rpc(server.directory, "mcp.folder.reconnect", { server: "fixture" }),
      ).rejects.toThrow("server_disabled");
      await status(control, "disabled");
      await expect(
        api.rpc(control, "mcp.folder.set", {
          server: "fixture",
          enabled: true,
          expectedRevision: (await api.rpc(control, "mcp.folder.get", null)).revision,
        }),
      ).rejects.toThrow("control_folder_refused");
      await api.rpc(other, "mcp.folder.reconnect", { server: "fixture" });
      await status(other, "connected");
      await starts(shared ? 2 : 4 + probe);
      await api.rpc(server.directory, "mcp.folder.set", {
        server: "fixture",
        enabled: true,
        expectedRevision: (await api.rpc(server.directory, "mcp.folder.get", null)).revision,
      });
      await status(server.directory, "connected");
      await starts(shared ? 2 : 5 + probe);
    } finally {
      await server.stop();
    }
  }, 35_000);
