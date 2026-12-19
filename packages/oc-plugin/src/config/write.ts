import type { Plugin } from "@opencode/plugin";
import { ArkErrors } from "arktype/runtime";
import { WriteRequest } from "#aot/src/config/config.schema.js";
import { lstat, mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { locked } from "../runtime/locks";
import { isEnoent, writeFileAtomic } from "cc-proxy/control";
import { globalConfigPath, parseConfig, readGlobal } from "./file";
import { expandDocuments, nativeDocuments } from "./read";
import { removedAgentsApplied, type AgentRemovalSnapshot, type BaseAgents } from "./agent-removal";
import { applyEdits, modify } from "./jsonc";
import { ConfigError, modelName, object } from "./values";
import * as validate from "./validate";
import {
  configRevision,
  mcpPresentationKey,
  readMcpPresentation,
  updateMcpPresentation,
} from "./mcp-presentation";

export class Editor {
  constructor(public text: string) {}
  get(parts: string[]): unknown {
    let value: unknown = parseConfig(this.text);
    for (const part of parts)
      value = object(value) && Object.hasOwn(value, part) ? value[part] : undefined;
    return value;
  }
  set(parts: string[], value: unknown) {
    if (value === undefined && this.get(parts) === undefined) return;
    this.text = applyEdits(this.text, modify(this.text, parts, value, {}));
  }
  secrets(parts: string[], value: unknown) {
    for (const [key, secret] of Object.entries(validate.record(value))) {
      const next = validate.secret(secret, this.get([...parts, key]));
      if (next !== undefined) this.set([...parts, key], next === null ? undefined : next);
    }
  }
  agent(edit: Record<string, unknown>) {
    const id = validate.name(edit.id);
    if (edit.op === "agent.remove") {
      this.set(["agents", id], undefined);
      return;
    }
    // Native 2.2.6 drops this key while parsing config before Agent lookup.
    if (id === "__proto__") throw new ConfigError("unsupported_agent_name");
    const agent = validate.agent(edit.agent);
    for (const [key, value] of Object.entries(agent)) {
      if (key === "requestHeaders") this.secrets(["agents", id, "request", "headers"], value);
      else this.set(["agents", id, key], value);
    }
    if (Object.keys(agent).length === 0 && this.get(["agents", id]) === undefined)
      this.set(["agents", id], {});
  }
  mcp(edit: Record<string, unknown>) {
    const name = validate.name(edit.name);
    const parts = ["mcp", "servers", name];
    if (edit.op === "mcp.remove") {
      this.set(parts, undefined);
      return;
    }
    const server = validate.server(edit.server);
    const oldType = this.get([...parts, "type"]);
    const keepURL = validate.keepSaved(server.url);
    if (keepURL && (oldType !== "remote" || typeof this.get([...parts, "url"]) !== "string"))
      validate.invalid();
    if (oldType !== undefined && oldType !== server.type) this.set(parts, {});
    for (const [key, value] of Object.entries(server)) {
      if (key === "url" && keepURL) continue;
      if (key === "environment" || key === "headers") this.secrets([...parts, key], value);
      else if (key === "oauth" && value === true) {
        if (!object(this.get([...parts, key]))) this.set([...parts, key], {});
      } else this.set([...parts, key], value);
    }
  }
  apply(input: unknown) {
    const edit = validate.record(input);
    switch (edit.op) {
      case "agent.set":
      case "agent.remove":
        this.agent(edit);
        return;
      case "mcp.set":
      case "mcp.remove":
        this.mcp(edit);
        return;
      case "model.set":
        if (edit.value !== null && typeof edit.value !== "string") validate.invalid();
        this.set(["model"], edit.value === null ? undefined : validate.selection(edit.value));
        return;
      case "default_agent.set": {
        const id = edit.value === null ? null : validate.name(edit.value);
        this.set(["default_agent"], id ?? undefined);
        return;
      }
      default:
        validate.invalid();
    }
  }
}

async function writeGlobalAtomically(
  file: string,
  text: string,
  expectedRevision: string,
  signal?: AbortSignal,
) {
  let target = file;
  let mode = 0o600;
  try {
    target = await realpath(file);
    mode = (await stat(target)).mode & 0o7777;
  } catch (error) {
    if (!isEnoent(error)) throw error;
    const entry = await lstat(file).catch((cause: unknown) => {
      if (!isEnoent(cause)) throw cause;
    });
    if (entry?.isSymbolicLink()) throw new ConfigError("dangling_symlink");
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFileAtomic(target, text, {
    mode,
    exactMode: true,
    beforeRename: async () => {
      if ((await readGlobal()).revision !== expectedRevision)
        throw new ConfigError("stale_revision");
      signal?.throwIfAborted();
    },
  });
}

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (!object(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, ordered(value[key])]),
  );
}
function normalized(value: Record<string, unknown>) {
  const result = Object.assign({}, value);
  if (result.model !== undefined) result.model = modelName(result.model);
  if (object(result.agents))
    result.agents = Object.fromEntries(
      Object.entries(result.agents).map(([id, agent]) => {
        if (!object(agent) || agent.model === undefined) return [id, agent];
        return [id, Object.assign({}, agent, { model: modelName(agent.model) })];
      }),
    );
  return ordered(result);
}
function agentsRemoved(value: Record<string, unknown>, edits: Record<string, unknown>[]) {
  const writtenAgents = object(value.agents) ? value.agents : {};
  const removedAgents = new Set<string>();
  for (const { op, id } of edits)
    if (op === "agent.remove" && typeof id === "string" && !Object.hasOwn(writtenAgents, id))
      removedAgents.add(id);
  return removedAgents;
}

interface Removal {
  ids: ReadonlySet<string>;
  base: () => BaseAgents;
  before: AgentRemovalSnapshot;
}

async function applied(
  ctx: Plugin.Context,
  target: string,
  value: Record<string, unknown>,
  edits: Record<string, unknown>[],
  removal: Removal | undefined,
  signal?: AbortSignal,
) {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const documents = await nativeDocuments(ctx.location.directory, signal);
    const document = documents.find((entry) => entry.type === "document" && entry.path === target);
    const loaded = document?.type === "document" ? document.info : {};
    if (
      JSON.stringify(normalized(loaded)) === JSON.stringify(normalized(value)) &&
      (await agentsApplied(ctx, edits, documents, removal))
    )
      return "live" as const;
    await setTimeout(50, undefined, { signal });
  }
  return "next_load" as const;
}
async function agentsApplied(
  ctx: Plugin.Context,
  edits: Record<string, unknown>[],
  documents: Awaited<ReturnType<typeof nativeDocuments>>,
  removal?: Removal,
) {
  const agents = (await ctx.agent.list()).data;
  // The native config document can update before the agent catalog.
  if (
    removal &&
    !(await removedAgentsApplied(agents, removal.ids, documents, removal.base(), removal.before))
  )
    return false;
  for (const edit of edits) {
    if (edit.op !== "agent.set" || !object(edit.agent)) continue;
    if (typeof edit.id === "string" && removal?.ids.has(edit.id)) continue;
    const current = agents.find((agent) => agent.id === edit.id);
    if (edit.agent.disabled === true) {
      if (current) return false;
      continue;
    }
    if (!current) return false;
    for (const key of ["description", "mode", "hidden", "color", "steps", "system"] as const) {
      if (edit.agent[key] !== undefined && edit.agent[key] !== current[key]) return false;
    }
    if (edit.agent.model !== undefined && modelName(edit.agent.model) !== modelName(current.model))
      return false;
  }
  return true;
}

// Entry already refuses a non-object edit, but the validator infers only `object` for it.
function validRequest(request: ReturnType<typeof WriteRequest>): request is {
  expectedRevision: string;
  edits: Record<string, unknown>[];
} {
  return !(request instanceof ArkErrors) && request.edits.every(object);
}

export async function writeSettings(
  ctx: Plugin.Context,
  input: unknown,
  changed: () => Promise<void>,
  signal?: AbortSignal,
  baseAgents: () => BaseAgents = () => new Map(),
) {
  const request = WriteRequest(input);
  if (!validRequest(request)) validate.invalid();
  const { edits } = request;
  return locked(`config/${globalConfigPath()}`, async () => {
    signal?.throwIfAborted();
    const current = await readGlobal();
    const presentation = await readMcpPresentation(ctx, current.path);
    if (configRevision(current.revision, presentation) !== request.expectedRevision)
      throw new ConfigError("stale_revision");
    const next = updateMcpPresentation(presentation, edits);
    const namesChanged = next !== presentation;
    const editor = new Editor(current.text);
    for (const edit of edits) editor.apply(edit);
    const value = parseConfig(editor.text);
    const ids = agentsRemoved(value, edits);
    const removal = ids.size
      ? {
          ids,
          base: baseAgents,
          before: {
            catalog: (await ctx.agent.list()).data,
            documents: await expandDocuments(await nativeDocuments(ctx.location.directory, signal)),
          },
        }
      : undefined;
    let fileWritten = false;
    let namesAttempted = false;
    try {
      if (editor.text !== current.text || current.revision === "") {
        await writeGlobalAtomically(current.path, editor.text, current.revision, signal);
        fileWritten = true;
      } else if ((await readGlobal()).revision !== current.revision) {
        throw new ConfigError("stale_revision");
      }
      if (namesChanged && next) {
        signal?.throwIfAborted();
        namesAttempted = true;
        await ctx.storage.set(mcpPresentationKey(current.path), {
          revision: next.revision,
          labels: next.labels,
        });
      }
    } catch (error) {
      if (fileWritten || namesAttempted) throw new ConfigError("config_update_incomplete");
      throw error;
    } finally {
      if (fileWritten || namesAttempted) await changed();
    }
    const revision = new Bun.CryptoHasher("sha256").update(editor.text).digest("hex");
    return {
      revision: configRevision(revision, next),
      applied: await applied(ctx, current.path, value, edits, removal, signal),
    };
  });
}
