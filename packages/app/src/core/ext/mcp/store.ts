// Settings → MCP servers: the host catalog (`config.read` mcp entries) with its writes
// (`mcp.set` / `mcp.remove` through `config.write`), and each project's folder policy
// (`mcp.folder.get/set/reset/reconnect`).
import { signal, type Accessor } from "nsh";
import { projectHidden } from "../../model/projects";
import type { HostStore } from "../../stores/host-store";
import { pluginRpc, readConfig, writeConfig, type ConfigWrite, type HostConfig, type JsonValue } from "../config";
import { perHost, type ReadState, type Retainable } from "../resource";
import { SettingsResource } from "../settings-resource";
import { connectionStatus } from "./connection-failure";
import { parseFolderPolicy, type FolderPolicy } from "./folder-policy";
import type { McpServer } from "@opencode/client";

export const MCP_CONFIG_EVENTS = ["rpc.opencode-improved.config.changed"] as const;
export const MCP_FOLDER_EVENTS = [
  "rpc.opencode-improved.config.changed",
  "rpc.opencode-improved.mcp.changed",
  "mcp.status.changed",
] as const;
/** `mcp.folder.reconnect` waits for the server to come up. */
export const MCP_RECONNECT_TIMEOUT_MS = 60_000;

export interface McpProjectOption {
  id: string;
  label: string;
  description: string;
}

/** The projects whose MCP selection can be set: every project but the control folder (the caller leaves out hidden ones). */
export function mcpProjectOptions(
  projects: readonly { canonical: string; name?: string }[],
  controlFolder: string | null,
): McpProjectOption[] {
  if (controlFolder === null) return [];
  return projects
    .filter((project) => project.canonical !== controlFolder)
    .map((project) => ({
      id: project.canonical,
      label: project.name || project.canonical.split(/[\\/]/).findLast(Boolean) || project.canonical,
      description: project.canonical,
    }));
}

/** A host catalog row (CatalogRow): its hint, toggle and remove edits. */
export function mcpCatalogRow(name: string, definition: HostConfig["mcp"][string]) {
  const value = definition.value;
  const command =
    Array.isArray(value.command) && value.command.every((part) => typeof part === "string")
      ? (value.command as string[])
      : null;
  const enabled = value.disabled !== true;
  const remote = value.type === "remote";
  let hint = `${remote ? "HTTP" : "Stdio"}. ${enabled ? "Default on" : "Default off"}`;
  if (!definition.editable) hint = "Defined outside host settings";
  else if (!remote && !command) hint = "Invalid command; fix it in OpenCode's config";
  return {
    name,
    displayName: definition.displayName ?? name,
    enabled,
    remote,
    editable: definition.editable,
    hint,
    /** The `mcp.set` edit for a default on/off toggle; null for a local server without a valid command. */
    toggleEdit(nextEnabled: boolean): Record<string, JsonValue> | null {
      if (!remote && !command) return null;
      const server: Record<string, JsonValue> = remote
        ? { type: "remote", url: { keep: true }, disabled: !nextEnabled }
        : { type: "local", command: command!, disabled: !nextEnabled };
      return { op: "mcp.set", name, server };
    },
  };
}

/** The host MCP page: the catalog, its writes, and the per-project folder controls. */
export class HostMcp implements Retainable {
  readonly catalog: SettingsResource<HostConfig>;
  private readonly writingSignal = signal(false);
  private readonly folders = new Map<string, McpFolder>();

  constructor(readonly host: HostStore) {
    this.catalog = new SettingsResource(host, "mcp-config", (api, signal) => readConfig(api, { signal }), MCP_CONFIG_EVENTS);
  }

  readonly state: Accessor<ReadState<HostConfig>> = () => this.catalog.state();
  readonly writing: Accessor<boolean> = () => this.writingSignal();
  /** The catalog's rows in name order (tracked). */
  readonly rows = () => {
    const config = this.catalog.data();
    return config
      ? Object.keys(config.mcp)
          .sort()
          .map((name) => mcpCatalogRow(name, config.mcp[name]!))
      : [];
  };
  /** The project picker's choices (tracked). */
  readonly projectOptions: Accessor<McpProjectOption[]> = () =>
    mcpProjectOptions(
      this.host.projects().filter((project) => !projectHidden(project, this.host.hiddenProjectIDs())),
      this.catalog.controlFolder(),
    );

  retain(): () => void {
    return this.catalog.retain();
  }

  refresh() {
    return this.catalog.refresh();
  }

  /** Writes are possible: `allowed` is the page's version verdict (`settingsWritesAllowed`). */
  writable(allowed: boolean): boolean {
    const state = this.catalog.state();
    return allowed && !!state.data && state.phase !== "disconnected" && !this.writingSignal();
  }

  /** `onWrite`: one revision-checked `config.write`, then a re-read. Rejects with the refusal. */
  async write(request: ConfigWrite): Promise<unknown> {
    if (this.writingSignal()) throw new Error("OpenCode is not ready for changes.");
    this.writingSignal.set(true);
    try {
      const result = await writeConfig(this.host.api, { ...request });
      void this.catalog.refresh();
      return result;
    } finally {
      this.writingSignal.set(false);
    }
  }

  /** Default on/off for a catalog server. */
  async setDefaultEnabled(name: string, enabled: boolean) {
    const config = this.catalog.data();
    const definition = config?.mcp[name];
    if (!config || !definition) throw new Error("The MCP catalog has not loaded.");
    const edit = mcpCatalogRow(name, definition).toggleEdit(enabled);
    if (!edit) throw new Error("Invalid command; fix it in OpenCode's config");
    return this.write({ expectedRevision: config.revision, edits: [edit] });
  }

  /** Removes a catalog server (confirm first: running agents keep it until they reload). */
  async remove(name: string) {
    const config = this.catalog.data();
    if (!config) throw new Error("The MCP catalog has not loaded.");
    return this.write({ expectedRevision: config.revision, edits: [{ op: "mcp.remove", name }] });
  }

  /** The folder controls of one project (shared per directory). */
  folder(directory: string): McpFolder {
    let folder = this.folders.get(directory);
    if (!folder) {
      folder = new McpFolder(this.host, directory, this);
      this.folders.set(directory, folder);
    }
    return folder;
  }
}

/** The shared host MCP page state. */
export const hostMcp = perHost((host: HostStore) => new HostMcp(host));

export interface McpFolderRow {
  name: string;
  displayName: string;
  definition: Record<string, unknown>;
  enabled: boolean;
  /** A project setting, not the host default. */
  overridden: boolean;
  canSet: boolean;
  canReset: boolean;
  canReconnect: boolean;
  reason?: string;
  connection?: McpServer["status"];
  status: ReturnType<typeof connectionStatus>;
  /** The row hint without a pending action: "Project setting. Connected". */
  hint: string;
}

/** One project's MCP selection (McpFolderControls). */
export class McpFolder implements Retainable {
  readonly definitions: SettingsResource<HostConfig>;
  readonly policy: SettingsResource<FolderPolicy>;
  private readonly saved = signal<{ source: FolderPolicy | undefined; policy: FolderPolicy | undefined } | null>(null);

  constructor(
    readonly host: HostStore,
    readonly directory: string,
    private readonly hostMcp?: HostMcp,
  ) {
    this.definitions = new SettingsResource(
      host,
      `mcp-config:${directory}`,
      (api, signal) => readConfig(api, { directory, signal }),
      MCP_CONFIG_EVENTS,
      directory,
    );
    this.policy = new SettingsResource(
      host,
      `mcp:${directory}`,
      (api, signal) => this.readPolicy(signal),
      MCP_FOLDER_EVENTS,
      directory,
    );
  }

  private readPolicy(signal?: AbortSignal) {
    return pluginRpc<unknown>(this.host.api, "mcp.folder.get", null, { directory: this.directory, signal }).then((value) =>
      parseFolderPolicy(value),
    );
  }

  retain(): () => void {
    const releases = [this.definitions.retain(), this.policy.retain()];
    return () => releases.forEach((release) => release());
  }

  refresh() {
    return Promise.all([this.definitions.refresh(), this.policy.refresh()]).then(() => {});
  }

  /** The policy shown: a write's acknowledgement until the next read replaces it (tracked). */
  readonly current: Accessor<FolderPolicy | undefined> = () => {
    const source = this.policy.data();
    const saved = this.saved();
    return saved?.source === source ? saved?.policy : source;
  };

  /** The first failure of either read (tracked). */
  readonly error: Accessor<unknown> = () => {
    const state = this.policy.state();
    if (state.phase === "error") return state.error;
    const definitions = this.definitions.state();
    return definitions.phase === "error" ? definitions.error : undefined;
  };

  /** Writes are possible (`allowed`: the page's version verdict). */
  writable(allowed: boolean): boolean {
    return allowed && this.policy.state().phase !== "disconnected" && this.definitions.state().phase !== "disconnected";
  }

  /** The rows in name order: servers this folder sees that have a policy (tracked). */
  readonly rows: Accessor<McpFolderRow[]> = () => {
    const config = this.definitions.data();
    const policy = this.current();
    if (!config || !policy) return [];
    const global = this.hostMcp?.catalog.data();
    return Object.keys(config.mcp)
      .sort()
      .flatMap((name) => {
        const definition = config.mcp[name]!;
        const server = policy.servers[name];
        if (!server) return [];
        const connection = server.connection ?? undefined;
        const overridden = server.source === "folder";
        const status = connectionStatus({ enabled: server.enabled, connection, definition: definition.value });
        const hint =
          server.reason === "control_folder_refused"
            ? "MCP is disabled in the control folder."
            : `${overridden ? "Project setting" : "From host default"}. ${status.label}`;
        return [
          {
            name,
            displayName: (definition.editable ? global?.mcp[name]?.displayName : undefined) ?? definition.displayName ?? name,
            definition: definition.value,
            enabled: server.enabled,
            overridden,
            canSet: server.canSet,
            canReset: server.canReset,
            canReconnect: server.canReconnect && connection?.status !== "needs_auth",
            reason: server.reason ?? undefined,
            connection,
            status,
            hint,
          },
        ];
      });
  };

  private acknowledge(next: FolderPolicy, seen: FolderPolicy | undefined, expected: string) {
    const current = this.current();
    // A later observed write wins over an acknowledgement delayed in transit.
    if (current !== seen && current?.revision !== expected && current?.revision !== next.revision) return;
    this.saved.set({ source: this.policy.data(), policy: next });
  }

  private async observed(retry: boolean): Promise<FolderPolicy> {
    const seen = this.current();
    if (retry || !seen) return this.readPolicy();
    return seen;
  }

  /** Project on/off; `retry` re-reads the revision first (a retry after a refusal). */
  async setEnabled(server: string, enabled: boolean, retry = false) {
    const seen = this.current();
    const observed = await this.observed(retry);
    const result = parseFolderPolicy(
      await pluginRpc<unknown>(
        this.host.api,
        "mcp.folder.set",
        { server, enabled, expectedRevision: observed.revision },
        { directory: this.directory },
      ),
    );
    this.acknowledge(result, seen, observed.revision);
    void this.policy.refresh();
  }

  /** Back to the host default. */
  async inherit(server: string, retry = false) {
    const seen = this.current();
    const observed = await this.observed(retry);
    const result = parseFolderPolicy(
      await pluginRpc<unknown>(
        this.host.api,
        "mcp.folder.reset",
        { server, expectedRevision: observed.revision },
        { directory: this.directory },
      ),
    );
    this.acknowledge(result, seen, observed.revision);
    void this.policy.refresh();
  }

  /** Reconnects a failed server (the plugin waits up to a minute), then re-reads. */
  async reconnect(server: string) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error("Reconnecting timed out.")), MCP_RECONNECT_TIMEOUT_MS);
    try {
      await pluginRpc(this.host.api, "mcp.folder.reconnect", { server }, { directory: this.directory, signal: abort.signal });
    } finally {
      clearTimeout(timer);
    }
    await this.policy.refresh();
  }
}
