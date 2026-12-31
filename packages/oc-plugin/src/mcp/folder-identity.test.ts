import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Location, type Rpc } from "@opencode/plugin";
import type { RpcCallContext } from "@opencode/plugin/promise/rpc";
import { Schema } from "effect";
import { memoryContext } from "../runtime/fixtures/storage.js";
import path from "node:path";
import { startOpenCode } from "../delegation-catalog/test-server";
import { createFolderMcp } from "./register";
import { locked } from "../runtime/locks";
import { isRecord } from "../shared/record";

async function policyFixture() {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "mcp-policy-")));
  const ctx = memoryContext();
  const events: string[] = [];
  let failWrite = false;
  let list = async () => ({ location: { directory }, data: [] });
  const folder = await createFolderMcp({
    ...ctx,
    location: Schema.decodeUnknownSync(Location.Info)({
      directory,
      project: { id: "global", directory, canonical: directory },
    }),
    storage: {
      ...ctx.storage,
      scan: async () => ({ entries: [] }),
      set: async (key, value) => {
        if (failWrite && key.startsWith("mcp.folder/")) throw new Error("fixture write failed");
        await ctx.storage.set(key, value);
      },
      remove: async (key: string) => {
        if (failWrite) throw new Error("fixture write failed");
        await ctx.storage.remove(key);
      },
    },
    mcp: {
      transform: async (apply) => {
        apply({
          list: () => [["fixture", { type: "local", command: ["fixture"], disabled: true }]],
          get: () => undefined,
          set: () => {},
          remove: () => {},
          update: () => {},
        });
        return { dispose: async () => {} };
      },
      list: () => list(),
      reload: async () => {},
    },
  });
  folder.onRegistered({
    dispose: async () => {},
    events: {
      emit: async (name: string) => {
        events.push(name);
      },
    },
  });
  const context: RpcCallContext<Rpc.PortableMethod> = {
    signal: new AbortController().signal,
    error: (...[, message]) => {
      throw new Error(message);
    },
  };
  return {
    directory,
    events,
    get: async () => {
      const answer = await folder.handlers["mcp.folder.get"](null, context);
      if (!isRecord(answer) || typeof answer.revision !== "string")
        throw new Error("Expected the folder's selection");
      return { overrides: answer.overrides, revision: answer.revision };
    },
    mutate: (method: "set" | "reset", revision: string) =>
      folder.handlers[`mcp.folder.${method}`](
        { server: "fixture", enabled: true, expectedRevision: revision },
        context,
      ),
    failWrite: () => {
      failWrite = true;
    },
    holdList: (gate: Promise<void>) => {
      const entered = Promise.withResolvers<void>();
      list = async () => {
        entered.resolve();
        await gate;
        return { location: { directory }, data: [] };
      };
      return entered.promise;
    },
    async close() {
      folder.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

for (const method of ["set", "reset"] as const) {
  test(`${method} waits for the same server's reconnect lock without blocking status`, async () => {
    const fixture = await policyFixture();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held = locked(`mcp.folder:${fixture.directory}:reconnect:fixture`, async () => {
      entered.resolve();
      await release.promise;
    });
    let mutation: Promise<unknown> | undefined;
    try {
      const before = await fixture.get();
      await entered.promise;
      mutation = fixture.mutate(method, before.revision);
      expect(
        await Promise.race([mutation.then(() => "mutated"), Bun.sleep(50).then(() => "waiting")]),
      ).toBe("waiting");
      expect((await fixture.get()).revision).toBe(before.revision);
      release.resolve();
      await mutation;
      expect((await fixture.get()).revision).not.toBe(before.revision);
    } finally {
      release.resolve();
      await held;
      await mutation?.catch(() => {});
      await fixture.close();
    }
  });

  test(`${method} invalidates after a write fails following revision advance`, async () => {
    const fixture = await policyFixture();
    try {
      const before = await fixture.get();
      fixture.failWrite();
      await expect(fixture.mutate(method, before.revision)).rejects.toThrow("fixture write failed");
      expect((await fixture.get()).revision).not.toBe(before.revision);
      expect(fixture.events).toEqual(["mcp.changed"]);
      expect((await fixture.get()).overrides).toEqual({});
    } finally {
      await fixture.close();
    }
  });
}

test("reset reads its response snapshot before invalidating observers", async () => {
  const fixture = await policyFixture();
  const gate = Promise.withResolvers<void>();
  let action: Promise<unknown> | undefined;
  try {
    const before = await fixture.get();
    const reading = fixture.holdList(gate.promise);
    action = fixture.mutate("reset", before.revision);
    await reading;
    // list() enters before changed()'s registration continuation can emit.
    await Bun.sleep(20);
    expect(fixture.events).toEqual([]);
    gate.resolve();
    await action;
    expect(fixture.events).toEqual(["mcp.changed"]);
  } finally {
    gate.resolve();
    await action?.catch(() => {});
    await fixture.close();
  }
});

function fixtureConfig(root: string) {
  return {
    mcp: {
      servers: {
        fixture: {
          type: "local" as const,
          command: [process.execPath, path.resolve(import.meta.dir, "fixtures/stdio.ts")],
          codemode: false,
          environment: { MCP_FIXTURE_LOG: path.join(root, "mcp-starts.jsonl") },
        },
      },
    },
  };
}

async function status(server: Awaited<ReturnType<typeof startOpenCode>>, directory: string) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const catalog = await server.request("/api/mcp", {}, directory);
    const entry = catalog.data.find((item: { name: string }) => item.name === "fixture");
    if (entry && entry.status.status !== "pending") return entry.status.status;
    await Bun.sleep(40);
  }
  throw new Error("MCP fixture did not settle");
}

type Server = Awaited<ReturnType<typeof startOpenCode>>;

async function policy(server: Server, directory = server.directory) {
  const reply = await server.request(
    "/api/rpc/opencode-improved/mcp.folder.get",
    { method: "POST", body: '{"input":null}' },
    directory,
  );
  return reply.output;
}

function update(
  server: Server,
  method: "set" | "reset",
  input: { expectedRevision: string; enabled?: boolean },
  directory = server.directory,
) {
  return server.request(
    `/api/rpc/opencode-improved/mcp.folder.${method}`,
    { method: "POST", body: JSON.stringify({ input: { server: "fixture", ...input } }) },
    directory,
  );
}

async function set(server: Server, directory: string, enabled: boolean) {
  const { revision } = await policy(server, directory);
  return update(server, "set", { enabled, expectedRevision: revision }, directory);
}

test("MCP selections share real folder identity across live and newly loaded symlink aliases", async () => {
  const server = await startOpenCode({ config: fixtureConfig });
  try {
    const alias = path.join(server.root, "alias");
    const late = path.join(server.root, "late-alias");
    const other = path.join(server.root, "other");
    await symlink(server.directory, alias, "dir");
    await symlink(server.directory, late, "dir");
    await mkdir(other);
    expect(await status(server, server.directory)).toBe("connected");
    expect(await status(server, alias)).toBe("connected");
    expect(await status(server, other)).toBe("connected");
    await set(server, server.directory, false);
    expect(await status(server, server.directory)).toBe("disabled");
    expect(await status(server, alias)).toBe("disabled");
    expect(await status(server, late)).toBe("disabled");
    const selection = await policy(server, alias);
    expect(selection.directory).toBe(await realpath(server.directory));
    expect(selection.overrides.fixture).toBe(false);
    expect(selection.servers.fixture).toMatchObject({
      enabled: false,
      source: "folder",
      canSet: true,
      canReset: true,
      canReconnect: false,
    });
    await set(server, late, true);
    expect(await status(server, server.directory)).toBe("connected");
    expect(await status(server, alias)).toBe("connected");
    await set(server, alias, false);
    expect(await status(server, server.directory)).toBe("disabled");
    expect(await status(server, late)).toBe("disabled");
    expect(await status(server, other)).toBe("connected");
    await server.request("/api/location/reload", { method: "POST" });
    expect(await status(server, alias)).toBe("disabled");
    expect(await status(server, server.directory)).toBe("disabled");
    expect(await status(server, other)).toBe("connected");
  } finally {
    await server.stop();
  }
}, 60_000);

test("the control folder and its aliases never start MCP and reject enable overrides", async () => {
  const server = await startOpenCode({ config: fixtureConfig });
  try {
    expect(await status(server, server.directory)).toBe("connected");
    const control = path.join(server.root, "data/opencode-improved/control");
    const alias = path.join(server.root, "control-alias");
    await mkdir(control, { recursive: true });
    await symlink(control, alias, "dir");
    expect(await status(server, control)).toBe("disabled");
    expect(await status(server, alias)).toBe("disabled");
    expect((await policy(server, alias)).servers.fixture).toMatchObject({
      enabled: false,
      source: "control",
      canSet: false,
      canReset: false,
      canReconnect: false,
      reason: "control_folder_refused",
    });
    await expect(set(server, control, true)).rejects.toThrow();
    await expect(set(server, alias, true)).rejects.toThrow();
    await set(server, alias, false);
    await server.request("/api/location/reload", { method: "POST" });
    expect(await status(server, alias)).toBe("disabled");
    expect(await status(server, control)).toBe("disabled");
    const starts = await Bun.file(path.join(server.root, "mcp-starts.jsonl")).text();
    // A global reload can restart the ordinary project; control and its aliases must never start.
    const directories = new Set(
      starts
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).directory),
    );
    expect([...directories]).toEqual([await realpath(server.directory)]);
    expect(await status(server, server.directory)).toBe("connected");
  } finally {
    await server.stop();
  }
}, 60_000);

test("MCP folder inheritance returns to either host default and survives reload", async () => {
  const server = await startOpenCode({ config: fixtureConfig });
  const configPath = path.join(server.root, "config/opencode/opencode.json");
  const reset = async () =>
    update(server, "reset", { expectedRevision: (await policy(server)).revision });
  try {
    expect(await status(server, server.directory)).toBe("connected");
    await set(server, server.directory, false);
    expect(await status(server, server.directory)).toBe("disabled");
    expect((await reset()).output.overrides).toEqual({});
    expect(await status(server, server.directory)).toBe("connected");
    await set(server, server.directory, true);
    const config = await Bun.file(configPath).json();
    config.mcp.servers.fixture.disabled = true;
    await Bun.write(configPath, JSON.stringify(config));
    await server.request("/api/location/reload", { method: "POST" });
    expect(await status(server, server.directory)).toBe("connected");
    expect((await reset()).output.overrides).toEqual({});
    expect(await status(server, server.directory)).toBe("disabled");
    await server.request("/api/location/reload", { method: "POST" });
    expect(await status(server, server.directory)).toBe("disabled");
    expect((await reset()).output.overrides).toEqual({});
    config.mcp.servers.fixture.disabled = false;
    await Bun.write(configPath, JSON.stringify(config));
    await server.request("/api/location/reload", { method: "POST" });
    expect(await status(server, server.directory)).toBe("connected");
  } finally {
    await server.stop();
  }
}, 60_000);

test("folder MCP rejects stale toggle and inheritance across aliases, concurrent writers and reload", async () => {
  const server = await startOpenCode({ config: fixtureConfig });
  const get = (directory?: string) => policy(server, directory);
  try {
    const alias = path.join(server.root, "revision-alias");
    await symlink(server.directory, alias, "dir");
    const initial = await get();
    expect(typeof initial.revision).toBe("string");
    await update(server, "set", { expectedRevision: initial.revision, enabled: true });
    const observed = await get(alias);
    await update(server, "set", { expectedRevision: observed.revision, enabled: false });
    const newer = await get();
    expect(newer.overrides.fixture).toBe(false);
    expect(newer.revision).not.toBe(observed.revision);
    await expect(
      update(server, "reset", { expectedRevision: observed.revision }, alias),
    ).rejects.toThrow("revision_conflict");
    await expect(
      update(server, "set", { expectedRevision: observed.revision, enabled: true }),
    ).rejects.toThrow("revision_conflict");
    expect(await get(alias)).toEqual(newer);
    expect(await status(server, alias)).toBe("disabled");
    const competing = await Promise.allSettled([
      update(server, "reset", { expectedRevision: newer.revision }),
      update(server, "set", { expectedRevision: newer.revision, enabled: true }, alias),
    ]);
    expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(competing.filter((result) => result.status === "rejected")).toHaveLength(1);
    const current = await get();
    expect(current.revision).not.toBe(newer.revision);
    await server.request("/api/location/reload", { method: "POST" });
    const reloaded = await get(alias);
    expect(reloaded.revision).toBe(current.revision);
    expect(reloaded.overrides).toEqual(current.overrides);
    expect(reloaded.servers.fixture.enabled).toBe(current.servers.fixture.enabled);
    await expect(update(server, "reset", { expectedRevision: newer.revision })).rejects.toThrow(
      "revision_conflict",
    );
    const refused = await get();
    expect(refused.revision).toBe(current.revision);
    expect(refused.overrides).toEqual(current.overrides);
    expect(refused.servers.fixture.enabled).toBe(current.servers.fixture.enabled);
  } finally {
    await server.stop();
  }
}, 60_000);
