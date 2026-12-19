import type { Plugin } from "@opencode/plugin";
import { ArkErrors } from "arktype/runtime";
import { ReadRequest } from "#aot/src/config/config.schema.js";
import { configRevision, readMcpPresentation } from "./mcp-presentation";
import path from "node:path";
import { ownService } from "../runtime/own-service";
import { isEnoent } from "cc-proxy/control";
import { readGlobal } from "./file";
import * as validate from "./validate";
import { agentKeys, ConfigError, modelName, object } from "./values";

interface Document {
  type: "document";
  path?: string;
  info: Record<string, unknown>;
}
interface Directory {
  type: "directory";
  path: string;
}
interface Effective<T> {
  value: T;
  source: string;
  editable: boolean;
}
type Origin = Pick<Effective<unknown>, "source" | "editable">;
interface State {
  model: Effective<string> | null;
  defaultAgent: Effective<string> | null;
  agents: Map<string, Effective<Record<string, unknown>>>;
  headers: Map<string, Set<string>>;
  servers: Map<string, Effective<Record<string, unknown>>>;
  timeout: Record<string, unknown>;
}

async function markdownFile(
  file: string,
  directory: string,
  primary: boolean,
): Promise<Document | undefined> {
  try {
    const text = await Bun.file(file).text();
    const match = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
    const data: unknown = match ? (frontmatter(match[1] ?? "") ?? {}) : {};
    if (!object(data)) return undefined;
    const id = path
      .relative(directory, file)
      .replaceAll("\\", "/")
      .replace(/^(agent|agents|mode|modes)\//, "")
      .replace(/\.md$/, "");
    const agent = markdownAgent(data, (match ? match[2] : text).trim(), primary);
    return { type: "document", path: file, info: { agents: { [id]: agent } } };
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof ConfigError) && !isEnoent(error))
      throw error;
    return undefined;
  }
}

function markdownAgent(data: Record<string, unknown>, system: string, primary: boolean) {
  const agent: Record<string, unknown> = {};
  for (const key of agentKeys) if (data[key] !== undefined) agent[key] = data[key];
  if (
    typeof agent.model === "string" &&
    !agent.model.includes("#") &&
    typeof data.variant === "string" &&
    /^[^#]+$/.test(data.variant)
  )
    agent.model += `#${data.variant}`;
  agent.system = system;
  if (primary) agent.mode = "primary";
  // Native validation drops unsupported colors, and rejects invalid Agent documents.
  if (typeof agent.color !== "string" || !/^#[0-9a-f]{6}$/i.test(agent.color)) delete agent.color;
  validate.agent(agent);
  if (data.request !== undefined) agent.request = validate.markdownRequest(data.request);
  return agent;
}

function frontmatter(text: string): unknown {
  try {
    return Bun.YAML.parse(text);
  } catch {
    // OpenCode retries unquoted top-level colon values as YAML block scalars.
    const repaired = text
      .split(/\r?\n/)
      .flatMap((line) => {
        const entry = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/.exec(line);
        if (!entry) return [line];
        const value = entry[2].trim();
        if (!value.includes(":") || /^["']/.test(value)) return [line];
        return [`${entry[1]}: |-`, `  ${value}`];
      })
      .join("\n");
    return Bun.YAML.parse(repaired);
  }
}

async function markdown(directory: string): Promise<Document[]> {
  const documents: Document[] = [];
  try {
    for (const pattern of ["{agent,agents}/**/*.md", "{mode,modes}/*.md"]) {
      const files: string[] = [];
      for await (const file of new Bun.Glob(pattern).scan({
        cwd: directory,
        absolute: true,
        dot: true,
        followSymlinks: true,
        onlyFiles: true,
      }))
        files.push(file);
      for (const file of files.sort()) {
        const document = await markdownFile(file, directory, pattern.startsWith("{mode"));
        if (document) documents.push(document);
      }
    }
  } catch (error) {
    if (!isEnoent(error)) throw error;
  }
  return documents;
}

function mergeAgents(state: State, raw: unknown, origin: Origin) {
  if (!object(raw)) return;
  for (const [id, agent] of Object.entries(raw)) {
    if (!object(agent)) continue;
    const previous = state.agents.get(id)?.value;
    const value: Record<string, unknown> = previous?.disabled ? {} : Object.assign({}, previous);
    const names = previous?.disabled
      ? new Set<string>()
      : (state.headers.get(id) ?? new Set<string>());
    for (const key of agentKeys) {
      if (agent[key] === undefined) continue;
      if (
        key === "permissions" &&
        Array.isArray(value.permissions) &&
        Array.isArray(agent.permissions)
      )
        value.permissions = value.permissions.concat(agent.permissions);
      else value[key] = key === "model" ? modelName(agent[key]) : agent[key];
    }
    if (object(agent.request) && object(agent.request.headers))
      for (const key of Object.keys(agent.request.headers)) names.add(key);
    state.headers.set(id, names);
    value.requestHeaders = [...names].sort();
    state.agents.set(id, { value, ...origin });
  }
}

function safeUrl(value: unknown) {
  try {
    const url = new URL(String(value));
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

function serverView(server: Record<string, unknown>, timeout: Record<string, unknown>) {
  const value: Record<string, unknown> = { type: server.type };
  if (server.type === "local") {
    value.command = server.command;
    if (server.cwd !== undefined) value.cwd = server.cwd;
    value.environment = object(server.environment) ? Object.keys(server.environment).sort() : [];
  } else {
    value.url = safeUrl(server.url);
    value.headers = object(server.headers) ? Object.keys(server.headers).sort() : [];
    value.oauth = server.oauth !== false;
  }
  if (server.disabled !== undefined) value.disabled = server.disabled;
  const effective = Object.assign({}, timeout, object(server.timeout) ? server.timeout : {});
  if (Object.keys(effective).length) value.timeout = effective;
  return value;
}

function mergeDocument(state: State, document: Document, global: string) {
  const source = document.path ?? "<inline>";
  const origin = { source, editable: source === global };
  const selected = modelName(document.info.model);
  if (selected !== undefined) state.model = { value: selected, ...origin };
  if (typeof document.info.default_agent === "string")
    state.defaultAgent = { value: document.info.default_agent, ...origin };
  mergeAgents(state, document.info.agents, origin);
  if (!object(document.info.mcp)) return;
  if (object(document.info.mcp.timeout)) Object.assign(state.timeout, document.info.mcp.timeout);
  if (!object(document.info.mcp.servers)) return;
  for (const [name, server] of Object.entries(document.info.mcp.servers))
    if (object(server)) state.servers.set(name, { value: server, ...origin });
}

export async function nativeDocuments(
  directory: string,
  signal?: AbortSignal,
): Promise<(Document | Directory)[]> {
  return (await ownService()).config.get({ location: { directory } }, { signal });
}

export async function expandDocuments(entries: Awaited<ReturnType<typeof nativeDocuments>>) {
  const documents: Document[] = [];
  for (const entry of entries)
    if (entry.type === "document") documents.push(entry);
    else documents.push(...(await markdown(entry.path)));
  return documents;
}

export async function readSettings(ctx: Plugin.Context, input: unknown) {
  const request = ReadRequest(input);
  if (request instanceof ArkErrors) throw new ConfigError("invalid_edit");
  const global = await readGlobal();
  const presentation = await readMcpPresentation(ctx, global.path);
  const entries = await nativeDocuments(request.directory ?? ctx.location.directory);
  const state: State = {
    model: null,
    defaultAgent: null,
    agents: new Map(),
    headers: new Map(),
    servers: new Map(),
    timeout: {},
  };
  for (const document of await expandDocuments(entries))
    mergeDocument(state, document, global.path);
  const mcp = Object.fromEntries(
    [...state.servers].map(([name, server]) => [
      name,
      {
        source: server.source,
        editable: server.editable,
        ...(server.editable && presentation && Object.hasOwn(presentation.labels, name)
          ? { displayName: presentation.labels[name] }
          : {}),
        value: serverView(server.value, state.timeout),
      },
    ]),
  );
  return {
    path: global.path,
    revision: configRevision(global.revision, presentation),
    model: state.model,
    defaultAgent: state.defaultAgent,
    agents: Object.fromEntries(state.agents),
    mcp,
  };
}
