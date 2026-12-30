// The seam between the stores and a daemon. The live implementation wraps the shared
// DaemonClient (client.opencode.call / events, file explorer); the
// fixtures implement the same interface in memory (src/core/fixtures/fake-transport.ts), so every
// store runs unchanged against either.
import type { DaemonClient } from "./client/daemon-client";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import type { FileVersion } from "@hoorse/protocol/messages";
import type {
  GitBranchCheckoutPayload,
  GitBranchesPayload,
  GitCommitDiffPayload,
  GitCommitPayload,
  GitCommitsPayload,
  GitDiffPayload,
  GitMutationPayload,
  GitStashPayload,
  GitReposPayload,
  GitStatusPayload,
  GitSyncPayload,
  GitWorktreeUnreachablePayload,
} from "@hoorse/protocol/git";
import type { OpenCodeEvent } from "./types";

export type { ConnectedClient, FileVersion };

/**
 * A host's connected clients (Settings → Host → Devices): Loading until the first
 * snapshot, then each list the daemon sends, or why it refused.
 */
export type ConnectedClientsState =
  | { status: "loading" }
  | { status: "ready"; clients: readonly ConnectedClient[] }
  | { status: "error"; message: string };

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A native OpenCode HTTP call through the daemon tunnel. `path` is `/api/…` without a query. */
export interface OpenCodeCall {
  method: HttpMethod;
  path: string;
  /** Flat keys such as `location[directory]`; values must be strings, arrays repeat the key. */
  query?: Record<string, string | string[]>;
  body?: unknown;
  headers?: Record<string, string>;
  refresh?: boolean;
}

export type OpenCodeBody =
  | { encoding: "json"; data: unknown }
  | { encoding: "base64"; data: string }
  | { encoding: "empty" };

export interface OpenCodeCallResult {
  status: number;
  headers: Record<string, string>;
  body: OpenCodeBody;
}

export interface EventDemand {
  discovery: boolean;
  folders: string[];
  sessions: string[];
}

/**
 * What an event listener receives. `reset`: drop event-derived state and re-read snapshots.
 * `disconnected`: nothing arrives until `reset` or `resumed`. `resumed`: the daemon replays what
 * was missed (as ordinary events) — keep state; re-read only what `added` names.
 */
export type EventFrame =
  | { type: "event"; event: OpenCodeEvent }
  | { type: "reset"; reason: "reconnect" | "restart" | "overflow" }
  | { type: "disconnected" }
  | { type: "resumed"; added?: { discovery: boolean; folders: string[]; sessions: string[] } };

export interface EventsHandle {
  update(demand: EventDemand): void;
  release(): void;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
}
export interface DirectoryListing {
  path: string;
  entries: DirectoryEntry[];
}
export interface FileContent {
  bytes: Uint8Array;
  mime: string;
  size: number;
  path: string;
  kind: "text" | "image" | "binary";
  modifiedAt: string;
  revision?: string;
}

/** The daemon's reply to `createDirectory` (`fs.entry.create.response` payload without requestId). */
export interface FileEntryResponse {
  cwd: string;
  success: boolean;
  error: string | null;
  /** The new folder. */
  path: string | null;
  parentPath?: string;
}

/** The daemon's reply to `deleteEntry` (`fs.entry.delete.response` payload without requestId). */
export interface FileDeleteResponse {
  cwd: string;
  path: string;
  success: boolean;
  error: string | null;
}

export interface DirectorySuggestionsInput {
  query: string;
  /** A folder: paths come back relative to it. Without it the daemon searches the home folder. */
  cwd?: string;
  limit?: number;
  includeFiles?: boolean;
  includeDirectories?: boolean;
  matchMode?: "fuzzy" | "suffix";
}
export interface DirectorySuggestions {
  directories: string[];
  entries: { path: string; kind: "file" | "directory" }[];
  error: string | null;
}

export interface DownloadTokenResponse {
  cwd: string;
  path: string;
  token: string | null;
  fileName: string | null;
  mimeType: string | null;
  size: number | null;
  error: string | null;
}

export interface FileSubscription {
  initial: FileVersion;
  unsubscribe(): Promise<void>;
}

/**
 * The OpenCode event stream's state as the daemon tunnel reports it (OpenCodeTunnelState):
 * `upstream_down` while the daemon cannot reach OpenCode, `failed` when the demand was refused
 * (`error.code` "version_mismatch" for an OpenCode too old). `versionMismatch` is the last
 * version_mismatch message: OpenCode is older than tested and refuses changes.
 */
export interface EventsTunnelState {
  events:
    | { status: "idle" | "subscribing" | "live" | "upstream_down" | "disconnected" }
    | { status: "failed"; error: { code: string; message: string } };
  versionMismatch: string | null;
}

/** The client-activity heartbeat's payload (docs/notifications.md, Presence): what the daemon's push routing reads. */
export type HeartbeatPayload = Parameters<DaemonClient["sendHeartbeat"]>[0];

/** A daemon-built completion announcement (notifications.completion): the daemon settled and recipient-checked it. */
export interface CompletionNotification {
  turnId: string;
  notification: { title: string; body: string; data: { serverId: string; sessionID: string } };
}

/** A daemon-built Board alert (notifications.board): checks failing, changes or a review requested on `data.board`. */
export interface BoardNotification {
  id: string;
  notification: { title: string; body: string; data: { serverId: string; board: string } };
}

export interface HostTransport {  call(input: OpenCodeCall, options?: { signal?: AbortSignal; share?: boolean }): Promise<OpenCodeCallResult>;
  /** Sends one client-activity heartbeat to the daemon (no-op while disconnected). */
  sendHeartbeat?(payload: HeartbeatPayload): void;
  /** Ticks at the requested interval while connected, independently of socket liveness pings. */
  subscribeHeartbeatTick?(listener: () => void, intervalMs: number): () => void;
  /** Calls listener with every connection change (and the current one first). */
  subscribeConnectionStatus?(listener: (connected: boolean) => void): () => void;
  /** Delivers each daemon completion announcement on this connection. */
  subscribeCompletionNotifications?(listener: (message: CompletionNotification) => void): () => void;
  /** Delivers each daemon Board alert on this connection. */
  subscribeBoardNotifications?(listener: (message: BoardNotification) => void): () => void;
  /** One resumable listener; `update` changes its demand. */
  events(demand: EventDemand, listener: (frame: EventFrame) => void): EventsHandle;
  listDirectory(cwd: string, path: string): Promise<DirectoryListing>;
  /** What a path is, without reading or listing it (`DaemonClient.statPath`). */
  statPath(cwd: string, path: string): Promise<"file" | "directory">;
  /** Reads a file's bytes, reporting chunk progress (received/total) as they arrive. */
  readFile(
    cwd: string,
    path: string,
    maxBytes?: number,
    onProgress?: (receivedBytes: number, totalBytes: number) => void,
  ): Promise<FileContent>;
  uploadFile(input: { fileName: string; mimeType: string; bytes: Uint8Array }): Promise<{ path: string }>;
  /**
   * The host's connected clients, live (`DaemonClient.observeConnectedClients`). Check
   * `daemon.read` first (`devicesListable`).
   */
  observeConnectedClients?(listener: (state: ConnectedClientsState) => void): () => void;
  /**
   * Makes the folder `name` in `parentPath` under `cwd` (`DaemonClient.createDirectory`; Add
   * project's New directory). `error` is the daemon's refusal.
   */
  createDirectory(input: { cwd: string; parentPath: string; name: string }): Promise<FileEntryResponse>;
  /**
   * Deletes a file or folder (`DaemonClient.deleteEntry`; Files' Delete). The daemon refuses the
   * folder root, paths outside it and symlink escapes; `success` is false with its message otherwise.
   */
  deleteEntry(input: { cwd: string; path: string }): Promise<FileDeleteResponse>;
  getDirectorySuggestions(input: DirectorySuggestionsInput): Promise<DirectorySuggestions>;
  requestDownloadToken(cwd: string, path: string): Promise<DownloadTokenResponse>;
  /** Live versions of one file; `onUpdate` gets every later version (reconnects re-deliver). */
  subscribeFile(input: { cwd: string; path: string }, onUpdate: (version: FileVersion) => void): Promise<FileSubscription>;
  /** Daemon git RPCs (`git.*.request`): the live client's methods, or the in-memory fake. */
  gitRepos(directory: string, options?: { refresh?: boolean }): Promise<GitReposPayload>;
  gitStatus(directory: string): Promise<GitStatusPayload>;
  gitUnreachableCommits(directory: string): Promise<GitWorktreeUnreachablePayload>;
  gitDiff(input: {
    directory: string;
    path: string;
    originalPath?: string;
    staged: boolean;
    context?: number;
    ignoreWhitespace?: boolean;
  }): Promise<GitDiffPayload>;
  gitBranches(directory: string, options?: { search?: string; limit?: number }): Promise<GitBranchesPayload>;
  gitCommits(directory: string, options?: { base?: string; limit?: number }): Promise<GitCommitsPayload>;
  gitCommitDiff(directory: string, sha: string): Promise<GitCommitDiffPayload>;
  gitStage(directory: string, input: { paths?: string[]; all?: boolean }): Promise<GitMutationPayload>;
  gitUnstage(directory: string, input: { paths?: string[]; all?: boolean }): Promise<GitMutationPayload>;
  gitDiscard(directory: string, input: { paths: string[]; untracked?: boolean; staged?: boolean }): Promise<GitMutationPayload>;
  gitCommit(directory: string, input: { message: string; amend?: boolean }): Promise<GitCommitPayload>;
  gitCheckoutBranch(
    directory: string,
    input: { branch: string; create?: boolean; startPoint?: string },
  ): Promise<GitBranchCheckoutPayload>;
  gitStash(directory: string, input: { action: "push" | "pop" | "find"; message?: string; entry?: string }): Promise<GitStashPayload>;
  gitSync(directory: string, action: "fetch" | "pull" | "push"): Promise<GitSyncPayload>;
  /** The host's HTTP origin for `/api/files/download?token=`; null when there is none. */
  downloadBaseUrl?(): string | null;
  /** The event stream's state (host callouts); null when unknown. */
  eventsState?(): EventsTunnelState | null;
  /** Calls `listener` with every new state (and the current one first). */
  onEventsState?(listener: (state: EventsTunnelState | null) => void): () => void;
  /** Sends a refused event demand again; false when there is nothing to retry. */
  retryEvents?(): boolean;
}

/** The live transport over one DaemonClient. */
export function daemonTransport(client: DaemonClient): HostTransport {
  return {
    call: (input, options) =>
      client.opencode.call(input as never, {
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.share ? { share: true } : {}),
      }) as Promise<OpenCodeCallResult>,
    events(demand, listener) {
      const handle = client.opencode.events(
        demand,
        (frame) => {
          if (frame.type === "event") listener({ type: "event", event: frame.event as OpenCodeEvent });
          else if (frame.type === "reset") listener({ type: "reset", reason: frame.reason });
          else if (frame.type === "disconnected") listener({ type: "disconnected" });
          else listener({ type: "resumed", ...(frame.added ? { added: frame.added } : {}) });
        },
        { resumable: true },
      );
      return { update: (next) => handle.update(next), release: () => handle.release() };
    },
    listDirectory: (cwd, path) => client.listDirectory(cwd, path) as Promise<DirectoryListing>,
    statPath: (cwd, path) => client.statPath(cwd, path),
    readFile: (cwd, path, maxBytes, onProgress) =>
      // A download shows its progress and may be 64 MiB over a slow link; a lost connection still ends it at once.
      client.readFile(cwd, path, undefined, maxBytes, onProgress ? 15 * 60_000 : undefined, onProgress) as Promise<FileContent>,
    uploadFile: async (input) => {
      const result = (await client.uploadFile(input)) as unknown as { file?: { path?: string } | null; path?: string; error?: string | null };
      const path = result.file?.path ?? result.path;
      // The daemon's refusal, else "Could not upload <name>.".
      if (result.error || !path) throw new Error(result.error ?? `Could not upload ${input.fileName}.`);
      return { path };
    },
    observeConnectedClients(listener) {
      const subscription = client.observeConnectedClients();
      const stop = subscription.subscribe({
        snapshot: ({ clients }) => listener({ status: "ready", clients }),
        update: (message) => {
          if (message.type === "daemon.clients.changed") listener({ status: "ready", clients: message.payload.clients });
        },
        error: (error) => listener({ status: "error", message: error instanceof Error ? error.message : String(error) }),
      });
      return () => {
        stop();
        // Releasing on teardown; nothing waits on the outcome.
        void subscription.release().catch(() => {});
      };
    },
    createDirectory: async (input) =>
      strip(await client.createDirectory({ cwd: input.cwd, parentPath: input.parentPath, name: input.name })) as FileEntryResponse,
    deleteEntry: async (input) => strip(await client.deleteEntry(input)) as FileDeleteResponse,
    getDirectorySuggestions: async (input) => {
      const payload = await client.getDirectorySuggestions(input);
      return { directories: payload.directories ?? [], entries: payload.entries ?? [], error: payload.error ?? null };
    },
    requestDownloadToken: async (cwd, path) => strip(await client.requestDownloadToken(cwd, path)) as DownloadTokenResponse,
    gitRepos: (directory, options) => client.listGitRepos(directory, options),
    gitStatus: (directory) => client.getGitStatus(directory),
    gitUnreachableCommits: (directory) => client.getUnreachableCommits(directory),
    gitDiff: (input) => client.getGitDiff(input),
    gitBranches: (directory, options) => client.listGitBranches(directory, options),
    gitCommits: (directory, options) => client.listGitCommits(directory, options),
    gitCommitDiff: (directory, sha) => client.getGitCommitDiff(directory, sha),
    gitStage: async (directory, input) => ({ error: (await client.stageGitPaths(directory, input)).error ?? null }),
    gitUnstage: async (directory, input) => ({ error: (await client.unstageGitPaths(directory, input)).error ?? null }),
    gitDiscard: async (directory, input) => ({ error: (await client.discardGitPaths(directory, input)).error ?? null }),
    gitCommit: (directory, input) => client.commitGitChanges(directory, input),
    gitCheckoutBranch: (directory, input) => client.checkoutGitBranch(directory, input),
    gitStash: async (directory, input) => {
      const { error, entry } = await client.stashGitChanges(directory, input);
      return { error: error ?? null, entry: entry ?? null };
    },
    gitSync: (directory, action) => client.syncGit(directory, action),
    subscribeFile: async (input, onUpdate) => {
      const subscription = await client.subscribeFile(input, (version) => onUpdate(version as FileVersion));
      return { initial: subscription.initial as FileVersion, unsubscribe: () => subscription.unsubscribe() };
    },
    sendHeartbeat: (payload) => client.sendHeartbeat(payload),
    subscribeHeartbeatTick: (listener, intervalMs) => client.subscribeHeartbeatTick(listener, intervalMs),
    subscribeConnectionStatus: (listener) =>
      client.subscribeConnectionStatus((state) => listener(state.status === "connected")),
    subscribeCompletionNotifications: (listener) =>
      client.on("notifications.completion", (message) => listener(message.payload)),
    subscribeBoardNotifications: (listener) => client.on("notifications.board", (message) => listener(message.payload)),
    eventsState: () => tunnelState(client.opencode.getState()),
    onEventsState: (listener) => client.opencode.subscribeState((state) => listener(tunnelState(state))),
    retryEvents: () => client.opencode.retryEvents(),
  };
}

function tunnelState(state: { events: { status: string; error?: unknown }; versionMismatch: string | null }): EventsTunnelState {
  const events = state.events;
  if (events.status === "failed") {
    const error = events.error as { code?: unknown; message?: unknown } | undefined;
    return {
      events: {
        status: "failed",
        error: {
          code: typeof error?.code === "string" ? error.code : "unknown",
          message: typeof error?.message === "string" ? error.message : "The event subscription was refused.",
        },
      },
      versionMismatch: state.versionMismatch,
    };
  }
  const status = events.status as Exclude<EventsTunnelState["events"]["status"], "failed">;
  return { events: { status }, versionMismatch: state.versionMismatch };
}

/** A response payload without its `requestId`; rename/duplicate/delete keep `path` as sent. */
function strip<T extends { requestId?: string }>(payload: T): Omit<T, "requestId"> {
  const { requestId: _requestId, ...rest } = payload;
  return rest;
}

/** `ws(s)://host:port/ws` → `http(s)://host:port` (credentials dropped), as the app's download target. */
export function httpOriginOf(wsUrl: string): string | null {
  try {
    const url = new URL(wsUrl);
    const protocol = url.protocol === "wss:" ? "https:" : url.protocol === "ws:" ? "http:" : url.protocol;
    if (protocol !== "http:" && protocol !== "https:") return null;
    return `${protocol}//${url.host}`;
  } catch {
    return null;
  }
}
