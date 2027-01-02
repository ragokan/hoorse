// The host's OpenCode settings as opencode-improved exposes them: `config.read` /
// `config.write` on the control folder, the control folder itself (`info.get`), and the error
// wording every Settings page shares.
import type { JsonValue } from "@opencode/client";
import { ApiError, type OpenCodeApi } from "../api";

export type { JsonValue };

/** A host catalog server; only a global one (`editable`) can be changed from host settings. */
export interface McpConfigEntry {
  value: Record<string, unknown>;
  editable: boolean;
  displayName?: string;
}
export interface HostConfig {
  revision: string;
  mcp: Record<string, McpConfigEntry>;
}
export type McpEdit = { op: "mcp.set"; name: string; disabled: boolean } | { op: "mcp.remove"; name: string };
export interface ConfigWrite {
  expectedRevision: string;
  edit: McpEdit;
}

function record(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

/** `config.read`'s reply. */
export function parseConfig(value: unknown): HostConfig {
  const raw = record(value);
  if (typeof raw.revision !== "string") throw new Error("OpenCode returned an unexpected config.");
  const mcp: HostConfig["mcp"] = {};
  for (const [name, entry] of Object.entries(record(raw.mcp))) {
    const server = record(entry);
    mcp[name] = {
      value: { ...record(server.value) },
      editable: server.editable === true,
      ...(typeof server.displayName === "string" ? { displayName: server.displayName } : {}),
    };
  }
  return { revision: raw.revision, mcp };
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

/** The Settings pages' message for a failure. */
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

/** `config.read` (host-wide, or the servers as one folder sees them). */
export function readConfig(api: OpenCodeApi, options: { directory?: string; signal?: AbortSignal } = {}): Promise<HostConfig> {
  return pluginRpc<unknown>(api, "config.read", options.directory ? { directory: options.directory } : {}, {
    signal: options.signal,
  }).then(parseConfig);
}

/** `config.write`: one revision-checked edit. */
export function writeConfig(api: OpenCodeApi, write: ConfigWrite): Promise<unknown> {
  return pluginRpc<unknown>(api, "config.write", { ...write });
}

