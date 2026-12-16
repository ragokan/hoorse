import { randomUUID } from "node:crypto";
import type { Plugin, Rpc } from "@opencode/plugin";
import type { RpcCallContext, RpcRegistration } from "@opencode/plugin/promise/rpc";
import { ownService, OwnServiceError } from "../runtime/own-service";
import { locked } from "../runtime/locks";
import { realpath } from "node:fs/promises";
import { scanEntries } from "../delegation/storage-scan";
import { controlFolderReal } from "../shared/control-folder";
import { rewriteSupervisorCommand } from "./supervisor";

interface Folder {
  revision: string;
  overrides: Map<string, boolean>;
  locations: Set<Plugin.Context["mcp"]>;
}

declare global {
  var opencodeImprovedMcpFoldersV2: Map<string, Promise<Folder>> | undefined;
}

async function readFolder(
  ctx: Plugin.Context,
  prefix: string,
  revisionKey: string,
): Promise<Folder> {
  const overrides = new Map<string, boolean>();
  for await (const entry of scanEntries(ctx, prefix)) {
    if (typeof entry.value !== "boolean")
      throw new Error(`Invalid MCP folder toggle: ${entry.key}`);
    overrides.set(entry.key.slice(prefix.length), entry.value);
  }
  let revision = await ctx.storage.get(revisionKey);
  if (revision === undefined) {
    revision = randomUUID();
    await ctx.storage.set(revisionKey, revision);
  }
  if (typeof revision !== "string" || !revision) throw new Error("Invalid MCP folder revision");
  return { revision, overrides, locations: new Set() };
}

const text = { type: "string", minLength: 1 } as const;
const empty = { type: "object", additionalProperties: false } as const;
const selection = {
  type: "object",
  additionalProperties: false,
  required: ["directory", "overrides", "revision", "servers"],
  properties: {
    servers: { type: "object", additionalProperties: { type: "object" } },
    directory: text,
    revision: text,
    overrides: { type: "object", additionalProperties: { type: "boolean" } },
  },
} as const;
const errors = {
  "mcp.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: text },
  },
} as const;
class McpPolicyError extends Error {}
type PolicyContext = RpcCallContext<{ input: {}; output: {}; errors: typeof errors }>;
async function policy<T>(context: PolicyContext, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof McpPolicyError)
      return context.error("mcp.policy", error.message, { code: error.message });
    if (error instanceof OwnServiceError)
      return context.error("mcp.policy", error.code, { code: error.code });
    throw error;
  }
}
export async function createFolderMcp(ctx: Plugin.Context) {
  let registered!: (registration: RpcRegistration<Rpc.PortableDefinition>) => void;
  const registration = new Promise<RpcRegistration<Rpc.PortableDefinition>>((resolve) => {
    registered = resolve;
  });
  const changed = async () => (await registration).events.emit("mcp.changed", {});
  // Native Locations normalize lexically; aliases must share the physical folder's state.
  const directory = await realpath(ctx.location.directory);
  const isControl = directory === (await controlFolderReal());
  const prefix = `mcp.folder/${encodeURIComponent(directory)}/`;
  const revisionKey = `mcp.folder.revision/${encodeURIComponent(directory)}`;
  const lock = `mcp.folder:${directory}`;
  const registry = (globalThis.opencodeImprovedMcpFoldersV2 ??= new Map());
  let loading = registry.get(directory);
  if (!loading) {
    loading = locked(lock, () => readFolder(ctx, prefix, revisionKey));
    registry.set(directory, loading);
  }
  let folder: Folder;
  try {
    folder = await loading;
  } catch (error) {
    if (registry.get(directory) === loading) registry.delete(directory);
    throw error;
  }
  const { overrides } = folder;
  folder.locations.add(ctx.mcp);
  function close() {
    folder.locations.delete(ctx.mcp);
    if (folder.locations.size === 0 && registry.get(directory) === loading)
      registry.delete(directory);
  }
  let configured = new Set<string>();
  let disabled = new Map<string, boolean>();
  const loggedSupervisors = new Set<string>();
  function noteSupervisor(name: string, choice: ReturnType<typeof rewriteSupervisorCommand>) {
    if (choice.used === "none") return;
    const detail =
      choice.used === "binary"
        ? `binary ${choice.binary}`
        : `source fallback ${choice.source} (binary missing)`;
    const key = `${name}\0${detail}`;
    if (loggedSupervisors.has(key)) return;
    loggedSupervisors.add(key);
    console.info(`[mcp-supervise] ${name}: using ${detail}`);
  }
  try {
    await ctx.mcp.transform((editor) => {
      const definitions = editor.list();
      configured = new Set(definitions.map(([name]) => name));
      disabled = new Map(definitions.map(([name, config]) => [name, config.disabled === true]));
      for (const [name, config] of definitions) {
        const resolved = rewriteSupervisorCommand(config);
        if (resolved.used !== "none") noteSupervisor(name, resolved);
        const enabled = isControl ? false : overrides.get(name);
        if (!resolved.changed && enabled === undefined) continue;
        editor.update(name, (draft) => {
          if (resolved.changed && draft.type === "local") draft.command = resolved.command;
          if (enabled !== undefined) draft.disabled = !enabled;
        });
      }
    });
  } catch (error) {
    close();
    throw error;
  }
  function serverName(input: unknown) {
    if (
      !input ||
      typeof input !== "object" ||
      !("server" in input) ||
      typeof input.server !== "string" ||
      !input.server
    )
      throw new McpPolicyError("invalid_server");
    if (!configured.has(input.server)) throw new McpPolicyError("server_not_configured");
    return input.server;
  }
  async function advance(input: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    if (
      !input ||
      typeof input !== "object" ||
      !("expectedRevision" in input) ||
      typeof input.expectedRevision !== "string"
    )
      throw new McpPolicyError("invalid_revision");
    if (input.expectedRevision !== folder.revision) throw new McpPolicyError("revision_conflict");
    const revision = randomUUID();
    // Advance first: a later persistence failure must not leave an old intent valid.
    await ctx.storage.set(revisionKey, revision);
    folder.revision = revision;
  }
  async function selectionState() {
    const catalog = await ctx.mcp.list();
    const servers = Object.fromEntries(
      [...configured].map((name) => {
        const enabled = !isControl && (overrides.get(name) ?? !disabled.get(name));
        let source = overrides.has(name) ? "folder" : "default";
        if (isControl) source = "control";
        return [
          name,
          {
            enabled,
            source,
            canSet: !isControl,
            canReset: !isControl && overrides.has(name),
            canReconnect: !isControl && enabled,
            reason: isControl ? "control_folder_refused" : null,
            connection: catalog.data.find((entry) => entry.name === name)?.status ?? null,
          },
        ];
      }),
    );
    return {
      directory,
      revision: folder.revision,
      overrides: Object.fromEntries(overrides),
      servers,
    };
  }
  async function set(input: unknown, signal: AbortSignal) {
    const server = serverName(input);
    if (
      !input ||
      typeof input !== "object" ||
      !("enabled" in input) ||
      typeof input.enabled !== "boolean"
    )
      throw new McpPolicyError("invalid_enabled");
    const enabled = input.enabled;
    if (isControl && enabled) throw new McpPolicyError("control_folder_refused");
    return locked(`${lock}:reconnect:${server}`, async () => {
      try {
        await locked(lock, async () => {
          await advance(input, signal);
          await ctx.storage.set(`${prefix}${server}`, enabled);
          overrides.set(server, enabled);
        });
        // Keep status outside network waits. Native reload still serializes config changes
        // across servers; this per-server lock also prevents reconnect racing a disable/reset.
        await Promise.all([...folder.locations].map((location) => location.reload()));
        return { ...(await locked(lock, selectionState)), server, enabled };
      } finally {
        void changed();
      }
    });
  }
  async function reset(input: unknown, signal: AbortSignal) {
    const server = serverName(input);
    if (isControl) throw new McpPolicyError("control_folder_refused");
    return locked(`${lock}:reconnect:${server}`, async () => {
      try {
        await locked(lock, async () => {
          await advance(input, signal);
          await ctx.storage.remove(`${prefix}${server}`);
          overrides.delete(server);
        });
        await Promise.all([...folder.locations].map((location) => location.reload()));
        return await locked(lock, selectionState);
      } finally {
        void changed();
      }
    });
  }
  async function reconnect(input: unknown, signal: AbortSignal) {
    const server = serverName(input);
    return locked(`${lock}:reconnect:${server}`, async () => {
      await locked(lock, async () => {
        signal.throwIfAborted();
        if (isControl) throw new McpPolicyError("control_folder_refused");
        const isDisabled = overrides.has(server) ? !overrides.get(server) : disabled.get(server);
        if (isDisabled) throw new McpPolicyError("server_disabled");
      });
      const client = await ownService();
      try {
        await client.request(
          "POST",
          `/api/experimental/mcp/${encodeURIComponent(server)}/connect`,
          { query: { location: { directory: ctx.location.directory } }, signal },
        );
      } catch {
        throw new McpPolicyError("reconnect_failed");
      } finally {
        // Failed connect still changed native status. Every observer needs the result, not just
        // the caller whose action rejected.
        void changed();
      }
      const catalog = await ctx.mcp.list();
      const entry = catalog.data.find((item) => item.name === server);
      if (!entry || entry.status.status !== "connected")
        throw new McpPolicyError("reconnect_failed");
      return {};
    });
  }
  return {
    close,
    events: { "mcp.changed": { schema: empty } },
    onRegistered: registered,
    methods: {
      "mcp.folder.get": { input: { type: "null" }, output: selection, errors },
      "mcp.folder.set": {
        input: {
          type: "object",
          properties: { server: text, enabled: { type: "boolean" }, expectedRevision: text },
          required: ["server", "enabled", "expectedRevision"],
          additionalProperties: false,
        },
        output: {
          type: "object",
          properties: { ...selection.properties, server: text, enabled: { type: "boolean" } },
          required: [...selection.required, "server", "enabled"],
          additionalProperties: false,
        },
        errors,
      },
      "mcp.folder.reset": {
        input: {
          type: "object",
          properties: { server: text, expectedRevision: text },
          required: ["server", "expectedRevision"],
          additionalProperties: false,
        },
        output: selection,
        errors,
      },
      "mcp.folder.reconnect": {
        input: {
          type: "object",
          properties: { server: text },
          required: ["server"],
          additionalProperties: false,
        },
        output: empty,
        errors,
      },
    } as const,
    handlers: {
      "mcp.folder.get": () => locked(lock, async () => selectionState()),
      "mcp.folder.set": (input: unknown, context: PolicyContext) =>
        policy(context, () => set(input, context.signal)),
      "mcp.folder.reset": (input: unknown, context: PolicyContext) =>
        policy(context, () => reset(input, context.signal)),
      "mcp.folder.reconnect": (input: unknown, context: PolicyContext) =>
        policy(context, () => reconnect(input, context.signal)),
    },
  };
}
