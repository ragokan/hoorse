import { expect, test } from "bun:test";
import type { JsonValue } from "@opencode/client";
import { memoryContext } from "../runtime/fixtures/storage";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { startFakeModel } from "../../test-utils/opencode-model";
import { parse } from "./jsonc";
import { sharedSettings, startSettings } from "./fixtures/service";
import { writeSettings } from "./write";
import { copyPlugin } from "../delegation-catalog/fixtures/plugin-copy";

const settings = sharedSettings();

test("an unsupported reserved Agent name refuses the whole edit before writing", async () => {
  const source = '{"agents":{"worker":{"description":"before"}}}';
  await using service = await settings(source);
  const current = await service.call<{ revision: string }>("config.read");
  await expect(
    service.call("config.write", {
      expectedRevision: current.revision,
      edits: [
        { op: "agent.set", id: "worker", agent: { description: "must not be saved" } },
        {
          op: "agent.set",
          id: "__proto__",
          agent: { description: "reserved", mode: "subagent" },
        },
      ],
    }),
  ).rejects.toMatchObject({
    type: "config.policy",
    data: { code: "unsupported_agent_name" },
    message: 'OpenCode cannot save the Agent name "__proto__". Choose another name.',
  });
  expect(await Bun.file(service.file).text()).toBe(source);
  expect((await service.call<{ revision: string }>("config.read")).revision).toBe(current.revision);
}, 30_000);

test("removing an existing reserved Agent key preserves legitimate neighboring keys", async () => {
  const source =
    '{"agents":{"__proto__":{"description":"old"},"constructor":{"description":"keep"},"Human Name/../草🦊":{"description":"also keep"}}}';
  await using service = await settings(source);
  const current = await service.call<{ revision: string }>("config.read");
  await service.call("config.write", {
    expectedRevision: current.revision,
    edits: [{ op: "agent.remove", id: "__proto__" }],
  });
  const stored = await Bun.file(service.file).json();
  expect(Object.hasOwn(stored.agents, "__proto__")).toBe(false);
  expect(stored.agents.constructor).toEqual({ description: "keep" });
  expect(stored.agents["Human Name/../草🦊"]).toEqual({ description: "also keep" });
}, 30_000);

test("legitimate reserved-looking and human Agent names survive fresh native catalog loading", async () => {
  const names = ["constructor", "Human Name/../草🦊"];
  const service = await settings("{}");
  let stored = "";
  try {
    const current = await service.call<{ revision: string }>("config.read");
    await service.call("config.write", {
      expectedRevision: current.revision,
      edits: names.map((id) => ({
        op: "agent.set",
        id,
        agent: { description: "literal name", mode: "subagent" },
      })),
    });
    stored = await Bun.file(service.file).text();
    const saved = JSON.parse(stored);
    for (const id of names) expect(Object.hasOwn(saved.agents, id)).toBe(true);
  } finally {
    await service.stop();
  }
  const fresh = await startSettings(stored);
  try {
    const catalog = await fresh.call<{ data: { id: string; description?: string }[] }>(
      "catalog.agent.list",
    );
    const config = await fresh.call<{
      agents: Record<string, { value: { description?: string } }>;
    }>("config.read");
    for (const id of names) {
      expect(catalog.data.find((agent) => agent.id === id)?.description).toBe("literal name");
      expect(Object.hasOwn(config.agents, id)).toBe(true);
      expect(config.agents[id]?.value.description).toBe("literal name");
    }
  } finally {
    await fresh.stop();
  }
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
  const model = startFakeModel({ turns: [], scripts: { alternate: [] } });
  const source = JSON.stringify(model.config);
  const service = await startSettings(source, plugin.directory);
  try {
    const current = await service.call<{ revision: string }>("config.read");
    const input = {
      expectedRevision: current.revision,
      edits: [{ op: "model.set", value: "hoorse-test/alternate" }],
    };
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
    expect(parse(await Bun.file(service.file).text()).model).toBe("hoorse-test/alternate");
  } finally {
    await service.call("test.release").catch(() => {});
    await service.stop();
    await model.stop();
    await plugin.stop();
  }
}, 30_000);

test("model, default Agent and MCP edits round-trip while protected config stays intact", async () => {
  const model = startFakeModel({ turns: [], scripts: { alternate: [] } });
  const source = JSON.stringify(
    {
      ...model.config,
      agents: { worker: { description: "worker", mode: "subagent" } },
      mcp: {
        servers: {
          local: {
            type: "local",
            command: ["never-start-this-fixture"],
            environment: { TOKEN: "EDIT_SECRET_original" },
            disabled: true,
            pool: true,
            protocol: "auto",
            codemode: false,
          },
        },
      },
    },
    null,
    2,
  );
  const service = await settings(source);
  try {
    const current = await service.call<{ revision: string }>("config.read");
    const result = await service.call<{ revision: string; applied: "live" | "next_load" }>(
      "config.write",
      {
        expectedRevision: current.revision,
        edits: [
          { op: "model.set", value: "hoorse-test/alternate" },
          { op: "default_agent.set", value: "plan" },
          {
            op: "mcp.set",
            name: "local",
            server: {
              type: "local",
              command: ["never-start-this-fixture"],
              environment: { TOKEN: { keep: true }, NEW: { value: "EDIT_SECRET_added" } },
              disabled: true,
            },
          },
        ],
      },
    );
    const stored = parse(await Bun.file(service.file).text());
    expect(stored.providers).toEqual(model.config.providers);
    expect(stored.mcp.servers.local).toMatchObject({
      pool: true,
      protocol: "auto",
      codemode: false,
    });
    expect(stored.mcp.servers.local.environment).toEqual({
      TOKEN: "EDIT_SECRET_original",
      NEW: "EDIT_SECRET_added",
    });
    const view = await service.call("config.read");
    expect(JSON.stringify(view)).not.toContain("EDIT_SECRET_");
    expect(view).toEqual(
      expect.objectContaining({
        model: expect.objectContaining({ value: "hoorse-test/alternate" }),
        defaultAgent: expect.objectContaining({ value: "plan" }),
      }),
    );
    const catalog = await service.call<{ data: { id: string } | null }>("catalog.model.default");
    expect(result.applied).toBe(catalog.data?.id === "alternate" ? "live" : "next_load");
    await service.call("config.write", {
      expectedRevision: result.revision,
      edits: [
        { op: "agent.remove", id: "worker" },
        { op: "mcp.remove", name: "local" },
        { op: "model.set", value: null },
        { op: "default_agent.set", value: null },
      ],
    });
    const after = parse(await Bun.file(service.file).text());
    expect(after.agents.worker).toBeUndefined();
    expect(after.mcp.servers.local).toBeUndefined();
    expect(after.model).toBeUndefined();
    expect(after.default_agent).toBeUndefined();
    expect(after.providers).toEqual(model.config.providers);
    expect(model.requests).toHaveLength(0);
  } finally {
    await service.stop();
    await model.stop();
  }
}, 30_000);

test("invalid typed edits leave the global config unchanged", async () => {
  const source = JSON.stringify({ agents: { worker: { description: "before" } } });
  await using service = await settings(source);
  const current = await service.call<{ revision: string }>("config.read");
  const edits: NonNullable<Parameters<typeof service.call>[1]>[] = [
    { op: "agent.set", id: "worker", agent: { mode: ["primary"] } },
    {
      op: "agent.set",
      id: "worker",
      agent: { permissions: [{ action: "*", resource: "*", effect: ["allow"] }] },
    },
    {
      op: "agent.set",
      id: "worker",
      agent: { model: { providerID: "test", model: "fixture", variant: 1 } },
    },
    { op: "model.set", value: { providerID: "test", model: "fixture" } },
  ];
  for (const edit of edits) {
    const error = await service
      .call("config.write", { expectedRevision: current.revision, edits: [edit] })
      .catch((cause: unknown) => cause);
    expect(error).toEqual(
      expect.objectContaining({ type: "config.policy", data: { code: "invalid_edit" } }),
    );
    expect(await Bun.file(service.file).text()).toBe(source);
  }
}, 30_000);

test("agent.remove reports whether the following native catalog has removed it", async () => {
  await using service = await settings('{"agents":{"worker":{"description":"before"}}}');
  const current = await service.call<{ revision: string }>("config.read");
  const result = await service.call<{ applied: string }>("config.write", {
    expectedRevision: current.revision,
    edits: [{ op: "agent.remove", id: "worker" }],
  });
  const following = await service.call<{ data: { id: string }[] }>("catalog.agent.list");
  expect(result.applied).toBe(
    following.data.some((agent) => agent.id === "worker") ? "next_load" : "live",
  );
}, 30_000);

test("removing an explore override is live when the built-in agent is restored", async () => {
  const description = "Global explore override";
  await using service = await settings(JSON.stringify({ agents: { explore: { description } } }));
  const explore = async () =>
    (
      await service.call<{ data: { id: string; description?: string }[] }>("catalog.agent.list")
    ).data.find((agent) => agent.id === "explore");
  expect(await explore()).toMatchObject({ description });
  const { revision } = await service.call<{ revision: string }>("config.read");
  const result = await service.call("config.write", {
    expectedRevision: revision,
    edits: [{ op: "agent.remove", id: "explore" }],
  });
  // The built-in agent is back with native's own description, whatever its wording.
  const restored = await explore();
  expect(restored?.description).toBeString();
  expect(restored?.description).not.toBe(description);
  expect(result).toMatchObject({ applied: "live" });
}, 30_000);

test("removing a global override preserves an agent defined in Markdown", async () => {
  const description = "Global worker override";
  await using service = await settings(JSON.stringify({ agents: { worker: { description } } }));
  const directory = path.join(path.dirname(service.file), "agents");
  await mkdir(directory, { recursive: true });
  await Bun.write(
    path.join(directory, "worker.md"),
    "---\nmode: subagent\n---\nMarkdown instructions.",
  );
  const worker = async () =>
    (await service.client.agent.list({ location: { directory: service.control } })).data.find(
      (agent) => agent.id === "worker",
    );
  // Prime this Location through a readiness-aware RPC before examining the native catalog.
  const { revision } = await service.call<{ revision: string }>("config.read");
  expect(await worker()).toMatchObject({ description, system: "Markdown instructions." });
  expect(
    await service.call("config.write", {
      expectedRevision: revision,
      edits: [{ op: "agent.remove", id: "worker" }],
    }),
  ).toMatchObject({ applied: "live" });
  const restored = await worker();
  expect(restored).toMatchObject({ id: "worker", system: "Markdown instructions." });
  expect(restored?.description).toBeUndefined();
}, 30_000);

test("a missing global JSONC file has an empty revision and accepts no-op clears", async () => {
  await using service = await settings("{}");
  await service.call("config.read");
  await unlink(service.file);
  expect(await service.call("config.read")).toEqual(expect.objectContaining({ revision: "" }));
  const result = await service.call<{ revision: string }>("config.write", {
    expectedRevision: "",
    edits: [
      { op: "model.set", value: null },
      { op: "default_agent.set", value: null },
      { op: "agent.remove", id: "absent" },
      { op: "mcp.remove", name: "absent" },
    ],
  });
  expect((await stat(service.file)).mode & 0o777).toBe(0o600);
  expect(result.revision).toBe(
    createHash("sha256")
      .update(await readFile(service.file))
      .digest("hex"),
  );
}, 30_000);

test("a dangling global config symlink refuses edits until its target is restored", async () => {
  const service = await settings("{}");
  const dotfiles = path.join(service.root, "dotfiles");
  const target = path.join(dotfiles, "opencode.jsonc");
  try {
    await mkdir(dotfiles);
    await unlink(service.file);
    await symlink(target, service.file);
    const before = await service.call<{ revision: string }>("config.read");
    expect(before.revision).toBe("");
    expect((await lstat(service.file)).isSymbolicLink()).toBe(true);
    const entries = (await readdir(path.dirname(service.file))).sort();
    await expect(
      service.call("config.write", {
        expectedRevision: before.revision,
        edits: [{ op: "agent.set", id: "worker", agent: { description: "new agent" } }],
      }),
    ).rejects.toMatchObject({
      type: "config.policy",
      message: "Global config symlink target is missing. Restore it before saving Settings.",
      data: { code: "dangling_symlink" },
    });
    expect((await lstat(service.file)).isSymbolicLink()).toBe(true);
    expect(await readlink(service.file)).toBe(target);
    await expect(lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(dotfiles)).toEqual([]);
    expect((await readdir(path.dirname(service.file))).sort()).toEqual(entries);
    expect(await service.call("config.read")).toEqual(expect.objectContaining({ revision: "" }));

    const restored =
      '{\n  // Dotfiles-owned comment.\n  "agents": { "worker": { "description": "before" } }\n}\n';
    await writeFile(target, restored, { mode: 0o640 });
    await chmod(target, 0o640);
    const current = await service.call<{ revision: string }>("config.read");
    await service.call("config.write", {
      expectedRevision: current.revision,
      edits: [{ op: "agent.set", id: "worker", agent: { description: "after" } }],
    });
    expect((await lstat(service.file)).isSymbolicLink()).toBe(true);
    expect(await readlink(service.file)).toBe(target);
    expect(await Bun.file(target).text()).toBe(restored.replace('"before"', '"after"'));
    expect((await stat(target)).mode & 0o777).toBe(0o640);
    expect((await readdir(dotfiles)).sort()).toEqual(["opencode.jsonc"]);
  } finally {
    await rm(dotfiles, { recursive: true, force: true });
    await service.stop();
  }
}, 30_000);

test("concurrent global writes refuse the stale contender and malformed files refuse edits", async () => {
  await using service = await settings('{"agents":{"worker":{"description":"before"}}}');
  const current = await service.call<{ revision: string }>("config.read");
  const results = await Promise.allSettled(
    ["left", "right"].map((description) =>
      service.call("config.write", {
        expectedRevision: current.revision,
        edits: [{ op: "agent.set", id: "worker", agent: { description } }],
      }),
    ),
  );
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find((result) => result.status === "rejected")).toEqual(
    expect.objectContaining({
      reason: expect.objectContaining({
        type: "config.policy",
        data: { code: "stale_revision" },
      }),
    }),
  );
  const valid = await service.call<{ revision: string }>("config.read");
  await expect(
    service.call("config.write", {
      expectedRevision: valid.revision,
      edits: [
        {
          op: "agent.set",
          id: "worker",
          agent: { request: { headers: { authorization: "disallowed" } } },
        },
      ],
    }),
  ).rejects.toMatchObject({ type: "config.policy", data: { code: "invalid_edit" } });
  const malformed = '{"agents": ???';
  await Bun.write(service.file, malformed);
  await expect(
    service.call("config.write", {
      expectedRevision: createHash("sha256").update(malformed).digest("hex"),
      edits: [],
    }),
  ).rejects.toMatchObject({ type: "config.policy", data: { code: "parse_error" } });
  expect(await Bun.file(service.file).text()).toBe(malformed);
}, 30_000);

test("MCP display names persist outside native config and share its stale-write guard", async () => {
  const source =
    '{"mcp":{"servers":{"tools":{"type":"remote","url":"https://example.invalid/mcp","disabled":true}}}}';
  const service = await startSettings(source);
  interface ConfigView {
    revision: string;
    mcp: Record<string, { displayName?: string; value: Record<string, unknown> }>;
  }
  const read = () => service.call<ConfigView>("config.read");
  const rename = (expectedRevision: string, displayName: string) =>
    service.call<{ revision: string }>("config.write", {
      expectedRevision,
      edits: [
        {
          op: "mcp.set",
          name: "tools",
          displayName,
          server: { type: "remote", url: { keep: true } },
        },
      ],
    });
  try {
    const initial = await read();
    const saved = await rename(initial.revision, "Team tools");
    const named = await read();
    expect(named.mcp.tools?.displayName).toBe("Team tools");
    expect(named.mcp.tools?.value).not.toHaveProperty("displayName");
    expect(await Bun.file(service.file).text()).toBe(source);
    expect(named.revision).toBe(saved.revision);
    expect(named.revision).not.toBe(initial.revision);
    const contenders = await Promise.allSettled([
      rename(named.revision, "First client"),
      rename(named.revision, "Second client"),
    ]);
    expect(contenders.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(contenders.find((result) => result.status === "rejected")).toMatchObject({
      reason: { type: "config.policy", data: { code: "stale_revision" } },
    });
    const latest = await read();
    const reloaded = await fetch(
      `${service.url}/api/location/reload?location[directory]=${encodeURIComponent(service.control)}`,
      {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`,
        },
      },
    );
    expect(reloaded.ok).toBe(true);
    expect((await read()).mcp.tools?.displayName).toBe(latest.mcp.tools?.displayName);
    await service.call("config.write", {
      expectedRevision: latest.revision,
      edits: [{ op: "mcp.remove", name: "tools" }],
    });
    const removed = await read();
    await service.call("config.write", {
      expectedRevision: removed.revision,
      edits: [
        {
          op: "mcp.set",
          name: "tools",
          server: { type: "remote", url: "https://example.invalid/recreated", disabled: true },
        },
      ],
    });
    expect((await read()).mcp.tools?.displayName).toBeUndefined();
  } finally {
    await service.stop();
  }
}, 30_000);

test("a failed MCP metadata write reports an incomplete save and invalidates either persisted outcome", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mcp-presentation-failure-"));
  const previousConfig = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  const source =
    '{"mcp":{"servers":{"tools":{"type":"local","command":["before"],"disabled":true}}}}';
  const file = path.join(root, "opencode/opencode.jsonc");
  await mkdir(path.dirname(file), { recursive: true });
  const base = memoryContext();
  const ctx = {
    ...base,
    storage: {
      ...base.storage,
      get: async () => undefined,
      set: async () => {
        throw new Error("Fixture metadata write failed");
      },
    },
  };
  try {
    for (const command of ["before", "after"]) {
      await Bun.write(file, source);
      let notifications = 0;
      await expect(
        writeSettings(
          ctx,
          {
            expectedRevision: createHash("sha256").update(source).digest("hex"),
            edits: [
              {
                op: "mcp.set",
                name: "tools",
                displayName: "Team tools",
                server: { type: "local", command: [command] },
              },
            ],
          },
          async () => {
            notifications++;
          },
        ),
      ).rejects.toMatchObject({ code: "config_update_incomplete" });
      expect(notifications).toBe(1);
      const saved: { mcp: { servers: { tools: { command: string[] } } } } = parse(
        await Bun.file(file).text(),
      );
      expect(saved.mcp.servers.tools.command).toEqual([command]);
    }
  } finally {
    if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousConfig;
    await rm(root, { recursive: true, force: true });
  }
});

test("MCP default and secret edits preserve saved remote URLs", async () => {
  const url = "https://user:URL_SECRET@example.invalid/mcp?token=QUERY_SECRET";
  await using service = await settings(
    JSON.stringify({
      mcp: {
        servers: {
          remote: {
            type: "remote",
            url,
            headers: { authorization: "HEADER_SECRET", retained: "KEEP_SECRET" },
            disabled: true,
          },
          local: {
            type: "local",
            command: ["never-start-this-fixture"],
            environment: { TOKEN: "ENV_SECRET" },
            disabled: true,
          },
        },
      },
    }),
  );
  const current = await service.call<{ revision: string }>("config.read");
  const saved = await service.call<{ revision: string }>("config.write", {
    expectedRevision: current.revision,
    edits: [
      {
        op: "mcp.set",
        name: "remote",
        server: {
          type: "remote",
          url: { keep: true },
          disabled: false,
          headers: { authorization: { remove: true } },
        },
      },
      {
        op: "mcp.set",
        name: "local",
        server: {
          type: "local",
          command: ["never-start-this-fixture"],
          environment: { TOKEN: { remove: true } },
        },
      },
    ],
  });
  const stored = parse(await Bun.file(service.file).text());
  expect(stored.mcp.servers.remote).toEqual({
    type: "remote",
    url,
    headers: { retained: "KEEP_SECRET" },
    disabled: false,
  });
  expect(stored.mcp.servers.local.environment).toEqual({});
  const view = JSON.stringify(await service.call("config.read"));
  for (const secret of ["URL_SECRET", "QUERY_SECRET", "HEADER_SECRET", "KEEP_SECRET", "ENV_SECRET"])
    expect(view).not.toContain(secret);
  const unchanged = await Bun.file(service.file).text();
  const invalidServers: Record<string, JsonValue>[] = [
    { type: "remote", url: { keep: true } },
    { type: "remote", url: { keep: true, value: "https://example.invalid" } },
  ];
  for (const server of invalidServers) {
    const error = await service
      .call("config.write", {
        expectedRevision: saved.revision,
        edits: [{ op: "mcp.set", name: "new", server }],
      })
      .catch((cause: unknown) => cause);
    expect(error).toEqual(
      expect.objectContaining({ type: "config.policy", data: { code: "invalid_edit" } }),
    );
    expect(await Bun.file(service.file).text()).toBe(unchanged);
  }
  const stale = await service
    .call("config.write", {
      expectedRevision: current.revision,
      edits: [
        {
          op: "mcp.set",
          name: "remote",
          server: { type: "remote", url: { keep: true }, disabled: true },
        },
      ],
    })
    .catch((cause: unknown) => cause);
  expect(stale).toEqual(expect.objectContaining({ type: "config.policy" }));
  expect(await Bun.file(service.file).text()).toBe(unchanged);
}, 30_000);
