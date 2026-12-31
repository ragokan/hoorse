import { TESTED_OPENCODE_VERSION } from "@hoorse/protocol/opencode-version";
// An in-memory fake of a Hoorse daemon's OpenCode tunnel: it answers the native routes and
// opencode-improved RPCs the stores use, emits events (and applies them to its own state with
// the real reducer, so re-reads agree), and fakes files, git and "done" marks. The
// stores run unchanged on top of it.
import type { MarkAction, MarkRow } from "../api";
import { compareText } from "../collate";
import { createMessageID } from "../ids";
import { applySessionEvent, type TimelineState } from "../model/reducer";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import type {
  ConnectedClientsState,
  DirectoryListing,
  DirectorySuggestions,
  DirectorySuggestionsInput,
  DownloadTokenResponse,
  EventDemand,
  EventFrame,
  EventsHandle,
  FileContent,
  FileDeleteResponse,
  FileEntryResponse,
  FileSubscription,
  FileVersion,
  EventsTunnelState,
  HostTransport,
  OpenCodeCall,
  OpenCodeCallResult,
  BoardNotification,
  CompletionNotification,
  HeartbeatPayload,
} from "../transport";
import type {
  CommandInfo,
  FormInfo,
  InboxItem,
  SkillInfo,
  MessageInfo,
  OpenCodeEvent,
  PermissionRequest,
  PromptFile,
  SessionInfo,
  StoredFileAttachment,
} from "../types";
import { fixtureTokens } from "./builders";
import { FIXTURE_CONTROL, FIXTURE_HOME, type FixtureSnapshot } from "./data";
import { FakeGit, FakeGitError } from "./fake-git";
import { MESSAGE_CHUNK_LIMIT, MESSAGE_CONTENT_LIMIT } from "../model/message-index";
import { bytesToBase64 } from "../stores/services";

export interface FakeTransportOptions {
  /** Delay of every call (ms). */
  latencyMs?: number;
  /** Stream a reply after each prompt (default true). */
  autoReply?: boolean;
  /** Delay between streamed events (ms). */
  streamDelayMs?: number;
  serverId?: string;
  marksSnapshotError?: Error | null;
}

/**
 * A route ahead of the fixture's own (see `FakeTransport.addRoute`). Answer with a result, or
 * return undefined to let the call through. `next()` answers the call as the rest of the chain
 * would (once, however often it is called), so a route can edit that answer.
 */
export type FakeRoute = (
  call: OpenCodeCall,
  next: () => Promise<OpenCodeCallResult>,
) => OpenCodeCallResult | undefined | Promise<OpenCodeCallResult | undefined>;

/** A background job as the fake lists it (`experimental.job.list`; JobInfo's fields per kind). */
export interface FakeJob {
  id: string;
  kind: string;
  status: string;
  sessionID: string;
  title?: string;
  time?: { started: number; completed?: number };
  [key: string]: unknown;
}

/** A shell (`shell.get`; `output` is what `shell.output` pages through, a character per byte). */
export interface FakeShell {
  status: "running" | "exited" | "timeout" | "killed";
  command: string;
  time: { started: number; completed?: number };
  exit?: number;
  file: string;
  output: string;
}

/**
 * A plugin RPC handler ahead of the fixture's own (see `FakeTransport.addRpcHandler`): `{ output }`
 * answers `POST /api/rpc/opencode-improved/<method>`, undefined lets it through. `directory` is
 * the call's `location[directory]`.
 */
export type FakeRpcHandler = (
  method: string,
  input: any,
  directory: string | undefined,
) => { output: unknown } | undefined | Promise<{ output: unknown } | undefined>;

/** Thrown by a route or handler to answer with an error: `body` as JSON with `status`. */
export class FakeCallError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    message = `Fake call failed with ${status}`,
  ) {
    super(message);
    this.name = "FakeCallError";
  }
}

const RPC_PREFIX = "/api/rpc/opencode-improved/";
/** The most chats the daemon lets a host pin. */
export const MAX_PINS = 20;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(data: unknown, status = 200): OpenCodeCallResult {
  return { status, headers: { "content-type": "application/json" }, body: { encoding: "json", data } };
}
function empty(): OpenCodeCallResult {
  return { status: 204, headers: {}, body: { encoding: "empty" } };
}
function eventID() {
  return `evt_${createMessageID().slice(4)}`;
}
function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** The user message `streamTurn` starts a turn with. */
const PROMPT_TEXT = "Run the tests and fix what fails.";
const REPLY_TEXT =
  "Done. I updated the retry loop and ran the suite:\n\n- `backoff()` now uses full jitter\n- `deliver()` loops up to `maxAttempts`\n\n```ts\nfor (let attempt = 0; attempt <= maxAttempts; attempt++) {\n  const response = await fetch(url, init);\n  if (response.ok) return response;\n  await sleep(backoff(attempt));\n}\n```";

export class FakeTransport implements HostTransport {
  openCodeVersion: string | null = TESTED_OPENCODE_VERSION;
  readonly sessions = new Map<string, SessionInfo>();
  readonly archived = new Map<string, SessionInfo>();
  readonly active = new Set<string>();
  readonly timelines = new Map<string, TimelineState>();
  permissions: PermissionRequest[];
  forms: FormInfo[];
  done: FixtureSnapshot["done"];
  pins: NonNullable<FixtureSnapshot["pins"]>;
  marksSnapshotError: Error | null;
  marksSnapshotReads = 0;
  /** `work.state` answers by session id (seeded by `seedWorkFixture`; a test may swap an entry). */
  readonly workStates = new Map<string, import("@hoorse/protocol/work").WorkStateResponse>();
  private markRevision = 0;
  /** Every pin request the stores made, as `[sessionID, pinned]`. */
  readonly pinRequests: [string, boolean][] = [];
  /** Every move request the stores made, as `[sessionID, pinnedAt]`. */
  readonly moveRequests: [string, number][] = [];
  /** Every call the stores made (for tests). */
  readonly calls: OpenCodeCall[] = [];
  /** Every call's abort signal, in order (tests assert a superseding read cancels the one it replaces). */
  readonly callSignals: Array<{ method: string; path: string; signal: AbortSignal | undefined }> = [];
  /** Every event emitted (for tests). */
  readonly emitted: OpenCodeEvent[] = [];
  /** Every client-activity heartbeat sent (for tests). */
  readonly heartbeats: HeartbeatPayload[] = [];
  private readonly heartbeatTickListeners = new Set<() => void>();
  private readonly connectionListeners = new Set<(connected: boolean) => void>();
  private readonly completionListeners = new Set<(message: CompletionNotification) => void>();
  private readonly boardListeners = new Set<(message: BoardNotification) => void>();
  /** Whether the fake link reads connected (presence heartbeats send only then). */
  connected = true;
  readonly serverId: string;
  latencyMs: number;
  autoReply: boolean;
  streamDelayMs: number;

  private readonly listeners = new Set<(frame: EventFrame) => void>();
  /** True between a `disconnected` frame and the next `reset`/`resumed`: events change host state but reach no listener. */
  private eventsDisconnected = false;
  /** Worktrees `createWorktree` made, by project: worktree.list rows that no project's `sandboxes` name. */
  readonly linkedWorktrees = new Map<string, string[]>();
  /** Worktree folders with uncommitted files: removing one needs `force`. */
  readonly dirtyWorktrees = new Set<string>();
  private readonly turns = new Map<string, { cancelled: boolean }>();
  /** Set while `holdTurns` holds every turn after its start. */
  private held: { gate: Promise<void>; release: () => void } | null = null;
  /** Folders created empty (other folders exist because files are in them). */
  private readonly emptyDirs = new Set<string>();
  private readonly mtimes = new Map<string, number>();
  private readonly revisions = new Map<string, number>();
  private readonly watchers = new Set<{ file: string; notify(): void }>();
  /** Issued download tokens → absolute path. */
  readonly downloadTokens = new Map<string, string>();
  /** Background jobs (`experimental.job.list`): shells, subagents, images, videos, scripts. */
  jobs: FakeJob[] = [];
  /** Shells by id (`shell.get`, `shell.output`). */
  readonly shells = new Map<string, FakeShell>();
  /** `experimental.job.cancel` calls (job ids). */
  readonly cancelledJobs: string[] = [];
  /** `session.background` calls (session ids). */
  readonly backgrounded: string[] = [];
  /** `shell.get` / `shell.output` reads: the shell, the folder asked at and the output cursor. */
  readonly shellReads: { id: string; directory: string | undefined; cursor?: number }[] = [];
  /** Folders `location.get` reports as gone. */
  readonly missingFolders = new Set<string>();
  /** Location spellings that resolve to another folder (symlinks, aliases). */
  readonly folderAliases = new Map<string, string>();
  /** `sessions.question_audience` answers; unset sessions are delegated when they have an edge. */
  readonly audiences = new Map<string, boolean | Error>();
  /** Hidden project ids (`projects.hidden.list`, `projects.hide`). */
  hiddenProjectIDs: string[] = [];
  private hiddenRev = 1;
  /** Routes that fail (`"GET /api/session"` → error), e.g. to make the session list unreadable. */
  readonly failures = new Map<string, Error>();
  /** `session.generate` calls (/btw). */
  readonly generations: { sessionID: string; prompt: string }[] = [];
  /**
   * Scripted `session.generate` answers (/btw): each call shifts one. `"empty"` is OpenCode's 200 with
   * `text: ""` and tokens spent (it answered without a text part: reasoning or a tool call);
   * `{ error }` is its 503 ServiceUnavailableError body. Unset falls back to the fixture's text.
   */
  readonly generateScript: Array<"empty" | { error: string }> = [];
  /** `session.fork` calls: the source, its `before` and the fork's id. */
  readonly forks: { sessionID: string; before?: string; forkID: string }[] = [];
  /** `session.revert.stage` calls. */
  readonly reverts: { sessionID: string; messageID: string; files: boolean }[] = [];
  /** Message page reads asking for more than this fail as the tunnel's `too_large` (unset: never). */
  messagePageMaxLimit: number | undefined;
  /** Messages too large for the tunnel: a `message.list` page with one fails as `too_large`. */
  readonly tooLargeMessages = new Set<string>();
  /** Messages the message index lists as over 32 MiB (no content: the client shows a placeholder). */
  readonly oversizeMessages = new Set<string>();
  /** `annotations.apply` calls: the session and its ops. */
  readonly annotationCalls: { sessionID: string; ops: unknown[] }[] = [];
    /** `sessions.message_index` calls (with `content` for a chunk read). */
  readonly messageIndexCalls: { sessionID: string; cursor?: string; content?: { id: string; offset: number } }[] = [];
  private tunnel: EventsTunnelState = { events: { status: "live" }, versionMismatch: null };
  private readonly tunnelListeners = new Set<(state: EventsTunnelState | null) => void>();
  /** `retryEvents()` calls (a refused subscription's Retry). */
  eventRetries = 0;
  /**
   * The plugin's Claude pool (`ccproxy.quota.get`): a quota, an Error to refuse with, or null for
   * a plugin without the method (the default; an older host).
   */
  ccProxyQuota: unknown = null;
  /** `ccproxy.quota.get` calls. */
  ccProxyQuotaReads = 0;
  /** The plugin's `openkodo.usage.get` quota: Go meters, an Error to refuse with, or null (the default: no key). */
  openKodoUsage: unknown = null;
  /**
   * What `GET /api/experimental/usage/limits` answers: a reply object (a `go` reading, a `data: null`
   * no-workspace reply, a reply without `go`), an Error to refuse with, or null (the default: not
   * signed in, `data: null`). Set it from a dev entry to show OpenCode in the strip or the card.
   */
  openCodeUsageLimits: unknown = null;
  /** `GET /api/experimental/usage/limits` calls. */
  openCodeUsageReads = 0;
  /** `GET /api/command` at every folder. */
  commands: CommandInfo[] = [
    { name: "review", description: "Review the working tree" },
    { name: "init", description: "Write AGENTS.md for this project" },
  ];
  /** `GET /api/skill` at every folder. */
  skills: SkillInfo[] = [
    {
      id: "frontend-design",
      name: "frontend-design",
      description: "Visual design direction",
      path: `${FIXTURE_HOME}/.config/opencode/skills/frontend-design/SKILL.md`,
      content: "",
    },
  ];
  /**
   * The window `GET /api/experimental/session/:id/context/usage` reports, by session. A session without one gets its
   * last assistant's prompt against its model's window, compacting 15 % (at least 16k) short of it, as OpenCode does.
   */
  readonly contextWindows = new Map<string, { measured: number; limit: number; compactionTrigger?: number }>();
  /** `GET …/context/usage` calls (session ids). */
  readonly contextUsageReads: string[] = [];
  /** `POST /api/session/:id/command` calls, as sent. */
  readonly commandRuns: { sessionID: string; name: string; text: string; files?: PromptFile[]; skills?: unknown[]; delivery?: string }[] = [];
  /** `POST /api/session/:id/compact` calls (/compact), as sent. */
  readonly compactions: { sessionID: string }[] = [];
  /** Uploads (`uploadFile`): stored under `~/.hoorse/uploads` like the daemon's upload folder. */
  readonly uploads: { fileName: string; mimeType: string; size: number; path: string }[] = [];
  /** The daemon's upload refusal (`{ file: null, error }`), or null to accept. */
  uploadError: string | null = null;
  /** The folders' git: native VCS routes in the daemon's shape (`fake.git.repo(folder)`, `fake.git.update(folder, change)`). */
  readonly git: FakeGit = new FakeGit(
    (type, directory) => this.emit(type, {}, { location: { directory } }),
    (directory) => directory === FIXTURE_HOME || directory === "/" || directory === FIXTURE_CONTROL,
  );
  /** Sessions whose folder cannot be inspected: their archive offers local recovery (`scope: "local"`). */
  readonly archiveRecovery = new Set<string>();
  /** Fields merged into a session's archive inspection (legacy lists, a forced `recovery`). */
  readonly archiveInspectionExtra: Record<string, Record<string, unknown>> = {};
  /** Stored originals (`GET /api/experimental/media/{hash}`): a `media:<hash>` image's bytes as base64. */
  readonly media = new Map<string, { mime: string; data: string }>();
  /** Media hashes answered 413 (the daemon's too-large refusal). */
  readonly tooLargeMedia = new Set<string>();
  /**
   * The host's connected clients (Settings → Host → Devices): this Mac (the caller), then
   * an iPad over Tailscale. Change it with `setConnectedClients`.
   */
  connectedClients: ConnectedClient[] = fixtureConnectedClients(Date.now());
  private readonly clientsListeners = new Set<(state: ConnectedClientsState) => void>();
  /** Open Devices subscriptions (the daemon keeps one per socket). */
  connectedClientSubscriptions = 0;

  gitRepos(directory: string, options?: { refresh?: boolean }) {
    return Promise.resolve(this.git.logRead("repos", directory, this.git.repos(directory, options)));
  }
  gitStatus(directory: string) {
    return Promise.resolve(this.git.logRead("status", directory, this.git.status(directory)));
  }
  gitUnreachableCommits(directory: string) {
    return Promise.resolve(this.git.unreachableCommits(directory));
  }
  gitDiff(input: { directory: string; path: string; originalPath?: string; staged: boolean; context?: number; ignoreWhitespace?: boolean }) {
    return Promise.resolve(this.git.diff(input));
  }
  gitBranches(directory: string, options?: { search?: string; limit?: number }) {
    return Promise.resolve(this.git.branches(directory, options));
  }
  gitCommits(directory: string, options?: { base?: string; limit?: number }) {
    return Promise.resolve(this.git.logRead("commits", directory, this.git.commits(directory), options?.limit));
  }
  gitCommitDiff(directory: string, sha: string) {
    return Promise.resolve(this.git.commitDiff(directory, sha));
  }
  gitStage(directory: string, input: { paths?: string[]; all?: boolean }) {
    return Promise.resolve(this.git.stage(directory, input));
  }
  gitUnstage(directory: string, input: { paths?: string[]; all?: boolean }) {
    return Promise.resolve(this.git.unstage(directory, input));
  }
  gitDiscard(directory: string, input: { paths: string[]; untracked?: boolean; staged?: boolean }) {
    return Promise.resolve(this.git.discard(directory, input));
  }
  gitCommit(directory: string, input: { message: string; amend?: boolean }) {
    return Promise.resolve(this.git.commit(directory, input));
  }
  gitCheckoutBranch(directory: string, input: { branch: string; create?: boolean; startPoint?: string }) {
    return Promise.resolve(this.git.checkoutBranch(directory, input));
  }
  gitStash(directory: string, input: { action: "push" | "pop" | "find"; message?: string; entry?: string }) {
    return Promise.resolve(this.git.stash(directory, input));
  }
  gitSync(directory: string, action: "fetch" | "pull" | "push") {
    return Promise.resolve(this.git.sync(directory, action));
  }
  /** `DaemonClient.observeConnectedClients`: the list after a beat, then each change. */
  observeConnectedClients(listener: (state: ConnectedClientsState) => void): () => void {
    this.clientsListeners.add(listener);
    this.connectedClientSubscriptions++;
    let open = true;
    queueMicrotask(() => {
      if (open) listener(this.clientsState());
    });
    return () => {
      if (!open) return;
      open = false;
      this.clientsListeners.delete(listener);
      this.connectedClientSubscriptions--;
    };
  }

  /** Replaces the connected clients; open subscriptions get the new list. */
  setConnectedClients(clients: ConnectedClient[]) {
    this.connectedClients = clients;
    for (const listener of [...this.clientsListeners]) listener(this.clientsState());
  }

  private clientsState(): ConnectedClientsState {
    return { status: "ready", clients: this.connectedClients.map((client) => ({ ...client })) };
  }

  constructor(
    readonly data: FixtureSnapshot,
    options: FakeTransportOptions = {},
  ) {
    this.serverId = options.serverId ?? "srv_fixture";
    this.latencyMs = options.latencyMs ?? 0;
    this.autoReply = options.autoReply ?? true;
    this.streamDelayMs = options.streamDelayMs ?? 40;
    for (const session of data.sessions) this.sessions.set(session.id, session);
    for (const session of data.archived) this.archived.set(session.id, session);
    for (const id of data.active) this.active.add(id);
    for (const [id, messages] of Object.entries(data.messages)) this.timelines.set(id, { messages, pending: [], info: this.sessions.get(id) });
    for (const [id, pending] of Object.entries(data.inbox)) {
      const current = this.timelines.get(id) ?? { messages: [], pending: [], info: this.sessions.get(id) };
      this.timelines.set(id, { ...current, pending });
    }
    this.permissions = [...data.permissions];
    this.forms = [...data.forms];
    this.done = [...data.done];
    this.pins = [...(data.pins ?? [])];
    this.marksSnapshotError = options.marksSnapshotError ?? null;
  }

  // ---- HostTransport ----

  async call(input: OpenCodeCall, options?: { signal?: AbortSignal; share?: boolean }): Promise<OpenCodeCallResult> {
    this.calls.push(input);
    this.callSignals.push({ method: input.method, path: input.path, signal: options?.signal });
    if (this.latencyMs) await sleep(this.latencyMs);
    else await Promise.resolve();
    if (input.method === "GET" && input.path === "/api/info" && this.openCodeVersion === null)
      throw Object.assign(new Error("OpenCode is unavailable"), { code: "opencode_unavailable" });
    const failure = this.failures.get(`${input.method} ${input.path}`);
    if (failure) throw failure;
    return this.answer(input, 0);
  }

  // ---- extension points (ext fixtures) ----

  private readonly extraRoutes: FakeRoute[] = [];
  private readonly rpcHandlers: FakeRpcHandler[] = [];

  /**
   * Adds a route ahead of the fixture's own; routes run in the order added, then RPC handlers, then
   * the fixture. Calls stay recorded in `calls` and keep `latencyMs` and `failures`. Throw
   * `FakeCallError` to answer with an error body. Returns the removal.
   */
  addRoute(route: FakeRoute): () => void {
    this.extraRoutes.push(route);
    return () => {
      const at = this.extraRoutes.indexOf(route);
      if (at >= 0) this.extraRoutes.splice(at, 1);
    };
  }

  /**
   * Adds a plugin RPC handler ahead of the fixture's own (after the routes); handlers run in the
   * order added. Throw `FakeCallError` to refuse. Returns the removal.
   */
  addRpcHandler(handler: FakeRpcHandler): () => void {
    this.rpcHandlers.push(handler);
    return () => {
      const at = this.rpcHandlers.indexOf(handler);
      if (at >= 0) this.rpcHandlers.splice(at, 1);
    };
  }

  /** Answers through routes `index`…, the RPC handlers and the fixture; refusals become responses. */
  private async answer(input: OpenCodeCall, index: number): Promise<OpenCodeCallResult> {
    try {
      const route = this.extraRoutes[index];
      if (route) {
        let forwarded: Promise<OpenCodeCallResult> | undefined;
        const next = () => (forwarded ??= this.answer(input, index + 1));
        return (await route(input, next)) ?? (await next());
      }
      if (this.rpcHandlers.length && input.method === "POST" && input.path.startsWith(RPC_PREFIX)) {
        const raw = input.query?.["location[directory]"];
        const directory = Array.isArray(raw) ? raw[0] : raw;
        const method = input.path.slice(RPC_PREFIX.length);
        const body = input.body as { input?: unknown } | undefined;
        for (const handler of [...this.rpcHandlers]) {
          const answer = await handler(method, body?.input, directory);
          if (answer) return json(answer);
        }
      }
      return this.route(input);
    } catch (error) {
      if (error instanceof HttpError)
        return json({ name: error.status === 404 ? "NotFoundError" : "BadRequest", data: { message: error.message } }, error.status);
      if (error instanceof FakeGitError) return json(error.body, error.status);
      if (error instanceof FakeCallError) return json(error.body, error.status);
      throw error;
    }
  }

  events(_demand: EventDemand, listener: (frame: EventFrame) => void): EventsHandle {
    this.listeners.add(listener);
    return { update() {}, release: () => this.listeners.delete(listener) };
  }

  // ---- files (the daemon's file service: listings as the installed daemon's OpenCode-backed
  // native list sends them, reads/versions/mutations as packages/server/src/server/file-explorer/
  // service.ts does) ----

  async listDirectory(cwd: string, path: string): Promise<DirectoryListing> {
    if (this.latencyMs) await sleep(this.latencyMs);
    const root = normalizeAbsolute(cwd);
    if (root === FIXTURE_HOME || root === "/") throw fileError("Only folders inside a project can be listed");
    const listed = normalizeListed(path);
    const dir = listed.startsWith("/") ? normalizeAbsolute(listed) : listed === "." ? root : `${root}/${listed}`;
    if (this.fileAt(dir) !== undefined) throw fileError("Requested path is not a directory", "not_a_directory");
    if (!this.isDirectory(dir)) throw fileError("Requested path does not exist", "not_found");
    const entries = this.children(dir)
      .sort((a, b) => (a.kind === b.kind ? compareText(a.name, b.name) : a.kind === "directory" ? -1 : 1))
      .map((entry) => ({
        name: entry.name,
        path: listed === "." ? entry.name : `${listed}/${entry.name}`,
        kind: entry.kind,
      }));
    return { path: listed, entries };
  }

  async statPath(cwd: string, path: string): Promise<"file" | "directory"> {
    if (this.latencyMs) await sleep(this.latencyMs);
    const home = path === "~" || path.startsWith("~/");
    const target = this.resolve(cwd, home ? `${FIXTURE_HOME}${path.slice(1)}` : path);
    if (this.fileAt(target) !== undefined) return "file";
    if (this.isDirectory(target)) return "directory";
    throw fileError("Requested path does not exist", "not_found");
  }

  async readFile(
    cwd: string,
    path: string,
    maxBytes?: number,
    onProgress?: (receivedBytes: number, totalBytes: number) => void,
  ): Promise<FileContent> {
    if (this.latencyMs) await sleep(this.latencyMs);
    const file = this.resolve(cwd, path);
    const bytes = this.fileAt(file);
    if (bytes === undefined) {
      if (this.isDirectory(file)) throw fileError("Requested path is not a file");
      throw fileError("Requested path does not exist", "not_found");
    }
    const type = sniffFileType(file, bytes);
    const limited = maxBytes !== undefined ? bytes.slice(0, maxBytes) : bytes;
    onProgress?.(limited.byteLength, bytes.length);
    return {
      bytes: limited,
      mime: type.mimeType,
      size: bytes.length,
      path: this.relative(cwd, file),
      kind: type.kind,
      modifiedAt: new Date(this.mtime(file)).toISOString(),
      revision: this.revision(file),
    };
  }

  /** `createDirectory` calls, as sent. */
  readonly directoryCreates: { cwd: string; parentPath: string; name: string }[] = [];

  /** `DaemonClient.createDirectory` (Add project's New directory). */
  async createDirectory(input: { cwd: string; parentPath: string; name: string }): Promise<FileEntryResponse> {
    this.directoryCreates.push(input);
    await this.fileLatency();
    const reply = (path: string | null, error: string | null): FileEntryResponse => ({
      cwd: input.cwd,
      parentPath: input.parentPath,
      path,
      success: error === null,
      error,
    });
    const name = input.name.trim();
    const invalid = invalidEntryName(name);
    if (invalid) return reply(null, invalid);
    const parent = this.resolve(input.cwd, input.parentPath);
    if (this.fileAt(parent) !== undefined) return reply(null, "Parent path is not a directory");
    if (!this.isDirectory(parent)) return reply(null, `ENOENT: no such file or directory, stat '${parent}'`);
    const target = `${parent}/${name}`;
    if (this.exists(target)) return reply(null, `"${name}" already exists`);
    this.emptyDirs.add(target);
    return reply(this.relative(input.cwd, target), null);
  }

  /** `deleteEntry` calls, as sent. */
  readonly fileDeletes: { cwd: string; path: string }[] = [];
  /** When set, `deleteEntry` refuses with this message (dev/tests). */
  deleteError: string | null = null;

  /** `DaemonClient.deleteEntry` (Files' Delete): the daemon's folder-root, outside-root and missing checks. */
  async deleteEntry(input: { cwd: string; path: string }): Promise<FileDeleteResponse> {
    this.fileDeletes.push(input);
    await this.fileLatency();
    const reply = (error: string | null): FileDeleteResponse => ({
      cwd: input.cwd,
      path: input.path,
      success: error === null,
      error,
    });
    if (this.deleteError) return reply(this.deleteError);
    const root = normalizeAbsolute(input.cwd);
    const target = this.resolve(input.cwd, input.path);
    if (target === root) return reply("Cannot delete the project root");
    if (!target.startsWith(root === "/" ? "/" : root + "/")) return reply("Access outside of the folder is not allowed");
    if (!this.exists(target)) return reply("Requested path does not exist");
    this.removeTree(target);
    return reply(null);
  }

  async getDirectorySuggestions(input: DirectorySuggestionsInput): Promise<DirectorySuggestions> {
    await this.fileLatency();
    const query = input.query.trim().toLowerCase();
    const root = normalizeAbsolute(input.cwd?.trim() || FIXTURE_HOME);
    // The daemon browses the home folder only through an explicit `~` (a blank query lists nothing):
    // its folders as absolute paths, hidden ones left out.
    if (!input.cwd?.trim() && (query === "~" || query === "~/")) {
      const entries = (input.includeDirectories ?? true)
        ? this.children(FIXTURE_HOME)
            .filter((entry) => entry.kind === "directory" && !entry.name.startsWith("."))
            .map((entry) => ({ path: `${FIXTURE_HOME}/${entry.name}`, kind: "directory" as const }))
            .sort((a, b) => compareText(a.path, b.path))
            .slice(0, input.limit ?? 50)
        : [];
      return { directories: entries.map((entry) => entry.path), entries, error: null };
    }
    if (!query) return { directories: [], entries: [], error: null };
    const includeFiles = input.includeFiles ?? false;
    const includeDirectories = input.includeDirectories ?? true;
    const ranked: { path: string; kind: "file" | "directory"; rank: number; depth: number }[] = [];
    const visit = (dir: string, relative: string) => {
      for (const entry of this.children(dir)) {
        const path = relative ? `${relative}/${entry.name}` : entry.name;
        const absolute = `${dir}/${entry.name}`;
        if (entry.kind === "directory") visit(absolute, path);
        if (entry.kind === "directory" ? !includeDirectories : !includeFiles) continue;
        const rank = matchRank(path, entry.name, query, input.matchMode ?? "fuzzy");
        if (rank === null) continue;
        ranked.push({ path: input.cwd ? path : absolute, kind: entry.kind, rank, depth: path.split("/").length });
      }
    };
    if (this.isDirectory(root)) visit(root, "");
    const entries = ranked
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          a.depth - b.depth ||
          (a.kind === b.kind ? 0 : a.kind === "directory" ? -1 : 1) ||
          compareText(a.path, b.path),
      )
      .slice(0, input.limit ?? 50)
      .map(({ path, kind }) => ({ path, kind }));
    return { directories: entries.filter((entry) => entry.kind === "directory").map((entry) => entry.path), entries, error: null };
  }

  async requestDownloadToken(cwd: string, path: string): Promise<DownloadTokenResponse> {
    await this.fileLatency();
    const file = this.resolve(cwd, path);
    const bytes = this.fileAt(file);
    const failed = (error: string): DownloadTokenResponse => ({
      cwd,
      path,
      token: null,
      fileName: null,
      mimeType: null,
      size: null,
      error,
    });
    if (bytes === undefined) return failed(this.isDirectory(file) ? "Requested path is not a file" : "Requested path does not exist");
    const token = `fxdl_${createMessageID().slice(-16)}`;
    this.downloadTokens.set(token, file);
    return {
      cwd,
      path: this.relative(cwd, file),
      token,
      fileName: file.slice(file.lastIndexOf("/") + 1),
      mimeType: sniffFileType(file, bytes).mimeType,
      size: bytes.length,
      error: null,
    };
  }

  async subscribeFile(input: { cwd: string; path: string }, onUpdate: (version: FileVersion) => void): Promise<FileSubscription> {
    await this.fileLatency();
    const file = this.resolve(input.cwd, input.path);
    const watcher = { file, notify: () => onUpdate(this.fileVersion(input.cwd, input.path)) };
    this.watchers.add(watcher);
    return {
      initial: this.fileVersion(input.cwd, input.path),
      unsubscribe: async () => {
        this.watchers.delete(watcher);
      },
    };
  }

  async uploadFile(input: { fileName: string; mimeType: string; bytes: Uint8Array }): Promise<{ path: string }> {
    await this.fileLatency();
    if (this.uploadError) throw new Error(this.uploadError);
    const path = `${FIXTURE_HOME}/.hoorse/uploads/upl_${this.uploads.length + 1}/${input.fileName}`;
    this.putFile(path, input.bytes);
    this.uploads.push({ fileName: input.fileName, mimeType: input.mimeType, size: input.bytes.byteLength, path });
    return { path };
  }

  eventsState(): EventsTunnelState | null {
    return this.tunnel;
  }

  onEventsState(listener: (state: EventsTunnelState | null) => void): () => void {
    this.tunnelListeners.add(listener);
    listener(this.tunnel);
    return () => this.tunnelListeners.delete(listener);
  }

  sendHeartbeat(payload: HeartbeatPayload): void {
    if (this.connected) this.heartbeats.push(payload);
  }

  subscribeHeartbeatTick(listener: () => void): () => void {
    this.heartbeatTickListeners.add(listener);
    return () => {
      this.heartbeatTickListeners.delete(listener);
    };
  }

  /** Fires every registered heartbeat tick (for tests). */
  emitHeartbeatTick(): void {
    for (const listener of [...this.heartbeatTickListeners]) listener();
  }

  subscribeConnectionStatus(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener);
    listener(this.connected);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  /** Sets the fake connection state and notifies its listeners (for tests). */
  setConnected(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    for (const listener of [...this.connectionListeners]) listener(connected);
  }

  subscribeCompletionNotifications(listener: (message: CompletionNotification) => void): () => void {
    this.completionListeners.add(listener);
    return () => {
      this.completionListeners.delete(listener);
    };
  }

  /** Delivers a daemon completion announcement, as the daemon would after settling (for tests). */
  emitCompletion(message: CompletionNotification): void {
    for (const listener of [...this.completionListeners]) listener(message);
  }

  subscribeBoardNotifications(listener: (message: BoardNotification) => void): () => void {
    this.boardListeners.add(listener);
    return () => {
      this.boardListeners.delete(listener);
    };
  }

  /** Delivers a daemon Board alert, as the daemon would after a My work read (for tests). */
  emitBoardNotification(message: BoardNotification): void {
    for (const listener of [...this.boardListeners]) listener(message);
  }

  /**
   * A worktree an agent made with OpenCode's worktree.create (the app makes none): `<project>-worktrees/<name>`. As in
   * OpenCode 2.6.3/2.6.4 the project's `sandboxes` stay as they were: only worktree.list shows the new folder.
   */
  createWorktree(projectID: string, name: string): string {
    const project = this.data.projects.find((entry) => entry.id === projectID);
    if (!project) throw new Error(`Project not found: ${projectID}`);
    const directory = `${project.canonical}-worktrees/${name}`;
    this.linkedWorktrees.set(project.id, [...(this.linkedWorktrees.get(project.id) ?? []), directory]);
    this.emit("worktree.updated", { projectID: project.id });
    return directory;
  }

  retryEvents(): boolean {
    // The tunnel joins a retry already on its way (tunnel.ts `retryEvents`).
    if (this.tunnel.events.status === "subscribing") return true;
    if (this.tunnel.events.status !== "failed") return false;
    this.eventRetries++;
    this.setEventsState({ status: "live" });
    return true;
  }

  /**
   * Sets the event stream's state as the daemon tunnel would: `upstream_down` (OpenCode
   * unreachable), `failed` with an error code (a refused subscription), `live`, …
   */
  setEventsState(events: EventsTunnelState["events"], versionMismatch = this.tunnel.versionMismatch) {
    this.tunnel = { events, versionMismatch };
    for (const listener of [...this.tunnelListeners]) listener(this.tunnel);
  }

  /** OpenCode reports an unsupported version (`null` clears it). */
  setVersionMismatch(message: string | null) {
    this.setEventsState(this.tunnel.events, message);
  }

  /** Changes a file as another program would (watchers get the new version). `null` deletes it. */
  touchFile(path: string, content: string | Uint8Array | null) {
    if (content === null) this.removeTree(path);
    else this.putFile(path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }

  /** The current version of a file, as `fs.file.subscribe` reports it. */
  fileVersion(cwd: string, path: string): FileVersion {
    const file = this.resolve(cwd, path);
    const bytes = this.fileAt(file);
    if (bytes === undefined) {
      if (this.isDirectory(file)) return { status: "error", cwd, path, error: "Requested path is not a file" };
      return { status: "missing", cwd, path };
    }
    const type = sniffFileType(file, bytes);
    return {
      status: "ready",
      cwd,
      path: this.relative(cwd, file),
      size: bytes.length,
      modifiedAt: new Date(this.mtime(file)).toISOString(),
      revision: this.revision(file),
      kind: type.kind,
      mimeType: type.mimeType,
    };
  }

  private async fileLatency() {
    if (this.latencyMs) await sleep(this.latencyMs);
    else await Promise.resolve();
  }

  private binary(): Record<string, Uint8Array> {
    if (!this.data.binaryFiles) this.data.binaryFiles = {};
    return this.data.binaryFiles;
  }

  /** A file's bytes (text files are kept as strings in `data.files`). */
  private fileAt(path: string): Uint8Array | undefined {
    const text = this.data.files[path];
    if (text !== undefined) return new TextEncoder().encode(text);
    return this.data.binaryFiles?.[path];
  }

  private isDirectory(path: string): boolean {
    if (this.emptyDirs.has(path)) return true;
    const prefix = `${path}/`;
    return (
      Object.keys(this.data.files).some((file) => file.startsWith(prefix)) ||
      Object.keys(this.data.binaryFiles ?? {}).some((file) => file.startsWith(prefix)) ||
      [...this.emptyDirs].some((dir) => dir.startsWith(prefix))
    );
  }

  private exists(path: string): boolean {
    return this.fileAt(path) !== undefined || this.isDirectory(path);
  }

  private children(dir: string): { name: string; kind: "file" | "directory" }[] {
    const prefix = `${dir.replace(/\/+$/, "")}/`;
    const entries = new Map<string, "file" | "directory">();
    const add = (path: string, isFile: boolean) => {
      if (!path.startsWith(prefix)) return;
      const [head, ...tail] = path.slice(prefix.length).split("/");
      if (!head) return;
      if (tail.length || !isFile) entries.set(head, "directory");
      else if (!entries.has(head)) entries.set(head, "file");
    };
    for (const file of Object.keys(this.data.files)) add(file, true);
    for (const file of Object.keys(this.data.binaryFiles ?? {})) add(file, true);
    for (const empty of this.emptyDirs) add(empty, false);
    return [...entries].map(([name, kind]) => ({ name, kind }));
  }

  private mtime(path: string): number {
    return this.mtimes.get(path) ?? this.data.now - 3_600_000;
  }

  private revision(path: string): string {
    const bytes = this.fileAt(path);
    return `fx:${this.revisions.get(path) ?? 0}:${bytes?.length ?? 0}:${this.mtime(path)}`;
  }

  private putFile(path: string, bytes: Uint8Array) {
    const parent = parentOf(path);
    this.emptyDirs.delete(path);
    for (const dir of [...this.emptyDirs]) if (parent === dir || parent.startsWith(`${dir}/`)) this.emptyDirs.delete(dir);
    const text = isLikelyBinary(bytes) || !isValidUtf8(bytes) ? null : new TextDecoder().decode(bytes);
    if (text !== null && !IMAGE_MIME_TYPES[extensionOf(path)] && !BINARY_MIME_TYPES[extensionOf(path)]) {
      this.data.files[path] = text;
      delete this.data.binaryFiles?.[path];
    } else {
      this.binary()[path] = bytes;
      delete this.data.files[path];
    }
    // Strictly increasing, so a save always changes modifiedAt.
    this.mtimes.set(path, Math.max(Date.now(), this.mtime(path) + 1));
    this.revisions.set(path, (this.revisions.get(path) ?? 0) + 1);
    this.notifyFiles([path]);
  }

  private removeTree(target: string) {
    const touched: string[] = [];
    const inside = (path: string) => path === target || path.startsWith(`${target}/`);
    for (const store of [this.data.files, this.binary()] as Record<string, string | Uint8Array>[])
      for (const path of Object.keys(store))
        if (inside(path)) {
          delete store[path];
          touched.push(path);
        }
    for (const dir of [...this.emptyDirs]) if (inside(dir)) this.emptyDirs.delete(dir);
    this.keepParent(target);
    this.notifyFiles(touched);
  }

  /** A folder outlives its last entry. */
  private keepParent(path: string) {
    const parent = parentOf(path);
    if (parent && parent !== "/" && !this.isDirectory(parent)) this.emptyDirs.add(parent);
  }

  private notifyFiles(paths: readonly string[]) {
    if (!paths.length) return;
    const changed = new Set(paths);
    for (const watcher of [...this.watchers]) if (changed.has(watcher.file)) watcher.notify();
  }

  private relative(cwd: string, file: string): string {
    const root = normalizeAbsolute(cwd);
    if (file === root) return ".";
    return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;
  }

  private mark(sessionID: string): MarkRow {
    return {
      sessionID,
      pinnedAt: this.pins.find((entry) => entry.sessionID === sessionID)?.pinnedAt ?? null,
      doneStay: this.done.find((entry) => entry.sessionID === sessionID)?.stay ?? null,
    };
  }

  private publishMark(sessionID: string) {
    this.emit("rpc.opencode-improved.marks.changed", {
      epoch: this.serverId,
      revision: ++this.markRevision,
      change: this.mark(sessionID),
    });
  }

  private applyMark(sessionID: string, action: MarkAction) {
    const { pinnedAt } = this.mark(sessionID);
    switch (action.op) {
      case "pin.set":
        this.pinRequests.push([sessionID, action.pinned]);
        if ((pinnedAt !== null) === action.pinned) break;
        if (action.pinned) {
          if (this.pins.length >= MAX_PINS) throw new HttpError(400, `Pin at most ${MAX_PINS} chats`);
          this.setPins([...this.pins, { sessionID, pinnedAt: this.pinClock++ }]);
        } else this.clearPin(sessionID);
        break;
      case "pin.move":
        this.moveRequests.push([sessionID, action.pinnedAt]);
        this.setPins(this.pins.map((entry) => entry.sessionID === sessionID ? { ...entry, pinnedAt: action.pinnedAt } : entry));
        break;
      case "done.set":
        this.done = [...this.done.filter((entry) => entry.sessionID !== sessionID), { sessionID, stay: action.stay }];
        this.publishMark(sessionID);
        break;
    }
    return {};
  }

  clearPin(sessionID: string): void {
    this.setPins(this.pins.filter((entry) => entry.sessionID !== sessionID));
  }

  /** Clears marks on archive: the pin and the Done mark go. */
  private clearMarks(sessionID: string): void {
    this.clearPin(sessionID);
    if (this.done.some((entry) => entry.sessionID === sessionID)) {
      this.done = this.done.filter((entry) => entry.sessionID !== sessionID);
      this.publishMark(sessionID);
    }
  }

  setPins(pins: FakeTransport["pins"]): void {
    const previous = new Map(this.pins.map(({ sessionID, pinnedAt }) => [sessionID, pinnedAt]));
    this.pins = pins;
    for (const { sessionID, pinnedAt } of pins) {
      if (previous.get(sessionID) !== pinnedAt) this.publishMark(sessionID);
      previous.delete(sessionID);
    }
    for (const sessionID of previous.keys()) this.publishMark(sessionID);
  }

  private pinClock = 1;

  // ---- driving the fake ----

  /** Emits one event to every listener (after applying it to the fake's own state). */
  emit(type: string, data: Record<string, unknown>, extra: Partial<OpenCodeEvent> = {}): OpenCodeEvent {
    const event: OpenCodeEvent = { id: eventID(), type, data, created: Date.now(), ...extra };
    this.absorb(event);
    this.emitted.push(event);
    if (!this.eventsDisconnected)
      for (const listener of [...this.listeners]) listener({ type: "event", event });
    return event;
  }

  /** Sends a frame other than an event (reset/disconnected/resumed). */
  frame(frame: EventFrame) {
    if (frame.type === "disconnected") this.eventsDisconnected = true;
    else if (frame.type === "reset" || frame.type === "resumed") this.eventsDisconnected = false;
    for (const listener of [...this.listeners]) listener(frame);
  }

  /** Starts a background shell for a session (an idle session then reads "Waiting"). */
  startBackgroundShell(sessionID: string, title = "bun run dev"): string {
    const id = `job_fx_${createMessageID().slice(-10)}`;
    const job: FakeJob = { id, kind: "shell", status: "running", sessionID, title, shellID: id, command: title, time: { started: Date.now() } };
    this.jobs = [...this.jobs, job];
    this.emit("hoorse.background-shells.changed", {});
    this.emitJob(job);
    return id;
  }

  stopBackgroundShell(id: string) {
    const job = this.jobs.find((entry) => entry.id === id);
    this.jobs = this.jobs.filter((job) => job.id !== id);
    this.emit("hoorse.background-shells.changed", {});
    if (job) this.emitJob({ ...job, status: "completed", time: { started: job.time?.started ?? Date.now(), completed: Date.now() } });
  }

  /**
   * Adds a job (any kind) and sends `hoorse.background-shells.changed` (the plugin's announcement of
   * every job change, on which the store reads the running jobs again) and its `experimental.job.updated`.
   */
  addJob(job: FakeJob): FakeJob {
    this.jobs = [...this.jobs.filter((entry) => entry.id !== job.id), job];
    this.emit("hoorse.background-shells.changed", {});
    this.emitJob(job);
    return job;
  }

  /** Changes a job and sends both events, as `addJob` does (a finished one leaves the running list). */
  updateJob(id: string, change: Partial<FakeJob>): FakeJob {
    const current = this.jobs.find((job) => job.id === id);
    if (!current) throw new Error(`No fake job ${id}`);
    const next = { ...current, ...change } as FakeJob;
    this.jobs = this.jobs.map((job) => (job.id === id ? next : job));
    this.emit("hoorse.background-shells.changed", {});
    this.emitJob(next);
    return next;
  }

  private emitJob(job: FakeJob) {
    const session = this.sessions.get(job.sessionID);
    this.emit("experimental.job.updated", { info: job }, session ? { location: session.location } : {});
  }

  /**
   * A session asks a question (a `question` form). `sessions.question_audience` routes it to the
   * parent agent when the session is a delegated child (it has an edge) unless `audiences` says
   * otherwise.
   */
  askQuestion(
    sessionID: string,
    title = "Which option should I take?",
    options: { value: string; label: string }[] = [{ value: "a", label: "A" }, { value: "b", label: "B" }],
  ): FormInfo {
    const form = {
      id: `frm_fx_${createMessageID().slice(-10)}`,
      sessionID,
      title,
      metadata: { kind: "question" },
      fields: [{ key: "q0", type: "string", title, options }],
    } as FormInfo;
    this.forms = [...this.forms, form];
    this.emit("form.created", { form });
    return form;
  }

  /**
   * A location's folder: `spelled` as given, `physical` after aliases, and its project. Throws the
   * daemon's refusal (policy.ts `checkFolder`) for a folder that is not absolute and normalized (a
   * trailing slash), and its folder-missing refusal for a folder marked missing or neither on disk
   * nor known to a project or session. `location.get` alone takes a `~` path (the host's home,
   * which the daemon expands); other routes get absolute folders.
   */
  private fakeFolder(raw: string) {
    if (!raw.startsWith("/") || normalizeAbsolute(raw) !== raw) {
      throw fileError("Folders must be absolute, normalized paths", "bad_request");
    }
    const spelled = raw;
    if (this.missingFolders.has(spelled)) throw fileError("Folder does not exist", "bad_request");
    const physical = this.folderAliases.get(spelled) ?? spelled;
    const known =
      this.isDirectory(physical) ||
      this.data.projects.some((entry) => entry.canonical === physical || (entry.sandboxes ?? []).includes(physical)) ||
      [...this.sessions.values(), ...this.archived.values()].some((session) => session.location?.directory === physical);
    if (!known) throw fileError("Folder does not exist", "bad_request");
    const project = this.data.projects.find((entry) => entry.canonical === physical || (entry.sandboxes ?? []).includes(physical));
    return { spelled, physical, project };
  }

  /** Makes `location.get` report a folder as gone (`false` brings it back). */
  setFolderMissing(directory: string, missing = true) {
    if (missing) this.missingFolders.add(normalizeAbsolute(directory));
    else this.missingFolders.delete(normalizeAbsolute(directory));
  }

  /** Makes `alias` resolve to the folder `directory` (a second spelling of it). */
  setFolderAlias(alias: string, directory: string) {
    this.folderAliases.set(normalizeAbsolute(alias), normalizeAbsolute(directory));
  }

  /**
   * Holds every turn `streamTurn` streams, one already running included, right after its start
   * (the user message, `session.execution.started`, `session.step.started`) until the returned
   * release: a test sees the running turn however fast the machine runs the rest of it.
   */
  holdTurns(): () => void {
    if (!this.held) {
      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      this.held = { gate, release };
    }
    const held = this.held;
    return () => {
      if (this.held === held) this.held = null;
      held.release();
    };
  }

  /**
   * Streams a turn into a session: the user message that starts it (as the daemon delivers a
   * prompt: `session.inbox.enqueued`, then `session.inbox.delivered`), then step, reasoning
   * deltas, text deltas, a shell tool call and the execution's end, `streamDelayMs` apart.
   * Resolves when it ends. `prompt` is the user message's text; `false` leaves it out (a turn a
   * prompt already started). A session already running gets no user message.
   */
  async streamTurn(
    sessionID: string,
    options: {
      text?: string;
      tool?: boolean;
      fail?: boolean;
      error?: { type: string; message: string; [key: string]: unknown };
      prompt?: string | false;
    } = {},
  ): Promise<void> {
    const session = this.sessions.get(sessionID);
    if (!session) throw new Error(`Unknown session ${sessionID}`);
    const previous = this.turns.get(sessionID);
    if (previous) previous.cancelled = true;
    const turn = { cancelled: false };
    this.turns.set(sessionID, turn);
    const step = async () => {
      while (this.held) await this.held.gate;
      await sleep(this.streamDelayMs);
      return turn.cancelled;
    };
    const location = session.location;
    const base = { sessionID };
    if (!this.active.has(sessionID) && options.prompt !== false) {
      // Without its user message no execution starts in the timeline (model/rows.ts startsExecution).
      const inboxID = createMessageID();
      const payload = { text: options.prompt ?? PROMPT_TEXT };
      this.emit("session.inbox.enqueued", { sessionID, inboxID, item: { type: "user", delivery: "queue", payload } });
      this.emit("session.inbox.delivered", { sessionID, inboxID });
    }
    if (!this.active.has(sessionID)) this.emit("session.execution.started", base, { location });
    const assistantMessageID = createMessageID();
    const at = { ...base, assistantMessageID };
    this.emit("session.step.started", { ...at, agent: session.agent ?? "build", model: session.model, started: Date.now() });
    if (await step()) return;
    this.emit("session.reasoning.started", at);
    const thought = "Check the loop bounds, then run the tests.";
    for (const word of thought.split(/(?<= )/)) {
      this.emit("session.reasoning.delta", { ...at, delta: word });
      if (await step()) return;
    }
    this.emit("session.reasoning.ended", { ...at, text: thought });
    if (options.tool !== false) {
      const id = `call_${createMessageID().slice(-10)}`;
      const input = { command: "bun test", workdir: location.directory };
      this.emit("session.tool.input.started", { ...at, id, name: "shell" });
      this.emit("session.tool.input.delta", { ...at, id, delta: JSON.stringify(input) });
      this.emit("session.tool.input.ended", { ...at, id, text: JSON.stringify(input) });
      if (await step()) return;
      this.emit("session.tool.called", { ...at, id, input, executed: true });
      this.emit("session.tool.progress", { ...at, id, metadata: { output: "running 12 tests…" } });
      if (await step()) return;
      this.emit("session.tool.success", {
        ...at,
        id,
        content: [{ type: "text", text: "12 pass\n0 fail" }],
        metadata: { exit: 0 },
        executed: true,
      });
    }
    this.emit("session.text.started", at);
    const reply = options.text ?? REPLY_TEXT;
    for (const chunk of reply.match(/[\s\S]{1,12}/g) ?? []) {
      this.emit("session.text.delta", { ...at, delta: chunk });
      if (await step()) return;
    }
    this.emit("session.text.ended", { ...at, text: reply });
    if (options.fail) {
      const error = options.error ?? { type: "provider.overloaded", message: "The model provider is overloaded." };
      this.emit("session.step.failed", { ...at, error, finish: "error" });
      this.emit("session.execution.failed", { ...base, error }, { location });
    } else {
      this.emit("session.step.ended", { ...at, finish: "stop", cost: 0.02, tokens: { input: 900, output: 240 } });
      this.emit("session.execution.succeeded", base, { location });
    }
    this.turns.delete(sessionID);
  }

  // ---- state ----

  private absorb(event: OpenCodeEvent) {
    const data = event.data as Record<string, any>;
    const id = typeof data?.sessionID === "string" ? data.sessionID : undefined;
    if (id) {
      const current = this.timelines.get(id) ?? { messages: [], pending: [], info: this.sessions.get(id) };
      const next = applySessionEvent(current, event, id);
      this.timelines.set(id, next);
      if (next.info && this.sessions.has(id)) this.sessions.set(id, next.info);
    }
    const now = event.created ?? Date.now();
    const patch = (sessionID: string, fn: (info: SessionInfo) => SessionInfo) => {
      const info = this.sessions.get(sessionID);
      if (!info) return;
      const next = fn(info);
      this.sessions.set(sessionID, next);
      const timeline = this.timelines.get(sessionID);
      if (timeline) this.timelines.set(sessionID, { ...timeline, info: next });
    };
    switch (event.type) {
      case "session.usage.updated":
        patch(id!, (info) => ({ ...info, cost: data.cost, tokens: data.tokens }));
        break;
      case "session.execution.started":
        this.active.add(id!);
        patch(id!, (info) => ({ ...info, time: { ...info.time, busy: now, updated: now } }));
        break;
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted": {
        this.active.delete(id!);
        const outcome =
          event.type === "session.execution.succeeded" ? "succeeded" : event.type === "session.execution.failed" ? "failed" : "interrupted";
        patch(id!, (info) => ({ ...info, outcome, time: { ...info.time, idle: now, updated: now } }));
        break;
      }
      case "session.renamed":
        patch(id!, (info) => ({ ...info, title: data.title, time: { ...info.time, updated: now } }));
        break;
      case "session.viewed":
        patch(id!, (info) => ({ ...info, time: { ...info.time, viewed: now } }));
        break;
    }
  }

  private resolve(cwd: string, path: string) {
    const root = normalizeAbsolute(cwd);
    if (!path || path.trim() === ".") return root;
    return path.startsWith("/") ? normalizeAbsolute(path) : normalizeSegments(`${root}/${path}`);
  }

  /** A live session's live descendants (native parentID), nearest first. */
  private descendants(id: string): SessionInfo[] {
    const out: SessionInfo[] = [];
    const seen = new Set([id]);
    for (let at = -1; at < out.length; at++) {
      const parent = at < 0 ? id : out[at]!.id;
      for (const entry of this.sessions.values())
        if (entry.parentID === parent && !seen.has(entry.id)) {
          seen.add(entry.id);
          out.push(entry);
        }
    }
    return out;
  }

  private derivedContextWindow(session: SessionInfo) {
    const step = this.timelines.get(session.id)?.messages.findLast((message) => message.type === "assistant" && message.tokens);
    const tokens = step?.type === "assistant" ? step.tokens : undefined;
    const measured = tokens ? tokens.input + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0) : 0;
    const model = this.data.models.find((entry) => entry.id === session.model?.id && entry.providerID === session.model?.providerID);
    const limit = model?.limit?.context ?? 0;
    return { measured, limit, ...(limit > 0 ? { compactionTrigger: Math.round(limit - Math.max(limit * 0.15, 16_000)) } : {}) };
  }

  private session(id: string): SessionInfo {
    const session = this.sessions.get(id) ?? this.archived.get(id);
    if (!session) throw new HttpError(404, `Session not found: ${id}`);
    return session;
  }

  private route(input: OpenCodeCall): OpenCodeCallResult {
    const { method, path } = input;
    const query = input.query ?? {};
    const body = (input.body ?? {}) as Record<string, any>;
    const q = (key: string) => {
      const value = query[key];
      return Array.isArray(value) ? value[0] : value;
    };
    if (method === "GET" && path === "/api/info") return json({ version: this.openCodeVersion });
    let match: RegExpExecArray | null;

    if (method === "GET" && (match = /^\/api\/experimental\/media\/([^/]+)$/.exec(path))) {
      const hash = match[1]!;
      if (this.tooLargeMedia.has(hash)) throw new HttpError(413, "Media is too large");
      const stored = this.media.get(hash);
      if (!stored) throw new HttpError(404, `Media not found: ${hash}`);
      return { status: 200, headers: { "content-type": stored.mime }, body: { encoding: "base64", data: stored.data } };
    }
    if (path.startsWith("/api/rpc/opencode-improved/") && method === "POST")
      return json({ output: this.rpc(path.slice("/api/rpc/opencode-improved/".length), body.input, q("location[directory]")) });

    if (path === "/api/session" && method === "GET") {
      const archived = q("archived") === "true";
      const parentID = q("parentID");
      // A parentID walk (the delete inspection) searches both maps: omitting the archive filter
      // there includes archived descendants, as the native list does.
      let list = [
        ...(parentID !== undefined || !archived ? this.sessions.values() : []),
        ...(archived || parentID !== undefined ? this.archived.values() : []),
      ].sort((a, b) => b.time.updated - a.time.updated);
      if (parentID !== undefined)
        list = list.filter((session) => (parentID === "null" ? !session.parentID : session.parentID === parentID));
      const limit = Number(q("limit") ?? 0) || list.length;
      const start = Number(q("cursor") ?? 0) || 0;
      return json({
        data: list.slice(start, start + limit),
        cursor: { next: start + limit < list.length ? String(start + limit) : null },
      });
    }
    if (path === "/api/session/active" && method === "GET")
      return json({ data: Object.fromEntries([...this.active].map((id) => [id, { type: "running" }])) });
    if (path === "/api/session" && method === "POST") return json({ data: this.createSession(body) });

    if ((match = /^\/api\/session\/([^/]+)$/.exec(path))) {
      const id = match[1]!;
      if (method === "GET") return json({ data: this.session(id) });
      if (method === "PATCH") {
        this.session(id);
        if (typeof body.title === "string") this.emit("session.renamed", { sessionID: id, title: body.title });
        if (Array.isArray(body.permissions)) this.emit("session.permissions", { sessionID: id, permissions: body.permissions });
        if (body.metadata && typeof body.metadata === "object") this.emit("session.metadata.updated", { sessionID: id, metadata: body.metadata });
        return empty();
      }
      if (method === "DELETE") {
        this.session(id);
        this.sessions.delete(id);
        this.archived.delete(id);
        this.emit("session.deleted", { sessionID: id });
        return empty();
      }
    }
    if ((match = /^\/api\/session\/([^/]+)\/message$/.exec(path)) && method === "GET") {
      const id = match[1]!;
      this.session(id);
      const type = q("type");
      const all = (this.timelines.get(id)?.messages ?? []).filter((message) => !type || message.type === type);
      const limit = Number(q("limit") ?? 20);
      if (this.messagePageMaxLimit !== undefined && limit > this.messagePageMaxLimit)
        throw Object.assign(new Error("The reply is too large."), { code: "too_large" });
      const desc = [...all].reverse();
      const from = q("cursor") ? Number(q("cursor")) : 0;
      const page = (q("order") === "asc" && !q("cursor") ? [...all] : desc).slice(from, from + limit);
      if (page.some((message) => this.tooLargeMessages.has(message.id)))
        throw Object.assign(new Error("The reply is too large."), { code: "too_large" });
      const next = from + limit < all.length ? String(from + limit) : undefined;
      return json({ data: page, cursor: next ? { next } : {} });
    }
    if ((match = /^\/api\/session\/([^/]+)\/message\/([^/]+)$/.exec(path)) && method === "GET") {
      const message = this.timelines.get(match[1]!)?.messages.find((item) => item.id === match![2]);
      if (!message) throw new HttpError(404, "Message not found");
      return json({ data: message });
    }
    if ((match = /^\/api\/session\/([^/]+)\/inbox$/.exec(path)) && method === "GET")
      return json({ data: this.timelines.get(match[1]!)?.pending ?? [] });
    if ((match = /^\/api\/session\/([^/]+)\/permission$/.exec(path)) && method === "GET")
      return json({ data: this.permissions.filter((entry) => entry.sessionID === match![1]) });
    if ((match = /^\/api\/session\/([^/]+)\/form$/.exec(path)) && method === "GET")
      return json({ data: this.forms.filter((entry) => entry.sessionID === match![1]) });
    if ((match = /^\/api\/session\/([^/]+)\/prompt$/.exec(path)) && method === "POST")
      return json({ data: this.prompt(match[1]!, body) });
    if ((match = /^\/api\/session\/([^/]+)\/command$/.exec(path)) && method === "POST") {
      const id = match[1]!;
      this.session(id);
      const name = String(body.name ?? "");
      if (!this.commands.some((command) => command.name === name)) throw new HttpError(404, `Command not found: ${name}`);
      this.commandRuns.push({
        sessionID: id,
        name,
        text: String(body.text ?? ""),
        ...(body.files ? { files: body.files } : {}),
        ...(body.skills ? { skills: body.skills } : {}),
        ...(body.delivery ? { delivery: body.delivery } : {}),
      });
      // A command sends its expanded template as a prompt.
      const text = `/${name}${body.text ? ` ${body.text}` : ""}`;
      this.prompt(id, { id: createMessageID(), text, files: body.files, delivery: body.delivery });
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/inbox\/([^/]+)$/.exec(path)) && (method === "PATCH" || method === "DELETE")) {
      const [, id, inboxID] = match as unknown as [string, string, string];
      this.session(id);
      const pending = this.timelines.get(id)?.pending.find((entry) => entry.id === inboxID);
      if (method === "DELETE") {
        if (pending) this.emit("session.inbox.cancelled", { sessionID: id, inboxID });
        return empty();
      }
      if (!pending) throw new HttpError(409, "The inbox item was already delivered");
      const delivery = body.delivery === "steer" ? "steer" : "queue";
      this.emit("session.inbox.delivery.changed", { sessionID: id, inboxID, delivery });
      // Steering joins the running turn, or wakes an idle session, which delivers it.
      if (delivery === "steer")
        void sleep(this.streamDelayMs).then(() => this.emit("session.inbox.delivered", { sessionID: id, inboxID }));
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/compact$/.exec(path)) && method === "POST") {
      // `session.compact` (/compact): accepted; the fixture records it and runs no compaction.
      this.session(match[1]!);
      this.compactions.push({ sessionID: match[1]! });
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/generate$/.exec(path)) && method === "POST") {
      // `session.generate` (/btw): an answer outside the session's history.
      this.session(match[1]!);
      const prompt = typeof body.prompt === "string" ? body.prompt : "";
      if (!prompt.trim()) throw new HttpError(400, "A prompt is required.");
      this.generations.push({ sessionID: match[1]!, prompt });
      const scripted = this.generateScript.shift();
      if (scripted === "empty")
        return json({
          data: {
            text: "",
            tokens: { input: 2, output: 268, reasoning: 25, cache: { read: 4091, write: 10512 } },
            cost: 0,
          },
        });
      if (scripted)
        throw new FakeCallError(503, {
          _tag: "ServiceUnavailableError",
          message: scripted.error,
          service: "session generation",
        });
      return json({ data: { text: `(fixture) An answer to: ${prompt}` } });
    }
    if ((match = /^\/api\/session\/([^/]+)\/fork$/.exec(path)) && method === "POST")
      return json({ data: this.fork(match[1]!, typeof body.before === "string" ? body.before : undefined) });
    if ((match = /^\/api\/session\/([^/]+)\/revert\/stage$/.exec(path)) && method === "POST") {
      const id = match[1]!;
      this.session(id);
      const message = this.timelines.get(id)?.messages.find((item) => item.id === body.messageID);
      if (!message) throw new HttpError(404, `Message not found: ${String(body.messageID)}`);
      if (message.type !== "user") throw new HttpError(400, "Only a user message can be reverted to.");
      const revert = { messageID: message.id, ...(body.files ? { files: [] } : {}) };
      this.reverts.push({ sessionID: id, messageID: message.id, files: body.files === true });
      this.emit("session.revert.staged", { sessionID: id, revert });
      return json({ data: revert });
    }
    if ((match = /^\/api\/session\/([^/]+)\/revert\/commit$/.exec(path)) && method === "POST") {
      const id = match[1]!;
      const revert = this.session(id).revert as { messageID?: string } | undefined;
      if (!revert?.messageID) throw new HttpError(409, "No revert is staged.");
      // The server truncates at the boundary's place and drops queued prompts enqueued at or
      // after it, then announces the commit; clients re-read instead of cutting (2.5.1 rule).
      const timeline = this.timelines.get(id);
      const at = timeline?.messages.findIndex((item) => item.id === revert.messageID) ?? -1;
      if (timeline && at >= 0) {
        const boundary = timeline.messages[at]!;
        this.timelines.set(id, {
          ...timeline,
          messages: timeline.messages.slice(0, at),
          pending: timeline.pending.filter((item) => item.time.created < boundary.time.created),
          info: timeline.info ? { ...timeline.info, revert: undefined } : timeline.info,
        });
      }
      const record = this.sessions.get(id);
      if (record) this.sessions.set(id, { ...record, revert: undefined });
      this.emit("session.revert.committed", { sessionID: id, to: revert.messageID });
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/revert$/.exec(path)) && method === "DELETE") {
      this.session(match[1]!);
      this.emit("session.revert.cleared", { sessionID: match[1]! });
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path)) && method === "POST") {
      const id = match[1]!;
      const running = this.active.has(id);
      const turn = this.turns.get(id);
      if (turn) turn.cancelled = true;
      if (running) this.emit("session.execution.interrupted", { sessionID: id, reason: "user" }, { location: this.session(id).location });
      return json({ interrupted: running });
    }
    if ((match = /^\/api\/session\/([^/]+)\/view$/.exec(path)) && method === "POST") {
      // OpenCode 2.4.5's `session.view` decodes a JSON body `{ idle }` (a finite number): without one it answers 400.
      if (typeof body?.idle !== "number" || !Number.isFinite(body.idle)) throw new HttpError(400, "Expected object, got undefined");
      this.session(match[1]!);
      this.emit("session.viewed", { sessionID: match[1]! });
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/agent$/.exec(path)) && method === "POST") {
      this.emit("session.agent.selected", { sessionID: match[1]!, agent: body.agent });
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/model$/.exec(path)) && method === "POST") {
      this.emit("session.model.selected", { sessionID: match[1]!, model: body.model });
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(path)) && method === "POST") {
      const [, sessionID, requestID] = match as unknown as [string, string, string];
      const request = this.permissions.find((entry) => entry.id === requestID);
      if (!request) throw new HttpError(404, "Permission request not found");
      this.permissions = this.permissions.filter((entry) => entry.id !== requestID);
      this.emit("permission.replied", { sessionID, requestID, reply: body.decision });
      if (request.source && body.decision !== "reject") void this.finishTool(sessionID, request.source.messageID, request.source.id);
      return empty();
    }
    if ((match = /^\/api\/session\/([^/]+)\/form\/([^/]+)(\/reply)?$/.exec(path))) {
      const [, sessionID, formID, reply] = match as unknown as [string, string, string, string | undefined];
      if (!this.forms.some((entry) => entry.id === formID)) throw new HttpError(404, "Form not found");
      this.forms = this.forms.filter((entry) => entry.id !== formID);
      if (reply && method === "POST") this.emit("form.replied", { sessionID, id: formID, answer: body.answer });
      else if (method === "DELETE") this.emit("form.cancelled", { sessionID, id: formID });
      return empty();
    }
    if ((match = /^\/api\/experimental\/job\/([^/]+)\/cancel$/.exec(path)) && method === "POST") {
      const id = decodeURIComponent(match[1]!);
      const job = this.jobs.find((entry) => entry.id === id);
      if (!job) throw new HttpError(404, `Job not found: ${id}`);
      this.cancelledJobs.push(id);
      if (job.status === "running") this.updateJob(id, { status: "cancelled", time: { started: job.time?.started ?? Date.now(), completed: Date.now() } });
      return json({ data: true });
    }
    if ((match = /^\/api\/session\/([^/]+)\/background$/.exec(path)) && method === "POST") {
      const sessionID = decodeURIComponent(match[1]!);
      this.session(sessionID);
      this.backgrounded.push(sessionID);
      // OpenCode settles each running foreground shell as completed with status "running" and
      // its shell ID, so the row reads "Shell · Backgrounded" while the job keeps going.
      // A Code Mode script that runs as a job (`metadata.background`) settles as completed with its job's ID.
      const current = this.timelines.get(sessionID)?.messages.findLast((message) => message.type === "assistant" && !message.time.completed);
      if (current?.type === "assistant") {
        for (const part of current.content) {
          if (part.type !== "tool" || part.state.status !== "running") continue;
          const at = { sessionID, assistantMessageID: current.id, id: part.id, executed: true };
          if (part.name === "shell" && typeof part.state.metadata?.shellID === "string") {
            const shellID = part.state.metadata.shellID;
            this.emit("session.tool.success", {
              ...at,
              content: [{ type: "text", text: `Command moved to the background (shell ID: ${shellID}).` }],
              metadata: { ...part.state.metadata, status: "running", shellID },
            });
          } else if (part.name === "execute" && part.state.metadata?.background === true) {
            const jobID = `cm_fx_${part.id}`;
            this.emit("session.tool.success", {
              ...at,
              content: [{ type: "text", text: `Script ${jobID} is still running after 2 minutes and moved to the background. Its result will arrive as a <background-result> message, even after you end your turn. Do other work or end your turn; don't poll or run it again.` }],
              metadata: { jobID, truncated: false },
            });
          }
        }
      }
      return empty();
    }
    if ((match = /^\/api\/shell\/([^/]+)(\/output)?$/.exec(path)) && method === "GET") {
      const id = decodeURIComponent(match[1]!);
      const shell = this.shells.get(id);
      const directory = q("location[directory]") ?? undefined;
      if (!match[2]) {
        this.shellReads.push({ id, directory });
        if (!shell) throw new HttpError(404, `Shell not found: ${id}`);
        const { output: _output, ...info } = shell;
        return json({ data: { id, ...info } });
      }
      const cursor = Number(q("cursor") ?? 0);
      this.shellReads.push({ id, directory, cursor });
      if (!shell) throw new HttpError(404, `Shell not found: ${id}`);
      const size = shell.output.length;
      const from = Math.min(size, cursor);
      const end = Math.min(size, from + Number(q("limit") ?? 65536));
      return json({ data: { output: shell.output.slice(from, end), cursor: end, size, truncated: from > 0 } });
    }
    if (method === "GET" && (match = /^\/api\/experimental\/session\/([^/]+)\/context\/usage$/.exec(path))) {
      this.contextUsageReads.push(match[1]!);
      const session = this.session(match[1]!);
      return json({ data: { sessionID: session.id, window: this.contextWindows.get(session.id) ?? this.derivedContextWindow(session) } });
    }
    if (path === "/api/experimental/usage/limits" && method === "GET") {
      this.openCodeUsageReads++;
      if (this.openCodeUsageLimits instanceof Error) throw this.openCodeUsageLimits;
      const directory = q("location[directory]") ?? FIXTURE_CONTROL;
      const data = this.openCodeUsageLimits ?? null;
      return json({ location: { directory }, data });
    }
    if (path === "/api/experimental/job" && method === "GET")
      return json({
        data: this.jobs.filter(
          (job) =>
            (!q("kind") || job.kind === q("kind")) &&
            (!q("status") || job.status === q("status")) &&
            (!q("sessionID") || job.sessionID === q("sessionID")),
        ),
      });
    if (path === "/api/project" && method === "GET") return json(this.data.projects);
    if (path === "/api/worktree" && method === "GET") {
      const project = this.data.projects.find(
        (entry) => entry.id === q("projectID"),
      );
      if (!project) throw new HttpError(404, `Project not found: ${q("projectID")}`);
      const linked = this.linkedWorktrees.get(project.id) ?? [];
      return json([...(project.sandboxes ?? []), ...linked].map((directory) => ({ directory, strategy: "git" })));
    }
    // OpenCode's worktree.remove: a folder in `dirtyWorktrees` needs `force`, as git's "contains modified or untracked files".
    if (path === "/api/worktree" && method === "DELETE") {
      const project = this.data.projects.find((entry) => entry.id === body.projectID);
      if (!project) throw new HttpError(404, `Project not found: ${String(body.projectID)}`);
      const directory = String(body.directory);
      const linked = this.linkedWorktrees.get(project.id) ?? [];
      if (!project.sandboxes?.includes(directory) && !linked.includes(directory))
        throw new FakeCallError(400, { name: "WorktreeError", data: { message: `Not a worktree of this project: ${directory}` } });
      if (this.dirtyWorktrees.has(directory) && body.force !== true)
        throw new FakeCallError(400, {
          name: "WorktreeError",
          data: { message: `fatal: '${directory}' contains modified or untracked files, use --force to delete it`, forceRequired: true },
        });
      project.sandboxes = (project.sandboxes ?? []).filter((entry) => entry !== directory);
      this.linkedWorktrees.set(project.id, linked.filter((entry) => entry !== directory));
      this.emit("worktree.updated", { projectID: project.id });
      return empty();
    }
    if (path === "/api/command" && method === "GET")
      return json({ location: { directory: q("location[directory]") }, data: this.commands });
    if (path === "/api/skill" && method === "GET")
      return json({ location: { directory: q("location[directory]") }, data: this.skills });
    if (path === "/api/fs/find" && method === "GET") {
      const directory = normalizeAbsolute(q("location[directory]") ?? "/");
      const query = (q("query") ?? "").trim().toLowerCase();
      const type = q("type");
      const limit = Number(q("limit") ?? 50);
      const ranked: { path: string; type: "file" | "directory"; rank: number; depth: number }[] = [];
      const visit = (dir: string, relative: string) => {
        for (const entry of this.children(dir)) {
          const child = relative ? `${relative}/${entry.name}` : entry.name;
          if (entry.kind === "directory") visit(`${dir}/${entry.name}`, child);
          if (type && entry.kind !== type) continue;
          const rank = query ? matchRank(child, entry.name, query, "fuzzy") : 0;
          if (rank !== null) ranked.push({ path: child, type: entry.kind, rank, depth: child.split("/").length });
        }
      };
      if (this.isDirectory(directory)) visit(directory, "");
      const data = ranked
        .sort((a, b) => a.rank - b.rank || a.depth - b.depth || compareText(a.path, b.path))
        .slice(0, limit)
        .map(({ path, type }) => ({ path, type }));
      return json({ location: { directory }, data });
    }
    if (path === "/api/location" && method === "GET") {
      // `location.get` keeps the folder as spelled: a symlink or another spelling is its own
      // Location of the target's project. A missing folder is refused.
      const typed = q("location[directory]") ?? "";
      const folder = this.fakeFolder(
        typed === "~" || typed.startsWith("~/") ? normalizeAbsolute(FIXTURE_HOME + typed.slice(1)) : typed,
      );
      // The project holding the folder (a subfolder's too), as native VCS reports it.
      const project = this.projectFor(folder.physical);
      return json({
        directory: folder.spelled,
        project: project
          ? { id: project.id, directory: project.canonical, canonical: project.canonical }
          : { id: "global", directory: folder.spelled, canonical: folder.spelled },
      });
    }
    const vcs = this.git.route(method, path, q);
    if (vcs !== undefined) return json(vcs);
    throw new HttpError(404, `No fake route for ${method} ${path}`);
  }

  /** opencode-improved's `sessions.message_index`: one message's entry per page, and its content in chunks. */
  private messageIndex(input: {
    sessionID: string;
    cursor?: string;
    order?: "asc" | "desc";
    type?: string;
    content?: { id: string; sha256: string; offset: number };
  }) {
    this.messageIndexCalls.push({
      sessionID: input.sessionID,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.content ? { content: { id: input.content.id, offset: input.content.offset } } : {}),
    });
    const state = this.timelines.get(input.sessionID);
    if (!state) throw new HttpError(404, `Session not found: ${input.sessionID}`);
    const all = state.messages.filter((message) => !input.type || message.type === input.type);
    const ordered = input.order === "asc" && !input.cursor ? [...all] : [...all].reverse();
    const from = input.cursor ? Number(input.cursor) : 0;
    const message = ordered[from];
    const encode = (value: MessageInfo) => new TextEncoder().encode(JSON.stringify(value));
    const entry = message
      ? {
          id: message.id,
          type: message.type,
          time: { created: message.time.created },
          byteSize: this.oversizeMessages.has(message.id) ? MESSAGE_CONTENT_LIMIT + 1 : encode(message).length,
          sha256: fakeSha256(JSON.stringify(message)),
          ...(message.type === "idle" ? { outcome: message.outcome } : {}),
        }
      : undefined;
    const next = from + 1 < ordered.length ? String(from + 1) : undefined;
    const output: Record<string, unknown> = { data: entry ? [entry] : [], cursor: next ? { next } : {} };
    if (input.content) {
      const target = state.messages.find((item) => item.id === input.content!.id);
      if (!target || fakeSha256(JSON.stringify(target)) !== input.content.sha256) output.content = { state: "changed" };
      else if (this.oversizeMessages.has(target.id)) output.content = { state: "too_large" };
      else {
        const bytes = encode(target);
        const offset = input.content.offset;
        const end = Math.min(offset + MESSAGE_CHUNK_LIMIT, bytes.length);
        output.content = {
          state: "ready",
          id: target.id,
          sha256: input.content.sha256,
          byteSize: bytes.length,
          offset,
          data: bytesToBase64(bytes.slice(offset, end)),
          nextOffset: end === bytes.length ? null : end,
        };
      }
    }
    return output;
  }

  private rpc(method: string, input: any, directory: string | undefined): unknown {
    switch (method) {
      case "projects.list":
        return this.data.projects;
      case "projects.hidden.list":
        return { projectIDs: [...this.hiddenProjectIDs], rev: this.hiddenRev };
      case "openkodo.usage.get":
        if (this.openKodoUsage instanceof Error) throw this.openKodoUsage;
        return { quota: this.openKodoUsage };
      case "ccproxy.quota.get":
        if (this.ccProxyQuota === null) break;
        this.ccProxyQuotaReads++;
        if (this.ccProxyQuota instanceof Error) throw this.ccProxyQuota;
        return JSON.parse(JSON.stringify(this.ccProxyQuota));
      case "projects.hide": {
        const projectID = String(input?.projectID ?? "");
        if (!projectID) throw new HttpError(400, "projectID is required");
        const hidden = new Set(this.hiddenProjectIDs);
        if (input?.hidden === false) hidden.delete(projectID);
        else hidden.add(projectID);
        this.hiddenProjectIDs = [...hidden];
        this.hiddenRev++;
        return { projectIDs: [...this.hiddenProjectIDs], rev: this.hiddenRev };
      }
      case "marks.snapshot": {
        this.marksSnapshotReads++;
        if (this.marksSnapshotError) throw new HttpError(400, this.marksSnapshotError.message);
        const ids = new Set([...this.pins, ...this.done].map(({ sessionID }) => sessionID));
        return { epoch: this.serverId, revision: this.markRevision, rows: [...ids].map((id) => this.mark(id)) };
      }
      case "marks.apply":
        return this.applyMark(input.sessionID, input.action);
      case "annotations.apply": {
        const session = this.sessions.get(String(input?.sessionID ?? ""));
        if (!session) throw new HttpError(404, "Session not found");
        const current = (session.metadata?.["opencode-improved"] ?? null) as {
          rev?: number;
          sessionID?: string;
          unread?: { at: number };
          sideChats?: string[];
        } | null;
        // A copied record (a fork's) belongs to another session: this one starts fresh.
        const own = current?.sessionID === session.id ? current : null;
        const rev = typeof own?.rev === "number" ? own.rev : 0;
        const ops = (input?.ops ?? []) as { op: string; unread?: boolean; sessionID?: string; id?: string }[];
        // A work-only batch (needs.resolve) bumps the work record and ignores annotation revisions.
        const hasWork = ops.some((op) => op.op === "needs.resolve");
        const hasAnnotation = ops.some((op) => op.op !== "needs.resolve");
        if (hasAnnotation && input?.expectedRev !== undefined && input.expectedRev !== rev) throw new HttpError(409, "Annotation changed");
        let unread = own?.unread;
        let sideChats = own?.sideChats ?? [];
        for (const op of ops) {
          if (op.op === "unread.set") unread = op.unread ? { at: Date.now() } : undefined;
          // Membership edits are idempotent.
          if (op.op === "side-chat.open" && op.sessionID && !sideChats.includes(op.sessionID)) sideChats = [...sideChats, op.sessionID];
          if (op.op === "side-chat.close") sideChats = sideChats.filter((id) => id !== op.sessionID);
        }
        this.annotationCalls.push({ sessionID: session.id, ops });
        const annotation = {
          v: 1,
          sessionID: session.id,
          rev: rev + 1,
          ...(unread ? { unread } : {}),
          ...(sideChats.length ? { sideChats } : {}),
        };
        let metadata: Record<string, unknown> = { ...session.metadata };
        const nextAnnotation = hasAnnotation ? annotation : current;
        if (nextAnnotation) metadata["opencode-improved"] = nextAnnotation;
        let work: unknown;
        if (hasWork) {
          const existing = (session.metadata?.["opencode-improved.work"] ?? null) as {
            v?: number;
            sessionID?: string;
            rev?: number;
            links?: unknown[];
            needs?: { id: string }[];
            resolved?: { id: string; by: string }[];
          } | null;
          const owned = existing && existing.v === 1 && existing.sessionID === session.id ? existing : null;
          const workRev = typeof owned?.rev === "number" ? owned.rev : 0;
          let needs = Array.isArray(owned?.needs) ? [...owned!.needs] : [];
          // Like the plugin: the record says who resolved each need that was open (this handler is the user's).
          let resolved = Array.isArray(owned?.resolved) ? [...owned!.resolved] : [];
          for (const op of ops) {
            if (op.op !== "needs.resolve" || !op.id) continue;
            if (needs.some((need) => need.id === op.id)) resolved = [...resolved, { id: op.id, by: "user" }].slice(-50);
            needs = needs.filter((need) => need.id !== op.id);
          }
          work = { v: 1, sessionID: session.id, rev: workRev + 1, links: Array.isArray(owned?.links) ? owned!.links : [], needs, ...(resolved.length ? { resolved } : {}) };
          metadata["opencode-improved.work"] = work;
        }
        const saved = { ...session, metadata };
        this.sessions.set(session.id, saved);
        const timeline = this.timelines.get(session.id);
        if (timeline) this.timelines.set(session.id, { ...timeline, info: saved });
        if (hasAnnotation) this.emit("session.metadata.updated", { sessionID: session.id, metadata });
        else if (hasWork) this.emit("session.metadata.updated", { sessionID: session.id, metadata });
        return hasWork ? { annotation: hasAnnotation ? annotation : undefined, work } : { annotation };
      }
      case "work.state": {
        const id = String(input?.sessionID ?? "");
        if (!this.sessions.has(id) && !this.archived.has(id)) throw new HttpError(404, "Session not found");
        return this.workStates.get(id) ?? { links: {}, repo: null, gh: "ok" };
      }
      case "info.get":
        return { controlFolder: FIXTURE_CONTROL };
      case "sessions.message_index":
        return this.messageIndex(input);
      case "sessions.question_audience": {
        const answer = this.audiences.get(input?.sessionID);
        if (answer instanceof Error) throw answer;
        return { delegated: answer ?? this.data.edges.some((edge) => edge.sessionID === input?.sessionID) };
      }
      case "sessions.pending.list": {
        const ids = new Set(((input?.sessions ?? []) as { id: string }[]).map((entry) => entry.id));
        return {
          permissions: this.permissions.filter((entry) => ids.has(entry.sessionID)),
          forms: this.forms.filter((entry) => ids.has(entry.sessionID)),
        };
      }
      case "catalog.agent.list":
        return { data: this.data.agents };
      case "catalog.model.list":
        return { data: this.data.models };
      case "catalog.provider.list":
        return { data: this.data.providers };
      case "catalog.model.default":
        return { data: { providerID: "anthropic", id: "claude-sonnet-5-5" } };
      case "sessions.inspect_archive": {
        const session = this.session(input.sessionID);
        const children = this.descendants(session.id);
        // A folder that cannot be inspected offers a local-only archive.
        const recovery = this.archiveRecovery.has(session.id);
        const local = recovery && input.scope === "local";
        return {
          status: "confirmation-required",
          expectedTreeRevision: `rev_${local ? "local_" : ""}${session.id}_${session.time.updated}`,
          inspection: {
            ...(local ? { scope: "local" } : {}),
            ...(recovery ? { recovery: { available: !local, pendingInputUnknownSessionIDs: [session.id] } } : {}),
            sessions: [session, ...children].map((entry) => ({ session: entry, running: this.active.has(entry.id) })),
            removedSessionIDs: [session.id, ...children.map((entry) => entry.id)],
            ...(this.archiveInspectionExtra[session.id] ?? {}),
          },
        };
      }
      case "sessions.archive": {
        const session = this.session(input.sessionID);
        const local = input.scope === "local";
        if (local && !this.archiveRecovery.has(session.id)) throw new HttpError(400, "Local archive recovery is unavailable.");
        if (input.expectedTreeRevision !== `rev_${local ? "local_" : ""}${session.id}_${session.time.updated}`)
          throw new HttpError(409, "The session changed since it was inspected.");
        // The plugin archives the branch: the session and its live descendants.
        const now = Date.now();
        const branch = [session, ...this.descendants(session.id)];
        for (const entry of branch) {
          this.sessions.delete(entry.id);
          this.archived.set(entry.id, { ...entry, time: { ...entry.time, archived: now } });
          this.clearMarks(entry.id);
          this.emit("session.archived", { sessionID: entry.id });
        }
        const sessionIDs = branch.map((entry) => entry.id);
        return { status: "archived", sessionIDs, archived: sessionIDs };
      }
      case "sessions.unarchive": {
        const session = this.archived.get(input.sessionID);
        // As the plugin: unarchiving a session that is not archived succeeds.
        if (!session && this.sessions.has(input.sessionID)) return { unarchived: [input.sessionID] };
        if (!session) throw new HttpError(404, "Session not found");
        const { archived: _archived, ...time } = session.time;
        this.archived.delete(session.id);
        this.sessions.set(session.id, { ...session, time });
        this.emit("session.unarchived", { sessionID: session.id });
        return { unarchived: [session.id] };
      }
    }
    throw new HttpError(400, `Method not found: ${method}`);
  }

  /** The project a folder belongs to: its directory is the sandbox it is in, else the canonical one. */
  private projectFor(directory: string): { id: string; canonical: string } | undefined {
    const inside = (root: string) => directory === root || directory.startsWith(`${root}/`);
    for (const project of this.data.projects) {
      const sandbox = (project.sandboxes ?? []).find(inside);
      if (sandbox) return { id: project.id, canonical: sandbox };
    }
    const project = this.data.projects.find((entry) => inside(entry.canonical));
    return project ? { id: project.id, canonical: project.canonical } : undefined;
  }

  private createSession(body: Record<string, any>): SessionInfo {
    const directory = String(body.location?.directory ?? "");
    if (!directory) throw new HttpError(400, "location.directory is required");
    const now = Date.now();
    const project = this.data.projects.find((entry) => entry.canonical === directory || entry.sandboxes.includes(directory));
    // As OpenCode answers a create that names an existing session: that session, as it is.
    const existing = body.id ? this.sessions.get(body.id) : undefined;
    if (existing) return existing;
    const id = body.id ?? `ses_fx_${createMessageID().slice(-12)}`;
    const session: SessionInfo = {
      id,
      projectID: project?.id ?? "global",
      agent: body.agent ?? "build",
      model: body.model ?? { providerID: "anthropic", id: "claude-sonnet-5-5" },
      cost: 0,
      tokens: fixtureTokens(),
      time: { created: now, updated: now },
      ...(body.title ? { title: body.title } : {}),
      location: { directory },
    };
    this.sessions.set(id, session);
    this.timelines.set(id, { messages: [], pending: [], info: session });
    this.emit("session.created", { sessionID: id, info: session }, { location: { directory } });
    return session;
  }

  /** `session.fork`: a new session with the source session's messages before `before` (all without it). */
  private fork(sessionID: string, before: string | undefined): SessionInfo {
    const source = this.session(sessionID);
    const messages = this.timelines.get(sessionID)?.messages ?? [];
    const at = before === undefined ? messages.length : messages.findIndex((item) => item.id === before);
    if (at < 0) throw new HttpError(404, `Message not found: ${before}`);
    const last = messages[at - 1];
    const now = Date.now();
    const id = `ses_fx_${createMessageID().slice(-12)}`;
    const { parentID: _parentID, revert: _revert, outcome: _outcome, ...rest } = source as SessionInfo & { outcome?: unknown };
    const session: SessionInfo = {
      ...rest,
      id,
      title: `${source.title ?? "Untitled"} (fork)`,
      time: { created: now, updated: now },
      fork: {
        sessionID,
        boundary: before !== undefined ? { type: "before", messageID: before } : { type: "through", messageID: last?.id ?? "" },
      },
    };
    this.sessions.set(id, session);
    this.timelines.set(id, { messages: messages.slice(0, at), pending: [], info: session });
    this.forks.push({ sessionID, before, forkID: id });
    this.emit("session.created", { sessionID: id, info: session }, { location: session.location });
    this.emit("session.forked", { sessionID: id, parentID: sessionID, boundary: session.fork!.boundary }, { location: session.location });
    return session;
  }

  private prompt(sessionID: string, body: Record<string, any>): InboxItem {
    this.session(sessionID);
    if (typeof body.id !== "string" || !body.id.startsWith("msg_")) throw new HttpError(400, "A prompt needs a client id.");
    const existing = this.timelines.get(sessionID)?.messages.find((item) => item.id === body.id);
    const delivery = body.delivery === "steer" ? "steer" : "queue";
    const files = ((body.files ?? []) as PromptFile[]).flatMap((file): StoredFileAttachment[] => {
      const inline = /^data:([^;,]+);base64,(.*)$/.exec(file.uri);
      return inline ? [{ data: inline[2]!, mime: inline[1]!, source: { type: "inline" }, ...(file.name ? { name: file.name } : {}) }] : [];
    });
    const item: InboxItem = {
      id: body.id,
      sessionID,
      time: { created: Date.now() },
      delivery,
      type: "user",
      payload: { text: String(body.text ?? ""), ...(files.length ? { files } : {}) },
    };
    if (existing) return item;
    this.emit("session.inbox.enqueued", { sessionID, inboxID: item.id, item: { type: item.type, delivery, payload: item.payload } });
    if (!this.active.has(sessionID)) {
      void (async () => {
        await sleep(this.streamDelayMs);
        this.emit("session.inbox.delivered", { sessionID, inboxID: item.id });
        if (this.autoReply) await this.streamTurn(sessionID, { prompt: false });
      })();
    }
    return item;
  }

  /** Completes a running tool after its permission was granted, then ends the turn. */
  private async finishTool(sessionID: string, assistantMessageID: string, id: string) {
    await sleep(this.streamDelayMs);
    const at = { sessionID, assistantMessageID, id };
    this.emit("session.tool.success", {
      ...at,
      content: [{ type: "text", text: "Edit applied." }],
      metadata: {},
      executed: true,
    });
    this.emit("session.text.started", { sessionID, assistantMessageID });
    this.emit("session.text.ended", { sessionID, assistantMessageID, text: "Applied the edit. All 14 tests pass." });
    this.emit("session.step.ended", { sessionID, assistantMessageID, finish: "stop", cost: 0.03, tokens: { input: 1200, output: 80 } });
    this.emit("session.execution.succeeded", { sessionID }, { location: this.session(sessionID).location });
  }

  /** The fake's own copy of a session's messages. */
  messages(sessionID: string): readonly MessageInfo[] {
    return this.timelines.get(sessionID)?.messages ?? [];
  }
}

// ---- the daemon's file rules (packages/server/src/server/file-explorer/service.ts) ----

const IMAGE_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};
const BINARY_MIME_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
};

function fileError(message: string, code?: string): Error {
  return Object.assign(new Error(message), code ? { code } : {});
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

function parentOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at > 0 ? path.slice(0, at) : "/";
}

/** `a/./b/../c/` → `a/c` (POSIX, no trailing slash; "." for nothing). */
function normalizeSegments(path: string): string {
  const absolute = path.startsWith("/");
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
    } else out.push(part);
  }
  const joined = out.join("/");
  return absolute ? `/${joined}` : joined || ".";
}

function normalizeAbsolute(path: string): string {
  return normalizeSegments(path.trim() || "/");
}

/** The listing path the daemon answers with (`posix.normalize`, no trailing slash). */
function normalizeListed(path: string): string {
  return normalizeSegments(path.trim() || ".");
}

function invalidEntryName(name: string): string | null {
  if (!name || name === "." || name === "..") return "Invalid name";
  if (name.includes("/") || name.includes("\\")) return "Name cannot contain path separators";
  return null;
}

function isLikelyBinary(bytes: Uint8Array): boolean {
  if (!bytes.length) return false;
  let suspicious = 0;
  for (const byte of bytes) {
    if (byte === 0) return true;
    if ((byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127) suspicious++;
  }
  return suspicious / bytes.length > 0.3;
}

function isValidUtf8(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i]!;
    const extra = byte < 0x80 ? 0 : byte >= 0xc2 && byte <= 0xdf ? 1 : byte >= 0xe0 && byte <= 0xef ? 2 : byte >= 0xf0 && byte <= 0xf4 ? 3 : -1;
    if (extra < 0 || i + extra >= bytes.length + (extra ? 0 : 1)) return false;
    for (let k = 1; k <= extra; k++) if ((bytes[i + k]! & 0xc0) !== 0x80) return false;
    i += extra + 1;
  }
  return true;
}

/** The daemon's classification: by extension first, then by the bytes (sniffFileType). */
function sniffFileType(path: string, bytes: Uint8Array): { kind: "text" | "image" | "binary"; mimeType: string } {
  const ext = extensionOf(path);
  const image = IMAGE_MIME_TYPES[ext];
  if (image) return { kind: "image", mimeType: image };
  const binary = { kind: "binary" as const, mimeType: BINARY_MIME_TYPES[ext] ?? "application/octet-stream" };
  if (BINARY_MIME_TYPES[ext]) return binary;
  const sample = bytes.subarray(0, 8192);
  if (isLikelyBinary(sample) || !isValidUtf8Prefix(sample)) return binary;
  return { kind: "text", mimeType: ext === ".json" ? "application/json" : "text/plain" };
}

/** A sample may end inside a character: only a complete invalid sequence fails. */
function isValidUtf8Prefix(bytes: Uint8Array): boolean {
  for (let cut = 0; cut < 4 && cut <= bytes.length; cut++) if (isValidUtf8(bytes.subarray(0, bytes.length - cut))) return true;
  return false;
}

/** A stand-in for a SHA-256 hex digest: 64 hex characters from FNV-1a runs (fixtures only). */
function fakeSha256(text: string): string {
  let out = "";
  for (let seed = 0; out.length < 64; seed++) {
    let hash = 0x811c9dc5 ^ seed;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    out += (hash >>> 0).toString(16).padStart(8, "0");
  }
  return out.slice(0, 64);
}

/**
 * A simple stand-in for the daemon's ranking (utils/directory-suggestions.ts): name prefix, name
 * substring, path substring, then a subsequence; `suffix` matches trailing path segments.
 */
function matchRank(path: string, name: string, query: string, mode: "fuzzy" | "suffix"): number | null {
  const lowerPath = path.toLowerCase();
  const lowerName = name.toLowerCase();
  if (mode === "suffix") {
    const segments = query.split("/").filter(Boolean);
    const parts = lowerPath.split("/");
    if (!segments.length || segments.length > parts.length) return null;
    const tail = parts.slice(parts.length - segments.length);
    return segments.every((segment, index) => (index === 0 ? tail[index]!.endsWith(segment) : tail[index] === segment)) ? 0 : null;
  }
  if (lowerName.startsWith(query)) return 0;
  if (lowerName.includes(query)) return 1;
  if (lowerPath.includes(query)) return 2;
  let at = 0;
  for (const char of lowerPath) if (char === query[at]) at++;
  return at === query.length ? 3 : null;
}
/** The fixture's Devices list: this machine (the caller, over loopback) and an iPad on the tailnet. */
export function fixtureConnectedClients(now: number): ConnectedClient[] {
  return [
    {
      id: "conn_this_mac",
      current: true,
      name: "studio",
      platform: "macos",
      osVersion: "15.4",
      clientType: "mobile",
      appVersion: "nsh-0.8.20",
      route: "local",
      encrypted: false,
      permissions: ["session.read", "session.write", "files.read", "daemon.read"],
      connectedAt: now - 42 * 60_000,
      sockets: 1,
    },
    {
      id: "conn_ipad",
      current: false,
      name: "Tablet",
      platform: "ios",
      osVersion: "18.4",
      clientType: "mobile",
      appVersion: "nsh-0.8.20",
      route: "tailscale",
      encrypted: true,
      permissions: ["session.read", "session.write"],
      connectedAt: now - 5 * 60_000,
      sockets: 1,
    },
  ];
}
