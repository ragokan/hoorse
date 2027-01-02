import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { memoryContext } from "../runtime/fixtures/storage";
import { parse } from "./jsonc";
import { inheritServers, sharedSettings, startSettings } from "./fixtures/service";
import { writeSettings } from "./write";
import { copyPlugin } from "../delegation-catalog/fixtures/plugin-copy";

const settings = sharedSettings();

interface View {
  revision: string;
  mcp: Record<string, { editable: boolean; displayName?: string }>;
}
const stdio = { type: "local", command: ["never-start-this-fixture"], disabled: true };
const remote = { type: "remote", url: "https://example.invalid/mcp", disabled: true };
const declaring = (servers: Record<string, unknown>) => JSON.stringify({ mcp: { servers } });
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const remove = (name: string) => ({ op: "mcp.remove", name });

async function write(
  service: Awaited<ReturnType<typeof settings>>,
  edit: Record<string, string | boolean>,
) {
  const { revision } = await service.call<View>("config.read");
  return service.call("config.write", { expectedRevision: revision, edit });
}

test("removing a reserved-looking server name keeps its neighbours", async () => {
  const source =
    '{"mcp":{"servers":{"__proto__":{"type":"local"},"constructor":{"type":"local"},"Human Name/../草🦊":{"type":"local"}}}}';
  await using service = await settings(source);
  await write(service, remove("__proto__"));
  await write(service, remove("toString"));
  const stored = parse(await Bun.file(service.file).text()).mcp.servers;
  expect(Object.keys(stored)).toEqual(["constructor", "Human Name/../草🦊"]);
  await write(service, remove("constructor"));
  expect(Object.keys(parse(await Bun.file(service.file).text()).mcp.servers)).toEqual([
    "Human Name/../草🦊",
  ]);
}, 30_000);

test("a cancelled config writer leaves the file intact after waiting for another writer", async () => {
  const plugin = await copyPlugin();
  const manifest = path.join(plugin.directory, "package.json");
  await Bun.write(
    manifest,
    JSON.stringify({
      ...JSON.parse(await readFile(manifest, "utf8")),
      exports: "./src/config/fixtures/plugin/index.ts",
    }),
  );
  await Bun.write(
    path.join(plugin.directory, "src/config/fixtures/plugin/index.ts"),
    `
import { Plugin } from "@opencode/plugin";
import { setup } from "../../../index";
import { locked } from "../../../runtime/locks";
import { globalConfigPath } from "../../file";
export default Plugin.define({ id: "opencode-improved", setup(ctx) {
  let abort = new AbortController();
  const release = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let holding;
  const native = ctx.rpc;
  ctx = { ...ctx, rpc: Object.assign((definition) => native(definition), {
    register(definition, handlers) {
      return native.register(definition, { ...handlers, "config.write": (input, call) => {
        entered.resolve();
        return handlers["config.write"](input, { ...call, signal: abort.signal });
      } });
    },
  }) };
  return setup(ctx, { delegation: { tools: [], wrap: (tool) => tool }, rpc: [{
    methods: Object.fromEntries(["hold", "entered", "cancel", "release", "reset"].map((name) => ["test." + name, { input: {}, output: {} }])),
    handlers: {
      "test.hold": async () => {
        const started = Promise.withResolvers();
        holding = locked("config/" + globalConfigPath(), async () => { started.resolve(); await release.promise; });
        await started.promise; return {};
      },
      "test.entered": async () => { await entered.promise; return {}; },
      "test.cancel": async () => { abort.abort(); return {}; },
      "test.release": async () => { release.resolve(); await holding; return {}; },
      "test.reset": async () => { abort = new AbortController(); return {}; },
    },
  }] });
} });`,
  );
  const source = declaring({ tools: stdio });
  const service = await startSettings(source, plugin.directory);
  try {
    const current = await service.call<View>("config.read");
    const input = { expectedRevision: current.revision, edit: remove("tools") };
    await service.call("test.hold");
    const writing = service.call("config.write", input).then(
      () => "committed",
      () => "cancelled",
    );
    await service.call("test.entered");
    await service.call("test.cancel");
    await service.call("test.release");
    expect(await writing).toBe("cancelled");
    expect(await Bun.file(service.file).text()).toBe(source);
    await service.call("test.reset");
    await service.call("config.write", input);
    expect(parse(await Bun.file(service.file).text()).mcp.servers).toEqual({});
  } finally {
    await service.call("test.release").catch(() => {});
    await service.stop();
    await plugin.stop();
  }
}, 30_000);

test("a toggle and a remove keep the rest of the config and the server's other keys", async () => {
  const providers = { fixture: { options: { apiKey: "EDIT_SECRET_provider" } } };
  const server = {
    ...remote,
    headers: { authorization: "EDIT_SECRET_header" },
    pool: true,
    protocol: "auto",
    codemode: false,
  };
  await using service = await settings(
    JSON.stringify({ providers, mcp: { servers: { tools: server, other: stdio } } }, null, 2),
  );
  await write(service, { op: "mcp.set", name: "tools", disabled: false });
  const stored = parse(await Bun.file(service.file).text());
  expect(stored.providers).toEqual(providers);
  expect(stored.mcp.servers.tools).toEqual({ ...server, disabled: false });
  await write(service, remove("tools"));
  const after = parse(await Bun.file(service.file).text());
  expect(after.mcp.servers).toEqual({ other: stdio });
  expect(after.providers).toEqual(providers);
}, 30_000);

test("refused and malformed edits leave the global config unchanged", async () => {
  const source = declaring({ tools: stdio });
  await using service = await settings(source);
  const current = await service.call<View>("config.read");
  const edits: Record<string, string | boolean>[] = [
    { op: "mcp.set", name: "tools", disabled: "no" },
    { op: "mcp.set", name: "absent", disabled: true },
    { op: "mcp.set", name: "toString", disabled: true },
    { op: "mcp.remove", name: "" },
    { op: "agent.set", name: "tools" },
  ];
  for (const edit of edits) {
    await expect(
      service.call("config.write", { expectedRevision: current.revision, edit }),
    ).rejects.toMatchObject({ type: "config.policy", data: { code: "invalid_edit" } });
    expect(await Bun.file(service.file).text()).toBe(source);
  }
  const malformed = '{"mcp": ???';
  await Bun.write(service.file, malformed);
  await expect(
    service.call("config.write", {
      expectedRevision: sha256(malformed),
      edit: remove("tools"),
    }),
  ).rejects.toMatchObject({ type: "config.policy", data: { code: "parse_error" } });
  expect(await Bun.file(service.file).text()).toBe(malformed);
}, 30_000);

test("concurrent writes refuse the stale contender", async () => {
  await using service = await settings(declaring({ left: stdio, right: stdio }));
  const { revision } = await service.call<View>("config.read");
  const results = await Promise.allSettled(
    ["left", "right"].map((name) =>
      service.call("config.write", { expectedRevision: revision, edit: remove(name) }),
    ),
  );
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find((result) => result.status === "rejected")).toMatchObject({
    reason: { type: "config.policy", data: { code: "stale_revision" } },
  });
}, 30_000);

test("a missing global file reads as empty, and removing nothing creates none", async () => {
  await using service = await settings("{}");
  await service.call("config.read");
  await unlink(service.file);
  expect(await service.call("config.read")).toEqual({ revision: "", mcp: {} });
  await write(service, remove("absent"));
  await expect(lstat(service.file)).rejects.toMatchObject({ code: "ENOENT" });
}, 30_000);

test("a symlinked global config is written through the link, and a dangling one stays", async () => {
  const service = await settings("{}");
  const dotfiles = path.join(service.root, "dotfiles");
  const target = path.join(dotfiles, "opencode.jsonc");
  try {
    await mkdir(dotfiles);
    const linked = `{\n  // Dotfiles-owned comment.\n  "mcp": { "servers": { "tools": ${JSON.stringify(remote)} } }\n}\n`;
    await writeFile(target, linked);
    await chmod(target, 0o640);
    await unlink(service.file);
    await symlink(target, service.file);
    await write(service, { op: "mcp.set", name: "tools", disabled: false });
    expect(await readlink(service.file)).toBe(target);
    expect(await Bun.file(target).text()).toBe(
      linked.replace('"disabled":true', '"disabled":false'),
    );
    expect((await stat(target)).mode & 0o777).toBe(0o640);
    await unlink(target);
    expect((await service.call<View>("config.read")).revision).toBe("");
    await write(service, remove("tools"));
    expect(await readlink(service.file)).toBe(target);
    await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(dotfiles, { recursive: true, force: true });
    await service.stop();
  }
}, 30_000);

test("saved MCP display names show on global servers and go with a removed one", async () => {
  const source = declaring({ tools: remote });
  await using service = await startSettings(source);
  await service.call("test.names");
  await inheritServers(service.file, { inherited: remote });
  await service.client.location.reload();
  const named = await service.call<View>("config.read");
  expect(named.mcp.tools?.displayName).toBe("Team tools");
  // A saved name belongs to the global file's server, not to one inherited from elsewhere.
  expect(named.mcp.inherited).toMatchObject({ editable: false });
  expect(named.mcp.inherited?.displayName).toBeUndefined();
  const { revision } = await service.call<View>("config.read");
  await service.call("config.write", { expectedRevision: revision, edit: remove("tools") });
  await Bun.write(service.file, source);
  await service.client.location.reload();
  const restored = await service.call<View>("config.read");
  expect(restored.mcp.tools).toMatchObject({ editable: true });
  expect(restored.mcp.tools?.displayName).toBeUndefined();
}, 30_000);

test("a failed display-name write reports an incomplete save and announces the file change", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mcp-presentation-failure-"));
  const previousConfig = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  const source = declaring({ tools: stdio });
  const file = path.join(root, "opencode/opencode.jsonc");
  await mkdir(path.dirname(file), { recursive: true });
  const base = memoryContext();
  const ctx = {
    ...base,
    storage: {
      ...base.storage,
      get: async () => ({ revision: "saved", labels: { tools: "Team tools" } }),
      set: async () => {
        throw new Error("Fixture metadata write failed");
      },
    },
  };
  try {
    await Bun.write(file, source);
    let notifications = 0;
    await expect(
      writeSettings(ctx, { expectedRevision: sha256(source), edit: remove("tools") }, async () => {
        notifications++;
      }),
    ).rejects.toMatchObject({ code: "config_update_incomplete" });
    expect(notifications).toBe(1);
    expect(parse(await Bun.file(file).text()).mcp.servers).toEqual({});
  } finally {
    if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousConfig;
    await rm(root, { recursive: true, force: true });
  }
});
