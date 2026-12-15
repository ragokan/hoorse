// The host's OpenCode settings as opencode-improved exposes them: `config.read` /
// `config.write` on the control folder, the control folder itself (`info.get`), and the error
// wording every Settings page shares.
import { ApiError, type OpenCodeApi } from "../api";
import type { HostStore } from "../stores/host-store";
import { perHost } from "./resource";
import { readControlFolder, SettingsResource } from "./settings-resource";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** A value with where it comes from and whether host settings may change it. */
export interface Effective<T> {
  value: T;
  source: string;
  editable: boolean;
}
export interface AgentConfigValue {
  description?: string;
  model?: string;
  system?: string;
  requestHeaders: string[];
  [key: string]: unknown;
}
export type McpConfigEntry = Effective<Record<string, unknown>> & { displayName?: string };
export interface HostConfig {
  path: string;
  revision: string;
  model: Effective<string> | null;
  defaultAgent: Effective<string> | null;
  agents: Record<string, Effective<AgentConfigValue>>;
  mcp: Record<string, McpConfigEntry>;
}
export interface ConfigWrite {
  expectedRevision: string;
  edits: Record<string, JsonValue>[];
}

function record(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
}
function effective<T>(value: unknown, read: (raw: unknown) => T): Effective<T> {
  const entry = record(value);
  return { value: read(entry.value), source: String(entry.source ?? ""), editable: entry.editable === true };
}

/** `config.read`'s reply, with the app schema's defaults (`requestHeaders: []`). */
export function parseConfig(value: unknown): HostConfig {
  const raw = record(value);
  if (typeof raw.revision !== "string") throw new Error("OpenCode returned an unexpected config.");
  const agents: HostConfig["agents"] = {};
  for (const [id, entry] of Object.entries(record(raw.agents)))
    agents[id] = effective(entry, (inner) => {
      const agent = { ...record(inner) } as AgentConfigValue;
      agent.requestHeaders = Array.isArray(agent.requestHeaders) ? agent.requestHeaders.map(String) : [];
      return agent;
    });
  const mcp: HostConfig["mcp"] = {};
  for (const [name, entry] of Object.entries(record(raw.mcp))) {
    const displayName = record(entry).displayName;
    mcp[name] = {
      ...effective(entry, (inner) => ({ ...record(inner) })),
      ...(typeof displayName === "string" ? { displayName } : {}),
    };
  }
  return {
    path: String(raw.path ?? ""),
    revision: raw.revision,
    model: raw.model ? effective(raw.model, String) : null,
    defaultAgent: raw.defaultAgent ? effective(raw.defaultAgent, String) : null,
    agents,
    mcp,
  };
}

/** The refusal code of a failure: a bridge code, or a plugin policy code (`data.code`). */
export function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const own = (error as { code?: unknown }).code;
  if (typeof own === "string") return own;
  if (error instanceof ApiError) {
    const data = error.data as { code?: unknown; data?: { code?: unknown } } | undefined;
    const code = data?.data?.code ?? data?.code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

const ERROR_LABELS: Record<string, string> = {
  config_update_incomplete: "Some settings may have been saved. Reload and check them before trying again.",
  revision_conflict: "The MCP selection changed. Refresh and try again.",
  permission_denied: "You do not have permission to perform this action.",
  terminal_service_unavailable: "OpenCode's terminal service is unavailable.",
  terminal_service_owner_mismatch: "The OpenCode service identity could not be verified.",
};

/** The Settings pages' message for a failure (settings/config.ts `settingsError`). */
export function settingsError(error: unknown): string {
  const code = errorCode(error);
  if (code && ERROR_LABELS[code]) return ERROR_LABELS[code]!;
  switch (code) {
    case "stale_revision":
      return "Settings changed. Reload before saving again.";
    case "stale_rev":
      return "Accounts changed. Refresh before trying again.";
    case "parse_error":
      return "The config file contains invalid JSON. Correct it before saving.";
    case "invalid_edit":
      return "Check the configuration and try again.";
    case "version_mismatch":
      return "OpenCode is older than the tested version. Update OpenCode to make changes.";
    default:
      if (typeof code === "string" && error instanceof Error && error.message === code) return "The request failed. Try again.";
      return error instanceof Error ? error.message : "The request failed. Try again.";
  }
}

/**
 * The fields of `after` that differ from `before`. The writer merges keys, so a removed key
 * (or a removed environment/header name) cannot be expressed and throws.
 */
export function changedConfigFields(before: Record<string, JsonValue>, after: Record<string, JsonValue>): Record<string, JsonValue> {
  for (const key of Object.keys(before)) {
    if (!(key in after))
      throw new Error(`The config writer cannot remove ${key}. Remove and recreate this entry to reset it.`);
    const was = before[key];
    const now = after[key];
    if (
      (key === "environment" || key === "headers" || key === "requestHeaders") &&
      was &&
      now &&
      typeof was === "object" &&
      typeof now === "object"
    ) {
      for (const name of Object.keys(was))
        if (!(name in Object(now)))
          throw new Error(`The config writer cannot remove ${name}. Remove and recreate this entry to reset it.`);
    }
  }
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => JSON.stringify(before[key]) !== JSON.stringify(value)));
}

/** "Saved." or, when the change waits for the folder to load again, says so. */
export function saveNotice(result: unknown): string {
  return result && typeof result === "object" && (result as { applied?: unknown }).applied === "next_load"
    ? "Saved. Applies when the folder next loads."
    : "Saved.";
}

/** Events after which the host config is stale (SettingsResource adds `config.updated`). */
export const CONFIG_EVENTS = ["rpc.opencode-improved.config.changed"] as const;

/** An ApiError whose body carries a plugin policy code (`{ data: { code } }`) gets it as `code`. */
export function withRefusalCode(error: unknown): unknown {
  if (error instanceof ApiError && error.code === undefined) {
    const data = error.data as { data?: { code?: unknown } } | undefined;
    const code = data?.data?.code;
    if (typeof code === "string") return new ApiError(error.message, error.status, code, error.data);
  }
  return error;
}

/** A plugin RPC whose refusals carry their policy code (`stale_revision`, `stale_rev`…). */
export async function pluginRpc<T = unknown>(
  api: OpenCodeApi,
  method: string,
  input: unknown,
  options: { directory?: string; signal?: AbortSignal } = {},
): Promise<T> {
  try {
    return await api.rpc<T>(method, input, options.directory, options.signal);
  } catch (error) {
    throw withRefusalCode(error);
  }
}

export { readControlFolder };

/** `config.read` (host-wide, or the definitions as one folder sees them). */
export function readConfig(api: OpenCodeApi, options: { directory?: string; signal?: AbortSignal } = {}): Promise<HostConfig> {
  return pluginRpc<unknown>(api, "config.read", options.directory ? { directory: options.directory } : {}, {
    signal: options.signal,
  }).then(parseConfig);
}

/** `config.write`: one revision-checked batch of edits; resolves to the writer's reply. */
export function writeConfig(api: OpenCodeApi, write: ConfigWrite): Promise<unknown> {
  return pluginRpc<unknown>(api, "config.write", { ...write });
}

/** The host-wide config the Settings pages share (`useSettingsResource(serverId, "config", …)`). */
export const hostConfig = perHost(
  (host: HostStore) =>
    new SettingsResource<HostConfig>(host, "config", (api, signal) => readConfig(api, { signal }), CONFIG_EVENTS),
);
