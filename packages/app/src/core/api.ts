// Typed helpers over `transport.call`: native OpenCode routes and opencode-improved plugin RPCs.
// The routes, bodies and policies follow docs/client-api.md §4-5.
import type { LocationGetOutput, VcsDiffOutput, VcsGetOutput, VcsStatusOutput, WorktreeCreateInput, WorktreeInfo, WorktreeList, WorktreeRemoveInput } from "@opencode/client";
import type { WorkResolveResponse, WorkSearchResponse, WorkSearchScope, WorkStateResponse } from "@hoorse/protocol/work";
import type { HostTransport, HttpMethod, OpenCodeCallResult } from "./transport";
import { APP_NAME } from "./native/app-channel";
import { messageIndexOutput, type MessageIndexInput, type MessageIndexOutput } from "./model/message-index";
import type {
  Agent,
  AgentAttachment,
  CatalogModel,
  CatalogProject,
  CommandInfo,
  FsEntry,
  InboxDelivery,
  SessionUpdate,
  SkillAttachment,
  SkillInfo,
  FormAnswer,
  FormInfo,
  InboxItem,
  MessageInfo,
  ModelRef,
  PermissionDecision,
  PermissionRequest,
  PermissionRule,
  Project,
  PromptFile,
  Provider,
  SessionInfo,
} from "./types";

/** A failed call: a native non-2xx (`status`), a bridge refusal (`code`), or a plugin error. */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly data?: unknown;
  constructor(message: string, status: number, code?: string, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** The bridge's refusal of a route it does not list: a daemon older than the app. */
const UNLISTED_ROUTE = "Native operation is not allowlisted";

/** A daemon from before 0.1.3 lists no worktree writes: say to update it instead of the bridge's wording. */
function outdatedWorktreeRoute(action: "create" | "remove") {
  return (error: unknown): never => {
    if (error instanceof ApiError && error.code === "not_allowed" && error.message === UNLISTED_ROUTE)
      throw new ApiError(`Update ${APP_NAME} on this host to ${action} worktrees.`, 0, "not_allowed");
    throw error;
  };
}

/** worktree.remove refused a checkout with modified or untracked files: removing it needs `force`. */
export function isForceRequired(error: unknown): boolean {
  const data = error instanceof ApiError ? (error.data as { data?: { forceRequired?: unknown } } | undefined) : undefined;
  return data?.data?.forceRequired === true;
}

/** The plugin does not know the method (an older host): feature-detect with this. */
export class UnsupportedPluginMethodError extends ApiError {
  constructor(method: string) {
    super(`Update ${APP_NAME} on this host to use this feature.`, 400, "method_not_found", { method });
    this.name = "UnsupportedPluginMethodError";
  }
}

/** OpenCode's plugin RPC route answer for a method the plugin does not register. */
function isUnknownPluginMethod(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const data = error.data as { type?: unknown; code?: unknown; data?: { code?: unknown } } | undefined;
  const code = data?.data?.code ?? data?.code;
  if (data?.type === "rpc.method_not_found" || code === "method_not_found" || code === "unknown_method") return true;
  return /unknown rpc method|method not found/i.test(error.message);
}

export function isNotFound(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 404) return true;
  const tag = (error.data as { _tag?: string; name?: string } | undefined);
  return /NotFound/.test(String(tag?._tag ?? tag?.name ?? ""));
}

/** OpenCode's fixed message for a location whose folder is gone (protocol OPENCODE_FOLDER_MISSING_MESSAGE). */
export const FOLDER_MISSING_MESSAGE = "Folder does not exist";

/** The folder of a location no longer exists (protocol `isOpenCodeFolderMissing`). */
export function isFolderMissingError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.code === "folder_missing" || (error.code === "bad_request" && error.message === FOLDER_MISSING_MESSAGE);
}

/**
 * The connection ended under a call, so the host gave no answer: the link had no client
 * (`not_connected`), the tunnel dropped it (`connection_lost`), or the daemon connection did
 * (`DAEMON_CONNECTION_LOST`). A read that ends this way is retried once the host is back.
 */
export function isConnectionEnded(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "not_connected" || code === "connection_lost" || code === "DAEMON_CONNECTION_LOST";
}

/**
 * A display message for any thrown value: the host's own words for a request it refused
 * (the daemon error's `userMessage`), without the requestType/code its message appends.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const userMessage = (error as { userMessage?: unknown }).userMessage;
    if (typeof userMessage === "string" && userMessage) return userMessage;
    return error.message || error.name;
  }
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return "Something went wrong.";
}

function bodyMessage(result: OpenCodeCallResult): { message?: string; data?: unknown } {
  if (result.body.encoding !== "json") return {};
  const data = result.body.data as Record<string, any> | null;
  const message =
    (typeof data?.message === "string" && data.message) ||
    (typeof data?.data?.message === "string" && data.data.message) ||
    (typeof data?.error === "string" && data.error) ||
    (typeof data?.error?.message === "string" && data.error.message) ||
    undefined;
  return { message, data };
}

export interface CallOptions {
  /** Numbers and booleans are sent as their strings. */
  query?: Record<string, string | number | boolean | string[] | undefined>;
  body?: unknown;
  /** Adds `location[directory]`. */
  dir?: string;
  signal?: AbortSignal;
  /** A usage card's Refresh. */
  refresh?: boolean;
  /** Asks with the tag of the answer the device kept for this call (`REVALIDATED_RPCS`). */
  revalidate?: boolean;
}

/**
 * Large reads every launch asks again. The device keeps each answer with the daemon's tag beside the host's other kept
 * values (cache/kept-store.ts: per person, cleared with the host) and asks with `if-none-match`; a daemon that tags
 * answers sends 304 and no body while the answer is unchanged (packages/server/src/opencode/index.ts `revalidated`).
 * An older daemon answers in full, untagged, and nothing is kept.
 */
export const REVALIDATED_RPCS: ReadonlySet<string> = new Set([
  "projects.list",
  "trustme.agents.list",
  "trustme.people.list",
  "trustme.cards.list",
]);

/** An answer kept with its tag. */
export interface KeptAnswer {
  etag: string;
  data: unknown;
}

/** Where a host keeps revalidated answers (HostStore's kept values). */
export interface KeptAnswers {
  load(name: string): Promise<KeptAnswer | null>;
  save(name: string, answer: KeptAnswer): void;
}

/** A short name for a call in the kept values: its route and a hash of what it asks (FNV-1a). */
function answerName(method: string, path: string, query: Record<string, string | string[]>, body: unknown): string {
  const asked = JSON.stringify([method, path, query, body ?? null]);
  let hash = 0x811c9dc5;
  for (let index = 0; index < asked.length; index++) hash = Math.imul(hash ^ asked.charCodeAt(index), 0x01000193) >>> 0;
  return `answer.${path.slice(path.lastIndexOf("/") + 1)}.${hash.toString(36)}`;
}

/** The tag a first read sends: a valid entity tag no answer's hash equals, so the daemon tags the answer. */
const NO_TAG = '""';

/** Bytes a native route answered: base64 and their type. */
export interface BinaryReply {
  data: string;
  contentType: string | null;
}

export interface Page<T> {
  data: T[];
  cursor: { previous?: string; next?: string };
}

export interface ArchiveInspection {
  status: "confirmation-required";
  expectedTreeRevision: string;
  inspection: {
    sessions?: { session: SessionInfo; running?: boolean }[];
    removedSessionIDs?: string[];
    /** "local" when inspected with `scope: "local"`; the archive must then send it too. */
    scope?: "tree" | "local";
    /** `available`: the folder cannot be inspected, and a local-only archive can be previewed. */
    recovery?: { available: boolean; pendingInputUnknownSessionIDs: string[] };
    [key: string]: unknown;
  };
}

export class OpenCodeApi {
  /** Plugin methods refused as unknown on this connection; forgotten when the host reconnects. */
  private readonly unsupportedMethods = new Set<string>();

  /** Where revalidated answers are kept; null asks every read in full. */
  private keptAnswers: KeptAnswers | null = null;

  constructor(private readonly transport: HostTransport) {}

  /** Lets `REVALIDATED_RPCS` reads ask with the tag of the answer kept for them. */
  keepAnswers(store: KeptAnswers | null): void {
    this.keptAnswers = store;
  }

  /** Allows refused plugin methods to be asked again after the host reconnected. */
  resetUnsupportedMethods(): void {
    this.unsupportedMethods.clear();
  }

  /** A native route. Throws ApiError on non-2xx; returns parsed JSON or undefined (204). */
  async native<T = unknown>(method: HttpMethod, path: string, options: CallOptions = {}): Promise<T> {
    const query: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) query[key] = Array.isArray(value) ? value : String(value);
    if (options.dir) query["location[directory]"] = options.dir;
    const answers = options.revalidate ? this.keptAnswers : null;
    const name = answers ? answerName(method, path, query, options.body) : "";
    const kept = answers ? await answers.load(name).catch(() => null) : null;
    let result: OpenCodeCallResult;
    try {
      result = await this.transport.call(
        {
          method,
          path,
          ...(Object.keys(query).length ? { query } : {}),
          ...(options.body !== undefined ? { body: options.body } : {}),
          ...(options.refresh ? { refresh: true } : {}),
          ...(answers ? { headers: { "if-none-match": kept?.etag ?? NO_TAG } } : {}),
        },
        { ...(options.signal ? { signal: options.signal } : {}), ...(method === "GET" ? { share: true } : {}) },
      );
    } catch (error) {
      const code = (error as { code?: string })?.code;
      throw new ApiError(errorMessage(error), 0, code);
    }
    if (result.status === 304 && kept) return kept.data as T;
    if (result.status < 200 || result.status >= 300) {
      const { message, data } = bodyMessage(result);
      throw new ApiError(message ?? `${method} ${path} → ${result.status}`, result.status, undefined, data);
    }
    const data = result.body.encoding === "json" ? result.body.data : undefined;
    const etag = result.headers.etag;
    if (answers && typeof etag === "string" && data !== undefined) answers.save(name, { etag, data });
    return data as T;
  }

  /**
   * A native read of bytes. Throws `ApiError`: a thrown transport error keeps its code (the tunnel's
   * `too_large` when the reply exceeds its frame), a 413 answer reads as code `too_large`, any other
   * non-2xx keeps its status, and a 2xx without bytes reads "No image data". `isTooLargeError` tells.
   */
  async binary(method: HttpMethod, path: string, options: CallOptions = {}): Promise<BinaryReply> {
    const query: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) query[key] = Array.isArray(value) ? value : String(value);
    if (options.dir) query["location[directory]"] = options.dir;
    let result: OpenCodeCallResult;
    try {
      result = await this.transport.call(
        { method, path, ...(Object.keys(query).length ? { query } : {}), ...(options.body !== undefined ? { body: options.body } : {}) },
        { ...(options.signal ? { signal: options.signal } : {}), ...(method === "GET" ? { share: true } : {}) },
      );
    } catch (error) {
      const code = (error as { code?: string })?.code;
      throw new ApiError(errorMessage(error), 0, code);
    }
    if (result.status < 200 || result.status >= 300) {
      const { message, data } = bodyMessage(result);
      throw new ApiError(message ?? `${method} ${path} → ${result.status}`, result.status, result.status === 413 ? "too_large" : undefined, data);
    }
    if (result.body.encoding !== "base64") throw new ApiError("No image data", result.status);
    const contentType = Object.entries(result.headers).find(([key]) => key.toLowerCase() === "content-type")?.[1] ?? null;
    return { data: result.body.data, contentType };
  }

  /** A stored original (`media:<hash>`'s bytes; `experimental.media.get`). See `binary` for the errors. */
  storedMedia(hash: string, signal?: AbortSignal): Promise<BinaryReply> {
    return this.binary("GET", `/api/experimental/media/${hash}`, { signal });
  }

  /**
   * `sessions.message_index` (opencode-improved): a page of at most one message's index entry
   * (id, type, time, byte size, hash) for a page the tunnel can't carry, or, with `content`, a
   * 2 MiB chunk of that message. Read through `createMessagePageReader`, not on its own.
   */
  async messageIndex(input: MessageIndexInput, signal?: AbortSignal): Promise<MessageIndexOutput> {
    return messageIndexOutput(await this.rpc("sessions.message_index", input, undefined, signal));
  }

  /** An opencode-improved plugin RPC: `POST /api/rpc/opencode-improved/<method>` → `output`. */
  async rpc<T = unknown>(method: string, input: unknown, dir?: string, signal?: AbortSignal): Promise<T> {
    if (this.unsupportedMethods.has(method)) throw new UnsupportedPluginMethodError(method);
    try {
      const envelope = await this.native<{ output: T }>("POST", `/api/rpc/opencode-improved/${method}`, {
        body: { input },
        ...(dir ? { dir } : {}),
        ...(signal ? { signal } : {}),
        ...(REVALIDATED_RPCS.has(method) ? { revalidate: true } : {}),
      });
      return envelope?.output as T;
    } catch (error) {
      if (isUnknownPluginMethod(error)) {
        this.unsupportedMethods.add(method);
        throw new UnsupportedPluginMethodError(method);
      }
      throw error;
    }
  }

  marksSnapshot(signal: AbortSignal) {
    return this.rpc<MarksSnapshot>("marks.snapshot", {}, undefined, signal);
  }

  applyMark(sessionID: string, action: MarkAction) {
    return this.rpc<void>("marks.apply", { sessionID, action });
  }

  // ---- sessions ----
  listSessions(query: {
    directory?: string; limit?: number; order?: "asc" | "desc"; cursor?: string; archived?: boolean;
    parentID?: string | null; search?: string; project?: string;
  } = {}, signal?: AbortSignal) {
    return this.native<Page<SessionInfo>>("GET", "/api/session", {
      query: { ...query, parentID: query.parentID === null ? "null" : query.parentID },
      signal,
    });
  }
  /** Every page of non-archived sessions, newest first (the app's catalog read). */
  async listAllSessions(options: { archived?: boolean; signal?: AbortSignal } = {}): Promise<SessionInfo[]> {
    const limit = 1000;
    const all: SessionInfo[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.listSessions(
        { order: "desc", limit, cursor, archived: options.archived ?? false },
        options.signal,
      );
      all.push(...page.data);
      cursor = page.data.length < limit ? undefined : (page.cursor.next ?? undefined);
    } while (cursor);
    return all;
  }
  getSession(sessionID: string, signal?: AbortSignal) {
    return this.native<{ data: SessionInfo }>("GET", `/api/session/${sessionID}`, { signal }).then((reply) => reply.data);
  }
  /** Busy sessions: a missing entry means idle. */
  activeSessions(signal?: AbortSignal) {
    return this.native<{ data: Record<string, unknown> }>("GET", "/api/session/active", { signal }).then((reply) => reply.data);
  }
  /** Live link, repository and gh state for the Work card (`work.state`). */
  workState(sessionID: string): Promise<WorkStateResponse> {
    return this.rpc<WorkStateResponse>("work.state", { sessionID });
  }
  /** The composer's `#` list (`work.search`): the GitHub repositories' open issues and pull requests of the session's folder (or a folder of the host) that match `query`. */
  workSearch(scope: WorkSearchScope, query: string, signal?: AbortSignal): Promise<WorkSearchResponse> {
    return this.rpc<WorkSearchResponse>("work.search", { ...scope, query }, undefined, signal);
  }
  /** The repositories that have each of `numbers` (`work.resolve`), for a send's `#N`. */
  workResolve(sessionID: string, numbers: number[], signal?: AbortSignal): Promise<WorkResolveResponse> {
    return this.rpc<WorkResolveResponse>("work.resolve", { sessionID, numbers }, undefined, signal);
  }
  pendingInputs(sessions: { id: string; location: { directory: string } }[], signal?: AbortSignal) {
    return this.rpc<{ permissions: PermissionRequest[]; forms: FormInfo[] }>(
      "sessions.pending.list",
      { sessions },
      undefined,
      signal,
    );
  }
  listMessages(
    sessionID: string,
    query: { limit?: number; order?: "asc" | "desc"; cursor?: string; type?: string } = {},
    signal?: AbortSignal,
  ) {
    return this.native<Page<MessageInfo>>("GET", `/api/session/${sessionID}/message`, {
      query,
      signal,
    });
  }
  getMessage(sessionID: string, messageID: string, signal?: AbortSignal) {
    return this.native<{ data: MessageInfo }>("GET", `/api/session/${sessionID}/message/${messageID}`, { signal }).then((reply) => reply.data);
  }
  listInbox(sessionID: string, signal?: AbortSignal) {
    return this.native<{ data: InboxItem[] }>("GET", `/api/session/${sessionID}/inbox`, { signal }).then((reply) => reply.data);
  }
  /**
   * The permission requests OpenCode still holds for a session. A strict read: only an array or
   * `{ data: [...] }` is an answer, and anything else that came back 2xx (204, an empty or gateway
   * body, a wrong shape) throws, so a degenerate success can never read as "none held" and clear
   * the held requests (`HostStore.reconcilePermissions`, the open timeline's re-read).
   */
  listPermissions(sessionID: string, signal?: AbortSignal): Promise<PermissionRequest[]> {
    return this.native<{ data: unknown }>("GET", `/api/session/${sessionID}/permission`, { signal }).then((reply) => {
      if (Array.isArray(reply.data)) return reply.data as PermissionRequest[];
      throw new ApiError("Unexpected permission list reply", 0);
    });
  }
  listForms(sessionID: string, signal?: AbortSignal) {
    return this.native<{ data: FormInfo[] }>("GET", `/api/session/${sessionID}/form`, { signal }).then((reply) => reply.data);
  }
  createSession(body: {
    location: { directory: string };
    title?: string;
    agent?: string;
    model?: ModelRef;
    id?: string;
    /** The session's permission rules from its first moment (New session's Mode). */
    permissions?: PermissionRule[];
  }) {
    return this.native<{ data: SessionInfo }>("POST", "/api/session", { body }).then((reply) => reply.data);
  }
  prompt(
    sessionID: string,
    body: {
      id: string;
      text: string;
      files?: PromptFile[];
      delivery?: "steer" | "queue";
      agents?: unknown[];
      skills?: unknown[];
      metadata?: Record<string, unknown>;
      /** False admits the prompt without starting a turn. */
      resume?: boolean;
    },
  ) {
    return this.native<{ data: InboxItem }>("POST", `/api/session/${sessionID}/prompt`, { body }).then((reply) => reply.data);
  }
  /**
   * `session.compact`: compacts the session's context. Mid-turn OpenCode holds it in the session's inbox and runs it
   * when the turn ends, as it does a steered prompt. Its fields (`id`, `delivery`) are optional.
   */
  compact(sessionID: string, signal?: AbortSignal) {
    return this.native<unknown>("POST", `/api/session/${sessionID}/compact`, { body: {}, signal });
  }
  interrupt(sessionID: string) {
    return this.native<{ interrupted: boolean } | undefined>("POST", `/api/session/${sessionID}/interrupt`).then((r) => r ?? { interrupted: true });
  }
  /**
   * `session.fork`: a new session holding the messages before `before` (exclusive), or all of
   * them without it.
   */
  fork(sessionID: string, before?: string, signal?: AbortSignal) {
    return this.native<{ data: SessionInfo }>("POST", `/api/session/${sessionID}/fork`, {
      body: before ? { before } : {},
      signal,
    }).then((reply) => reply.data);
  }
  /**
   * `session.generate` (Side chat's /btw): a one-off
   * answer to `prompt` from the session's context, outside its history. Resolves its text.
   */
  generate(sessionID: string, input: { prompt: string }, signal?: AbortSignal) {
    return this.native<{ data: { text: string } }>("POST", `/api/session/${sessionID}/generate`, {
      body: { prompt: input.prompt },
      signal,
    }).then((reply) => reply.data);
  }
  /** `session.revert.stage`: stages a revert to the user message `messageID` (`files`: its files too). */
  revertStage(sessionID: string, messageID: string, files: boolean, signal?: AbortSignal) {
    return this.native<{ data: unknown } | unknown>("POST", `/api/session/${sessionID}/revert/stage`, {
      body: { messageID, files },
      signal,
    });
  }
  /** `session.revert.commit`: applies the staged revert. */
  revertCommit(sessionID: string, signal?: AbortSignal) {
    return this.native<void>("POST", `/api/session/${sessionID}/revert/commit`, { signal });
  }
  /** `sessions.inspect_archive`; `scope: "local"` previews the local recovery. */
  inspectArchive(sessionID: string, scope?: "local") {
    return this.rpc<ArchiveInspection>("sessions.inspect_archive", { sessionID, ...(scope ? { scope } : {}) });
  }
  archive(sessionID: string, expectedTreeRevision: string, scope?: "local") {
    return this.rpc<unknown>("sessions.archive", { sessionID, expectedTreeRevision, ...(scope ? { scope } : {}) });
  }
  unarchive(sessionID: string) {
    return this.rpc<unknown>("sessions.unarchive", { sessionID });
  }
  deleteSession(sessionID: string) {
    return this.native<void>("DELETE", `/api/session/${sessionID}`);
  }
  /**
   * `session.view`: acknowledges the session's completion up to `idle` (its `time.idle`). OpenCode 2.4.5 decodes the
   * body `{ idle }`; without it the call fails with "Expected object".
   */
  view(sessionID: string, idle: number, signal?: AbortSignal) {
    return this.native<void>("POST", `/api/session/${sessionID}/view`, { body: { idle }, ...(signal ? { signal } : {}) });
  }
  setAgent(sessionID: string, agent: string) {
    return this.native<void>("POST", `/api/session/${sessionID}/agent`, { body: { agent } });
  }
  setModel(sessionID: string, model: ModelRef) {
    return this.native<void>("POST", `/api/session/${sessionID}/model`, { body: { model } });
  }
  replyPermission(sessionID: string, requestID: string, decision: PermissionDecision, message?: string) {
    return this.native<void>("POST", `/api/session/${sessionID}/permission/${requestID}/reply`, {
      body: { decision, ...(message ? { message } : {}) },
    });
  }
  replyForm(form: FormInfo, answer: FormAnswer) {
    return this.native<void>("POST", `/api/session/${form.sessionID}/form/${form.id}/reply`, {
      body: { answer },
      ...(form.sessionID === "global" && form.location ? { dir: form.location.directory } : {}),
    });
  }
  cancelForm(form: FormInfo, message?: string) {
    return this.native<void>("DELETE", `/api/session/${form.sessionID}/form/${form.id}`, {
      ...(message ? { query: { message } } : {}),
      ...(form.sessionID === "global" && form.location ? { dir: form.location.directory } : {}),
    });
  }

  // ---- projects ----
  listProjects(signal?: AbortSignal) {
    return this.rpc<Project[]>("projects.list", null, undefined, signal);
  }
  listNativeProjects(signal?: AbortSignal) {
    return this.native<Project[]>("GET", "/api/project", { signal });
  }
  listWorktrees(projectID: string, signal?: AbortSignal) {
    return this.native<WorktreeList>("GET", "/api/worktree", { query: { projectID }, signal });
  }
  /**
   * OpenCode's worktree.create: a checkout in the folder its worktree setting names, after the project's start
   * command ran there. A daemon from before 0.1.3 refuses the route; that reads as "Update Hoorse on this host".
   */
  createWorktree(input: Pick<WorktreeCreateInput, "projectID" | "name">) {
    return this.native<WorktreeInfo>("POST", "/api/worktree", { body: input }).catch(outdatedWorktreeRoute("create"));
  }
  /** OpenCode's worktree.remove: deletes the folder. A changed checkout answers `isForceRequired` unless `force`. */
  removeWorktree(input: WorktreeRemoveInput) {
    return this.native<void>("DELETE", "/api/worktree", { body: input }).catch(outdatedWorktreeRoute("remove"));
  }
  /** `command.list` at a folder (`{location, data}`). */
  listCommands(directory: string, signal?: AbortSignal): Promise<CommandInfo[]> {
    return this.native<{ data: CommandInfo[] }>("GET", "/api/command", { dir: directory, signal })
      .then((reply) => reply.data)
      .then((rows) => rows.filter((row) => typeof row?.name === "string"));
  }
  /** `skill.list` at a folder (`{location, data}`). */
  listSkills(directory: string, signal?: AbortSignal): Promise<SkillInfo[]> {
    return this.native<{ data: SkillInfo[] }>("GET", "/api/skill", { dir: directory, signal })
      .then((reply) => reply.data)
      .then((rows) => rows.filter((row) => typeof row?.id === "string"));
  }
  /** `fs.find` at a folder: ranked files and folders matching `query`, paths relative to it. */
  findFiles(
    directory: string,
    query: string,
    options: { limit?: number; type?: "file" | "directory" } = {},
    signal?: AbortSignal,
  ): Promise<FsEntry[]> {
    return this.native<{ data: FsEntry[] }>("GET", "/api/fs/find", {
      dir: directory,
      query: { query, limit: options.limit, type: options.type },
      signal,
    })
      .then((reply) => reply.data)
      .then((rows) => rows.filter((row) => typeof row?.path === "string" && (row.type === "file" || row.type === "directory")));
  }
  /** `session.command`: runs a named command; `text` is its arguments. No body comes back. */
  sessionCommand(
    sessionID: string,
    body: {
      name: string;
      text: string;
      files?: PromptFile[];
      agents?: AgentAttachment[];
      skills?: SkillAttachment[];
      delivery?: InboxDelivery;
    },
    signal?: AbortSignal,
  ) {
    return this.native<void>("POST", `/api/session/${sessionID}/command`, { body, signal });
  }
  /** `session.inbox.update`: changes a pending item's delivery (steer wakes the session). */
  updateInbox(sessionID: string, inboxID: string, delivery: InboxDelivery, signal?: AbortSignal) {
    return this.native<void>("PATCH", `/api/session/${sessionID}/inbox/${inboxID}`, { body: { delivery }, signal });
  }
  /** `session.inbox.cancel`: drops an item not delivered yet (a no-op when it already was). */
  cancelInbox(sessionID: string, inboxID: string, signal?: AbortSignal) {
    return this.native<void>("DELETE", `/api/session/${sessionID}/inbox/${inboxID}`, { signal });
  }
  /** `session.update`: title, metadata, permission rules or archived. No body comes back. */
  updateSession(sessionID: string, patch: SessionUpdate, signal?: AbortSignal) {
    return this.native<void>("PATCH", `/api/session/${sessionID}`, { body: patch, signal });
  }
  hiddenProjects(signal?: AbortSignal) {
    return this.rpc<{ projectIDs: string[]; rev: number }>("projects.hidden.list", null, undefined, signal);
  }
  info(signal?: AbortSignal) {
    return this.rpc<{ controlFolder: string; [key: string]: unknown }>("info.get", {}, undefined, signal);
  }
  sessionEdges(signal?: AbortSignal) {
    return this.rpc<{ edges: { parentSessionID: string; sessionID: string; operationID?: string }[]; currentOperationIDs?: string[] }>("edges.list", {}, undefined, signal);
  }

  // ---- catalog ----
  agents(dir: string, signal?: AbortSignal) {
    return this.rpc<{ data: Agent[] }>("catalog.agent.list", {}, dir, signal).then((r) => r.data);
  }
  models(dir: string, signal?: AbortSignal) {
    return this.rpc<{ data: CatalogModel[] }>("catalog.model.list", {}, dir, signal).then((r) => r.data);
  }
  providers(dir: string, signal?: AbortSignal) {
    return this.rpc<{ data: Provider[] }>("catalog.provider.list", {}, dir, signal).then((r) => r.data);
  }
  defaultModel(dir: string, signal?: AbortSignal) {
    return this.rpc<{ data: ModelRef | null }>("catalog.model.default", {}, dir, signal).then((r) => r.data);
  }

  // ---- vcs ----
  vcs(dir: string, signal?: AbortSignal) {
    return this.native<VcsGetOutput>("GET", "/api/vcs", { dir, signal });
  }
  /**
   * `vcs.diff`: `mode` (default "working"), `base` (a branch or committed comparison's ref),
   * `context` lines, `untracked` "files" (default; `true` says the same) or "folders" (`false`
   * leaves it to the daemon).
   */
  vcsDiff(
    dir: string,
    query: { mode?: string; base?: string; context?: number; untracked?: boolean | "files" | "folders" } = {},
    signal?: AbortSignal,
  ) {
    const untracked = query.untracked === undefined || query.untracked === true ? "files" : query.untracked || undefined;
    return this.native<VcsDiffOutput>("GET", "/api/vcs/diff", {
      dir,
      signal,
      query: { mode: query.mode ?? "working", base: query.base || undefined, context: query.context, untracked },
    });
  }
  /**
   * `vcs.status`: each uncommitted file's counts without patches. The diff-stat pill's probe.
   */
  vcsStatus(dir: string, signal?: AbortSignal) {
    return this.native<VcsStatusOutput>("GET", "/api/vcs/status", { dir, signal });
  }
  /** `location.get`: `{ directory, project: { id, directory, canonical } }`. */
  location(dir: string, signal?: AbortSignal) {
    return this.native<LocationGetOutput>("GET", "/api/location", { dir, signal });
  }
  /**
   * A folder's identity from OpenCode's `location.get`: the folder exactly as spelled, symlinks and
   * capitals included, and its project. Throws a folder-missing error (`isFolderMissingError`) when it
   * is gone.
   */
  async folderLocation(dir: string, signal?: AbortSignal): Promise<{ directory: string; projectID: string }> {
    const value: { directory?: unknown; project?: { id?: unknown } } | null = await this.location(dir, signal);
    if (!value || typeof value.directory !== "string") throw new ApiError("Unexpected location reply", 0);
    return { directory: value.directory, projectID: typeof value.project?.id === "string" ? value.project.id : "" };
  }


}
/** Wire reads may return the same JSON record with a different order of object keys. */
function stableJSON(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJSON);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, stableJSON(record[key])]));
}

export const sameJSON = (left: unknown, right: unknown) => JSON.stringify(stableJSON(left)) === JSON.stringify(stableJSON(right));

export interface MarkVersion {
  epoch: string;
  revision: number;
}

export interface MarkRow {
  sessionID: string;
  pinnedAt: number | null;
  doneStay: number | null;
}

export interface MarksSnapshot extends MarkVersion {
  rows: MarkRow[];
}

export interface MarkEvent extends MarkVersion {
  change: MarkRow;
}

export type MarkAction =
  | { op: "pin.set"; pinned: boolean }
  | { op: "pin.move"; pinnedAt: number }
  | { op: "done.set"; stay: number };
