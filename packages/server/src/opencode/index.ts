import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import { ClientError, isSessionNotFoundError } from "@opencode/client";
import {
  OpenCodeCallRequestSchema,
  type OpenCodeCallRequest,
  type OpenCodeCallResponse,
  type OpenCodeInbound,
  type OpenCodeNativeEvent,
  type OpenCodeOutbound,
} from "@hoorse/protocol/opencode";
import {
  OPENCODE_UNAVAILABLE,
  OpenCodeConnection,
  OpenCodeFault,
  faultCause,
  type OpenCodeConnectionOptions,
  type OpenCodeEndpoint,
} from "./connection.js";
import { awaitLocationReady } from "./activation.js";
import { defaultControlFolder, prepareControlFolder } from "./control-folder.js";
import { OpenCodeEvents, type OpenCodeEventsOptions } from "./events.js";
import {
  OpenCodePolicyFault,
  prepareCall,
  RPC_ID,
  withholdPrivatePatches,
  isReadOnlyRpcCall,
  type PreparedCall,
  type OpenCodeRpcMethod,
} from "./policy.js";
import { nativeResponse } from "./response.js";
import { nativeClient } from "./sdk-fetch.js";
import { NativeCallDiagnostics } from "./diagnostics.js";
import {
  FolderIndex,
  attachesWithin,
  isScopeFolder,
  isSessionId,
  namedStrings,
  scopeFolders,
  withoutHidden,
  type MemberRules,
  type OpenCodeScope,
  type ScopeFolders,
} from "./scope.js";
export type { OpenCodeScope } from "./scope.js";
import type { OpenCodePermission } from "@hoorse/protocol/opencode-routes";
import { field, isRecord } from "@hoorse/protocol/guards";
import { readRegisteredMarks } from "hoorse-oc-plugin/src/annotations/marks-local.js";
import { readOpenDesignConfig } from "hoorse-oc-plugin/opendesign-usage";
import { markTemporaryProjects } from "hoorse-oc-plugin/project-projection";
import { Registration } from "../opencode-service/discovery.js";
import { privateRegistration } from "../opencode-service/external.js";
import { USAGE_UNAVAILABLE_BACKOFF_MS, type UsageCache } from "../utils/usage-cache.js";
export type { OpenCodePermission } from "@hoorse/protocol/opencode-routes";

export interface OpenCodeBridgeOptions extends OpenCodeConnectionOptions, OpenCodeEventsOptions {
  // From opencode-improved's RPC definition: methods with caller `ui`. Never from a client.
  rpcMethods?: Readonly<Record<string, OpenCodeRpcMethod>>;
  // Host-wide plugin calls run here so they never boot a project folder.
  controlFolder?: string;
  // More private roots the file routes refuse, beside OpenCode's and Hoorse's own.
  protectedPaths?: readonly string[];
  // Deadline for the private native inventory probe, separate from the caller's operation.
  activationWaitMs?: number;
  // Test diagnostics: sees each failed call's fault, with its fixed `cause`. The daemon leaves it
  // unset; nothing it receives reaches the wire or the logs.
  onFault?: (fault: OpenCodeFault, call: { requestId: string; operation: string }) => void;
}

export interface OpenCodeHandleOptions {
  // The WebSocket session the message came from.
  connectionID: string;
  clientId?: string;
  permissions: readonly OpenCodePermission[];
  message: OpenCodeInbound;
  send: (message: OpenCodeOutbound) => void | Promise<void>;
  // What the connection may see when the daemon serves several people (scope.ts); absent sees everything.
  scope?: OpenCodeScope;
}

const OPENCODE_GO = "GET /api/experimental/usage/limits";
const CLAUDE_QUOTA = "POST /api/rpc/opencode-improved/ccproxy.quota.get";
const CLAUDE_CHECK = "POST /api/rpc/opencode-improved/ccproxy.accounts.check";
const OPENDESIGN = "POST /api/rpc/opencode-improved/opendesign.usage.get";
const DEFAULT_TIMEOUT_MS = 30_000;
// Host routes that name one automation by id (get, pause, resume, delete, run).
const AUTOMATION_ROUTE = "/api/experimental/automation/{automationID}";
const ARMS_AUTOMATION = new Set([
  "experimental.automation.run",
  "experimental.automation.resume",
  "experimental.automation.update",
]);
const DELETE_DRAIN_MS = 8_000;
// Answers a scope keeps instead of asking OpenCode again; past this the oldest is asked for again.
const MAX_REMEMBERED = 4_096;
// Sockets that open closer together than this share one warm-up of the control folder.
const WARM_INTERVAL_MS = 5_000;

/** Names the host's OpenDesign account, so one account's stored reading never answers another's. */
const openDesignAccount = () =>
  readOpenDesignConfig().then(
    ({ controlKey }) =>
      new Bun.CryptoHasher("sha256").update(controlKey).digest("hex").slice(0, 16),
    () => "",
  );

function nativeSessionRead({ route, folder }: PreparedCall): true | undefined {
  // Folder-wide forms resolve a location.
  return route.method === "GET" && route.scope === "session" && folder === undefined
    ? true
    : undefined;
}

// The daemon's pass-through to the machine's OpenCode service: allowlisted native calls and
// demand-filtered native events for the app.
export class OpenCodeBridge {
  private readonly connection: OpenCodeConnection;
  private readonly events: OpenCodeEvents;
  private readonly inFlight = new Map<string, Map<string, AbortController>>();
  private readonly deletions = new Map<Promise<unknown>, string>();
  private readonly diagnostics: NativeCallDiagnostics;
  // Scoped connections only: which folder each session and project is in.
  private readonly folders = new FolderIndex();
  private readonly missingSessions = new Set<string>();
  // An automation's folder, which OpenCode fixes when it creates the automation.
  private readonly automationFolders = new Map<string, string>();
  private indexing: (() => void) | undefined;
  private lastWarm = Number.NEGATIVE_INFINITY;
  // The usage reads (by cache key) in an outage, so the daemon says so once per change.
  private readonly limitsUnavailable = new Set<string>();
  constructor(private readonly options: OpenCodeBridgeOptions = {}) {
    this.connection = new OpenCodeConnection(options);
    this.events = new OpenCodeEvents(this.connection, options);
    this.diagnostics = new NativeCallDiagnostics(options.logger);
  }

  /** Keeps the usage readings (`answerCall`); without it they always reach OpenCode. */
  usageCache?: UsageCache;
  openDesignAccount = openDesignAccount;

  /**
   * Starts the control folder's plugin activation before a call needs it. An app that just opened
   * its socket reads host-wide plugin RPCs first, and each waits for this Location's plugins,
   * which take 0.4 to 1.4 s on a cold or idle-unloaded Location. Started when the socket opens,
   * that runs beside the handshake. It is the shared wait those calls join (activation.ts), and
   * sockets that open within a few seconds of each other share one. Nothing is reported: the
   * first call that follows meets any failure and names it.
   */
  warmControlFolder(): void {
    const now = performance.now();
    if (now - this.lastWarm < WARM_INTERVAL_MS) return;
    this.lastWarm = now;
    void this.warmControl().catch(() => {
      // Dropping the failure is correct: the call that follows meets it and names it.
    });
  }

  private async warmControl(): Promise<void> {
    const folder = await prepareControlFolder(this.options.controlFolder ?? defaultControlFolder());
    const endpoint = await this.connection.endpoint();
    await awaitLocationReady(this.connection, endpoint, folder, {
      pluginID: RPC_ID,
      waitMs: this.options.activationWaitMs,
    });
  }

  private say(message: string) {
    const { logger } = this.options;
    logger?.info({ module: "opencode" }, message);
  }

  /**
   * The app's call. A read asked with `if-none-match` may get an `etag` or, unchanged, a 304 (`revalidated`).
   */
  async call(...args: Parameters<OpenCodeBridge["forward"]>): Promise<OpenCodeCallResponse> {
    return revalidated(args[1], await this.answerCall(...args));
  }

  /** OpenCode Go's limits and the Claude pool's and OpenDesign's quotas come from the usage cache. */
  private async answerCall(
    ...args: Parameters<OpenCodeBridge["forward"]>
  ): Promise<OpenCodeCallResponse> {
    const [permissions, input, signal, clientId, scope] = args;
    if (scope?.answer) {
      const answered = await this.answer(scope, input, signal);
      if (answered) return answered;
    }
    const route = `${input.method} ${input.path}`;
    const cache = this.usageCache;
    const cached =
      [OPENCODE_GO, CLAUDE_QUOTA, OPENDESIGN].includes(route) &&
      permissions.includes("daemon.read");
    if (!cache || !cached) {
      const response = await this.forward(...args);
      // A Claude account check that ran changes the quota, so the next read asks again.
      if (route === CLAUDE_CHECK && response.payload.status === 200) cache?.forget(CLAUDE_QUOTA);
      return response;
    }
    const account = route === OPENDESIGN ? await this.openDesignAccount() : "";
    const key = route + (input.query?.["location[directory]"] ?? "") + account;
    const reading = await cache
      .read(
        key,
        async () => {
          const { payload } = await this.forward(permissions, input, undefined, clientId, scope);
          // The plugin answers 200 when the OpenDesign account API failed, with why in `failed`.
          const failed = field(field(field(payload.body, "data"), "output"), "failed");
          if (payload.status === 200 && failed === undefined) {
            if (this.limitsUnavailable.delete(key) && route === OPENCODE_GO)
              this.say("OpenCode usage limits are available again");
            return payload;
          }
          if (typeof failed === "string" && !this.limitsUnavailable.has(key)) {
            this.limitsUnavailable.add(key);
            this.options.logger?.warn(
              { module: "opencode" },
              `opendesign quota read failed (${failed})`,
            );
          }
          if (route === OPENCODE_GO && payload.status === 503 && !this.limitsUnavailable.has(key)) {
            this.limitsUnavailable.add(key);
            this.say(
              "OpenCode usage limits are unavailable on this host; checking again in about 10 minutes",
            );
          }
          throw Object.assign(new Error("OpenCode usage read failed"), { payload });
        },
        {
          refresh: input.refresh,
          // A host with no OpenCode Console answers the limits 503 every time: ask once in a while.
          backOff:
            route === OPENCODE_GO
              ? {
                  ms: USAGE_UNAVAILABLE_BACKOFF_MS,
                  when: (error) => field(field(error, "payload"), "status") === 503,
                }
              : undefined,
        },
      )
      .catch(async (error: { payload?: OpenCodeCallResponse["payload"] }) => ({
        value: error.payload ?? (await this.forward(...args)).payload,
        stale: false,
      }));
    // The OpenDesign card says "last known" for a stored reading that answers a failed call.
    if (route === OPENDESIGN && reading!.stale) {
      const quota = field(field(field(reading!.value.body, "data"), "output"), "quota");
      if (isRecord(quota)) quota.stale = true;
    }
    return {
      type: "opencode.call.response",
      payload: { ...reading!.value, requestId: input.requestId },
    };
  }

  /** What a tunnel call is checked against before anything is read for it (policy.ts). */
  private callPolicy(scope: OpenCodeScope | undefined) {
    return {
      rpcMethods: this.options.rpcMethods ?? {},
      controlFolder: this.options.controlFolder ?? defaultControlFolder(),
      protectedPaths: [
        ...(this.options.protectedPaths ?? []),
        ...(this.connection.serviceFile ? [this.connection.serviceFile] : []),
      ],
      member: scope?.member,
    };
  }

  /** OpenCode's own answer, never the usage cache's. */
  async forward(
    permissions: readonly OpenCodePermission[],
    input: OpenCodeCallRequest,
    signal?: AbortSignal,
    clientId?: string,
    scope?: OpenCodeScope,
  ): Promise<OpenCodeCallResponse> {
    const payload: OpenCodeCallResponse["payload"] = {
      requestId: typeof input.requestId === "string" ? input.requestId : "",
      status: 0,
      headers: {},
      body: { encoding: "empty" },
      error: null,
    };
    const started = performance.now();
    let operation = "refused";
    let route = "unmatched";
    let refusalReason: string | undefined;
    let activationWaitMs = 0;
    let nativeCallMs = 0;
    let responseBytes: number | undefined;
    let sessionRead: true | undefined;
    try {
      const parsed = OpenCodeCallRequestSchema(input);
      if (parsed instanceof type.errors)
        throw new OpenCodePolicyFault("bad_request", "invalid_call", "Invalid OpenCode call");
      const policy = this.callPolicy(scope);
      const prepared = await prepareCall(policy, permissions, parsed, (name, template) => {
        operation = name;
        route = template;
      });
      await this.applyScope(scope, prepared, parsed.query, signal);
      const local = await this.localMarks(prepared, field(parsed.body, "input"), signal);
      if (local) {
        Object.assign(payload, local);
      } else {
        const endpoint = await this.callEndpoint(parsed.method, prepared);
        // A cold folder's plugins activate first; the call then gets its whole deadline. A wait that
        // runs out throws; any other readiness answer leaves the call to meet OpenCode's own answer.
        if (prepared.route.plugins && prepared.folder !== undefined) {
          const activationStarted = performance.now();
          try {
            await awaitLocationReady(this.connection, endpoint, prepared.folder, {
              pluginID: prepared.route.plugins === true ? undefined : prepared.route.plugins,
              signal,
              waitMs: this.options.activationWaitMs,
            });
          } finally {
            activationWaitMs = performance.now() - activationStarted;
          }
        }
        await this.refuseArchived(endpoint, prepared, signal);
        const nativeStarted = performance.now();
        const { response, native } = await this.sendCall(
          endpoint,
          prepared,
          parsed.method,
          signal,
          (bytes) => {
            responseBytes = bytes;
          },
        ).finally(() => {
          nativeCallMs = performance.now() - nativeStarted;
        });
        if (prepared.route.diffs && native.body.encoding === "json" && response.ok) {
          const rows = field(native.body.data, "data");
          await withholdPrivatePatches(policy, prepared.folder, rows);
        }
        await projectResponse(operation, response, native);
        await this.scopeResponse(scope, prepared, response.ok ? native : undefined, signal);
        Object.assign(payload, native);
      }
      sessionRead = nativeSessionRead(prepared);
    } catch (error) {
      const fault =
        error instanceof OpenCodeFault ? error : unexpectedFault(signal, undefined, error);
      if (fault instanceof OpenCodePolicyFault) refusalReason = fault.reason;
      this.options.onFault?.(fault, { requestId: payload.requestId, operation });
      // Annotated, so ArkType's precompiler can tell no Type is read.
      const described: { message: string } = fault;
      Object.assign(payload, {
        status: 0,
        headers: {},
        body: { encoding: "empty" },
        error: { code: fault.code, message: described.message },
      });
    }
    this.diagnostics.result(payload, {
      operation,
      route,
      refusalReason,
      durationMs: performance.now() - started,
      activationWaitMs,
      nativeCallMs,
      nativeBodyBytes: responseBytes,
      clientId,
      sessionRead,
    });
    return { type: "opencode.call.response", payload };
  }

  private async callEndpoint(method: OpenCodeCallRequest["method"], prepared: PreparedCall) {
    const endpoint = await this.connection.endpoint();
    if (method !== "GET" && !isReadOnlyRpcCall(prepared))
      await this.connection.requireTestedVersion(endpoint);
    return endpoint;
  }

  private async localMarks(prepared: PreparedCall, input: unknown, signal?: AbortSignal) {
    const { folder, route } = prepared;
    const serviceFile = this.connection.serviceFile;
    if (
      route.operation !== "rpc.marks.snapshot" ||
      !isRecord(input) ||
      Object.keys(input).length ||
      !folder ||
      !serviceFile ||
      this.options.endpoint
    )
      return undefined;
    let snapshot: Awaited<ReturnType<typeof readRegisteredMarks>>;
    try {
      const registration = await privateRegistration(serviceFile);
      const { pid } = Registration.assert(JSON.parse(registration));
      process.kill(pid, 0);
      snapshot = await readRegisteredMarks(folder, serviceFile, registration);
    } catch {
      // An unproven binding falls through to the authenticated native call.
      return undefined;
    }
    if (!snapshot) return undefined;
    signal?.throwIfAborted();
    return nativeResponse(Response.json({ output: snapshot }), false);
  }

  private async sendCall(
    endpoint: OpenCodeEndpoint,
    prepared: PreparedCall,
    method: OpenCodeCallRequest["method"],
    signal: AbortSignal | undefined,
    noteBytes: (bytes: number) => void,
  ) {
    signal?.throwIfAborted();
    // Native 2.3 removes the root before recursively deleting descendants. Once admitted,
    // interrupting that request can leave an orphan tree that retrying the root cannot reach.
    const deleting = prepared.route.operation === "session.remove";
    const caller = deleting ? undefined : signal;
    const timeout = AbortSignal.timeout(prepared.route.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let aborted = timeout;
    if (deleting) aborted = new AbortController().signal;
    else if (caller) aborted = AbortSignal.any([caller, timeout]);
    const pending = this.connection
      .fetch(endpoint, prepared.target, {
        method,
        headers: prepared.headers,
        body: prepared.body,
        signal: aborted,
      })
      .then(async (response) => ({
        response,
        native: await nativeResponse(response, prepared.route.bytes === true, noteBytes),
      }))
      .catch((error: unknown) => {
        if (error instanceof OpenCodeFault) throw error;
        // OpenCode can go away between a reply's headers and its body, where `fetch` no longer sees it.
        this.connection.requestFailed(aborted);
        throw unexpectedFault(caller, deleting ? undefined : timeout, error);
      });
    if (!deleting) return pending;
    const tracked = pending.finally(() => this.deletions.delete(tracked));
    this.deletions.set(tracked, prepared.params[0]);
    return untilDeadline(
      tracked,
      timeout,
      new OpenCodeFault(
        "timeout",
        "OpenCode is still deleting; the outcome is unknown until the session list refreshes.",
      ),
    );
  }

  /**
   * OpenCode 2.4.4 admits input to an archived session without restoring it, so input to a session
   * OpenCode reports archived is refused before it reaches OpenCode. Input goes on only for a
   * session OpenCode reads as live, or after OpenCode's own not-found for it, which is its answer to
   * the input too. Any other answer leaves the session unverified, so nothing is sent. An archive
   * can still land between this read and OpenCode's admission (docs/history.md).
   */
  private async refuseArchived(
    endpoint: OpenCodeEndpoint,
    prepared: PreparedCall,
    signal: AbortSignal | undefined,
  ) {
    if (!prepared.route.admitsInput) return;
    const sessionID = prepared.params[0];
    const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
    const reading = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let status: number | undefined;
    const client = nativeClient(this.connection, endpoint, reading, (value) => {
      status = value;
    });
    let session;
    try {
      session = await client.session.get({ sessionID });
    } catch (error) {
      signal?.throwIfAborted();
      if (status === 404 && isSessionNotFoundError(error) && error.sessionID === sessionID) return;
      throw new OpenCodeFault("opencode_unavailable", UNREAD_SESSION, {
        cause: faultCause("call", error instanceof ClientError ? error.cause : error),
      });
    }
    const time = session?.time;
    if (
      session?.id !== sessionID ||
      typeof time?.created !== "number" ||
      (time.archived !== undefined && typeof time.archived !== "number")
    )
      throw new OpenCodeFault("opencode_unavailable", UNREAD_SESSION);
    if (session.time.archived !== undefined)
      throw new OpenCodeFault(
        "session_archived",
        "This session is archived. Unarchive it to send.",
      );
  }

  async handle({
    connectionID,
    clientId,
    permissions,
    message,
    send,
    scope,
  }: OpenCodeHandleOptions) {
    if (scope) this.indexing ??= this.events.observe((event) => this.folders.learnEvent(event));
    if (message.type === "opencode.events.subscribe.request") {
      await this.events.subscribe({
        connectionID,
        permissions,
        request: message,
        send,
        ...(scope
          ? { visible: (event: OpenCodeNativeEvent) => this.eventVisible(scope, event) }
          : {}),
      });
      return;
    }
    if (message.type === "opencode.call.cancel.request") {
      const controller = this.inFlight.get(connectionID)?.get(message.target);
      controller?.abort();
      await send({
        type: "opencode.call.cancel.response",
        payload: {
          requestId: message.requestId,
          target: message.target,
          cancelled: controller !== undefined,
        },
      });
      return;
    }
    const calls = this.inFlight.get(connectionID) ?? new Map<string, AbortController>();
    this.inFlight.set(connectionID, calls);
    const controller = new AbortController();
    calls.get(message.requestId)?.abort();
    calls.set(message.requestId, controller);
    try {
      const response = await this.call(permissions, message, controller.signal, clientId, scope);
      await send(response);
    } finally {
      if (calls.get(message.requestId) === controller) calls.delete(message.requestId);
      if (calls.size === 0 && this.inFlight.get(connectionID) === calls)
        this.inFlight.delete(connectionID);
    }
  }

  detach(connectionID: string) {
    this.events.detach(connectionID);
    for (const controller of this.inFlight.get(connectionID)?.values() ?? []) controller.abort();
    this.inFlight.delete(connectionID);
  }

  /** A daemon's own host-wide event for the apps' discovery subscriptions (an extension's invalidation). */
  publish(event: OpenCodeNativeEvent) {
    this.events.publish(event);
  }

  /** A scope's own answer to a call (its extension's RPCs), as a native JSON response. */
  private async answer(
    scope: OpenCodeScope,
    input: OpenCodeCallRequest,
    signal?: AbortSignal,
  ): Promise<OpenCodeCallResponse | undefined> {
    const parsed = OpenCodeCallRequestSchema(input);
    if (parsed instanceof type.errors) return undefined;
    const payload: OpenCodeCallResponse["payload"] = {
      requestId: parsed.requestId,
      status: 0,
      headers: {},
      body: { encoding: "empty" },
      error: null,
    };
    try {
      const answered = await scope.answer!(parsed, signal);
      if (!answered) return undefined;
      Object.assign(
        payload,
        await nativeResponse(Response.json(answered.body, { status: answered.status }), false),
      );
    } catch (error) {
      const fault =
        error instanceof OpenCodeFault ? error : unexpectedFault(signal, undefined, error);
      const described: { message: string } = fault;
      Object.assign(payload, { error: { code: fault.code, message: described.message } });
    }
    return { type: "opencode.call.response", payload };
  }

  /** The session's folder, from the index or OpenCode; null when OpenCode has no such session. */
  private async folderOfSession(sessionID: string, signal?: AbortSignal) {
    const known = this.folders.session(sessionID);
    if (known !== undefined) return known;
    if (this.missingSessions.has(sessionID)) return null;
    const endpoint = await this.connection.endpoint();
    const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
    const client = nativeClient(
      this.connection,
      endpoint,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
    let session;
    try {
      session = await client.session.get({ sessionID });
    } catch (error) {
      if (isSessionNotFoundError(error) && error.sessionID === sessionID) {
        this.missingSessions.add(sessionID);
        if (this.missingSessions.size > MAX_REMEMBERED)
          this.missingSessions.delete(this.missingSessions.values().next().value!);
        return null;
      }
      throw unexpectedFault(signal, timeout, error);
    }
    const folder = session?.location?.directory;
    if (typeof folder !== "string") return null;
    this.folders.noteSession(sessionID, folder);
    return folder;
  }

  /**
   * The folder of the automation a host route names (`/api/experimental/automation/{automationID}…`), null when OpenCode
   * has none by that id. Anything else OpenCode answers refuses the call, so a scope never runs blind.
   */
  private async folderOfAutomation(
    automationID: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const known = this.automationFolders.get(automationID);
    if (known !== undefined) return known;
    const automation = await this.automation(automationID, signal);
    if (automation === null) return null;
    const folder = field(automation, "directory");
    if (typeof folder !== "string" || !folder) throw hiddenFolderFault();
    this.automationFolders.set(automationID, folder);
    if (this.automationFolders.size > MAX_REMEMBERED)
      this.automationFolders.delete(this.automationFolders.keys().next().value!);
    return folder;
  }

  /** The automation as OpenCode holds it now; null when there is none, undefined when it can't be read. */
  private async automation(automationID: string, signal?: AbortSignal): Promise<unknown> {
    const endpoint = await this.connection.endpoint();
    const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
    const url = `${endpoint.url.replace(/\/+$/, "")}/api/experimental/automation/${encodeURIComponent(automationID)}`;
    let response: Response;
    try {
      response = await this.connection.fetch(endpoint, url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      throw unexpectedFault(signal, timeout, error);
    }
    if (response.status === 404) return null;
    const body: unknown = response.ok ? await response.json() : undefined;
    return field(body, "data");
  }

  /** An automation is named by its id alone: its folder decides, as a session's does. */
  private async scopeAutomation(
    prepared: PreparedCall,
    folders: ScopeFolders,
    signal?: AbortSignal,
  ) {
    if (!prepared.route.path.startsWith(AUTOMATION_ROUTE)) return;
    const folder = await this.folderOfAutomation(prepared.params[0], signal);
    if (folder && (folders.hidden(folder) || folders.outside(folder))) throw hiddenFolderFault();
  }

  /** The folder host-wide plugin calls run in: the scope's visible folders never close it to them. */
  private controlPath(): string {
    return this.options.controlFolder ?? defaultControlFolder();
  }

  private isControlCall(prepared: PreparedCall): boolean {
    const { operation } = prepared.route;
    return (
      operation.startsWith("rpc.") &&
      this.options.rpcMethods?.[operation.slice("rpc.".length)]?.folder === "control"
    );
  }

  /**
   * Refuses a call that names a folder the scope hides, a session in one or a project of one, wherever it names it
   * (path, query or body), or whose own folder, session or project is outside the folders it shows; and stamps a
   * prompt as the scope asks.
   */
  private async applyScope(
    scope: OpenCodeScope | undefined,
    prepared: PreparedCall,
    query: unknown,
    signal?: AbortSignal,
  ) {
    if (!scope) return;
    const body: unknown = prepared.body === undefined ? null : JSON.parse(prepared.body);
    const folders = scopeFolders(scope);
    if (folders) {
      const refuse = () => {
        throw new OpenCodePolicyFault(
          "permission_denied",
          "hidden_folder",
          "OpenCode operation is not authorized",
        );
      };
      if (prepared.folder && !this.isControlCall(prepared) && folders.outside(prepared.folder))
        refuse();
      await this.scopeAutomation(prepared, folders, signal);
      for (const value of namedStrings([
        prepared.folder ?? null,
        prepared.params,
        query ?? null,
        body,
      ])) {
        // A session or project is checked against both lists; a written path only against the hidden folders.
        let folder: string | null | undefined;
        if (isSessionId(value)) folder = await this.folderOfSession(value, signal);
        else if (!value.startsWith("/")) folder = this.folders.project(value);
        else if (folders.hidden(value)) refuse();
        if (folder && (folders.hidden(folder) || folders.outside(folder))) refuse();
      }
    }
    if (scope.member) await this.applyMember(scope, scope.member, prepared, body, signal);
    if (scope.prompt && prepared.route.operation === "session.prompt" && isRecord(body))
      prepared.body = JSON.stringify(scope.prompt(body, prepared.params[0]));
  }

  /**
   * What a household member's call must also keep to, beyond the folders it names (policy.ts): the sessions and the
   * automation it names run in an agent folder itself, and a file it attaches is really in one or the daemon's uploads.
   */
  private async applyMember(
    scope: OpenCodeScope,
    member: MemberRules,
    prepared: PreparedCall,
    body: unknown,
    signal?: AbortSignal,
  ) {
    const { operation, path } = prepared.route;
    if (!member.allowsCall(operation, body)) throw memberFault();
    // Running, resuming or changing a schedule arms what it already holds, so that must be a member's too.
    if (
      ARMS_AUTOMATION.has(operation) &&
      !member.allowsCall(
        "experimental.automation.create",
        await this.automation(prepared.params[0], signal),
      )
    )
      throw memberFault();
    const agents = scope.visibleFolders?.() ?? new Set<string>();
    const folders: unknown[] = [];
    if (path.startsWith(AUTOMATION_ROUTE))
      folders.push(await this.folderOfAutomation(prepared.params[0], signal));
    // The pending list only reads folders OpenCode already has open, so naming a session there opens nothing.
    if (operation !== "rpc.sessions.pending.list")
      for (const value of namedStrings([prepared.params, body]))
        if (isSessionId(value)) folders.push(await this.folderOfSession(value, signal));
    for (const folder of folders)
      if (typeof folder === "string" && !(await isScopeFolder(folder, agents))) throw memberFault();
    if (!(await attachesWithin(body, [...agents, member.uploads]))) throw memberFault();
  }

  /** A cross-folder answer (host routes, control-folder RPCs) without what the scope hides. */
  private async scopeResponse(
    scope: OpenCodeScope | undefined,
    prepared: PreparedCall,
    native: Awaited<ReturnType<typeof nativeResponse>> | undefined,
    signal?: AbortSignal,
  ) {
    if (!scope || native?.body.encoding !== "json") return;
    if (prepared.route.scope !== "host" && !this.isControlCall(prepared)) return;
    const data = native.body.data;
    this.folders.learn(data);
    const folders = scopeFolders(scope);
    if (!folders) return;
    const out = (path: string) => folders.hidden(path) || folders.outside(path);
    const unknown = [...namedStrings(data)].filter(
      (value) =>
        isSessionId(value) &&
        this.folders.session(value) === undefined &&
        !this.missingSessions.has(value),
    );
    await Promise.all(
      unknown.slice(0, 64).map((sessionID) =>
        this.folderOfSession(sessionID, signal).catch(() => {
          // A session OpenCode can't place now stays unknown, and the filter below withholds it.
          return undefined;
        }),
      ),
    );
    const filtered = withoutHidden(data, {
      folder: out,
      // A session whose folder stays unknown is withheld.
      session: (sessionID) => {
        if (this.missingSessions.has(sessionID)) return false;
        const folder = this.folders.session(sessionID);
        return folder === undefined || out(folder);
      },
      project: (projectID) => {
        const folder = this.folders.project(projectID);
        return folder !== undefined && out(folder);
      },
    });
    if (filtered === data) return;
    native.body.data = filtered;
    delete native.headers["content-length"];
    delete native.headers.etag;
    delete native.headers["last-modified"];
  }

  private eventVisible(scope: OpenCodeScope, event: OpenCodeNativeEvent): boolean {
    const folders = scopeFolders(scope);
    if (!folders) return true;
    const out = (path: string) =>
      folders.hidden(path) || (folders.outside(path) && path !== this.controlPath());
    const location = field(event.location, "directory");
    if (typeof location === "string") return !out(location);
    const sessionID = field(event.data, "sessionID");
    if (typeof sessionID !== "string") return true;
    const folder = this.folders.session(sessionID);
    return folder === undefined || !out(folder);
  }

  // Trusted daemon consumers (push, problem log) read the same upstream stream, unfiltered.
  observeEvents(listener: (event: OpenCodeNativeEvent) => void): () => void {
    return this.events.observe(listener);
  }

  async close(): Promise<void> {
    for (const connectionID of this.inFlight.keys()) this.detach(connectionID);
    if (this.deletions.size) {
      try {
        await untilDeadline(
          Promise.allSettled(this.deletions.keys()),
          AbortSignal.timeout(DELETE_DRAIN_MS),
          new OpenCodeFault("timeout", "Native deletion drain timed out"),
        );
      } catch {
        this.options.logger?.warn(
          { sessionIDs: [...this.deletions.values()], timeoutMs: DELETE_DRAIN_MS },
          "Closing with unfinished native session deletions; their outcomes are unknown",
        );
      }
    }
    this.indexing?.();
    await this.events.close();
  }
}

/**
 * An RPC read or project list the app can keep (packages/app/src/core/api.ts `revalidate`): when the call carries
 * `if-none-match`, a JSON 200 gets an `etag`, the hash of what this daemon sends after its projections and the
 * scope's filter, and a tag that still matches gets a 304 without a body, so a return visit's unchanged lists cost a
 * few bytes. Calls without the header and every other answer are left as they are.
 */
function revalidated(
  input: OpenCodeCallRequest,
  response: OpenCodeCallResponse,
): OpenCodeCallResponse {
  const tag = input.headers?.["if-none-match"];
  const payload = response.payload;
  const kept =
    (input.method === "POST" && input.path.startsWith("/api/rpc/")) ||
    (input.method === "GET" && input.path === "/api/project");
  if (typeof tag !== "string" || !kept) return response;
  if (payload.status !== 200 || payload.error !== null || payload.body.encoding !== "json")
    return response;
  const hash = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(payload.body.data) ?? "")
    .digest("base64url");
  const etag = `"${hash}"`;
  if (tag === etag)
    return {
      ...response,
      payload: { ...payload, status: 304, headers: { etag }, body: { encoding: "empty" } },
    };
  return { ...response, payload: { ...payload, headers: { ...payload.headers, etag } } };
}

/**
 * Rows of native `/api/project` in a throwaway folder come back `temporary: true`, so the app's project lists
 * leave them out (oc-plugin's rule, `project-projection`).
 * OpenCode archives the project whose folders are gone, so nothing else is projected.
 */
async function projectResponse(
  operation: string,
  response: Response,
  native: Awaited<ReturnType<typeof nativeResponse>>,
) {
  if (native.body.encoding !== "json" || !response.ok) return;
  if (operation !== "project.list" || !Array.isArray(native.body.data)) return;
  const projected = await markTemporaryProjects(native.body.data);
  if (projected === native.body.data) return;
  native.body.data = projected;
  delete native.headers["content-length"];
  delete native.headers.etag;
  delete native.headers["last-modified"];
}

async function untilDeadline<Value>(
  pending: Promise<Value>,
  timeout: AbortSignal,
  fault: OpenCodeFault,
) {
  const expiry = Promise.withResolvers<never>();
  const expired = () => expiry.reject(fault);
  timeout.addEventListener("abort", expired, { once: true });
  if (timeout.aborted) expired();
  try {
    return await Promise.race([pending, expiry.promise]);
  } finally {
    timeout.removeEventListener("abort", expired);
  }
}

const UNREAD_SESSION = "OpenCode could not read the session, so nothing was sent.";

function memberFault() {
  return new OpenCodePolicyFault(
    "permission_denied",
    "member_refused",
    "OpenCode operation is not authorized",
  );
}

// Native errors can name the service URL, so only a code and a fixed message leave. The fixed
// message names what is down, as the app's sidebar and Settings do.
function hiddenFolderFault() {
  return new OpenCodePolicyFault(
    "permission_denied",
    "hidden_folder",
    "OpenCode operation is not authorized",
  );
}

function unexpectedFault(
  signal: AbortSignal | undefined,
  timeout: AbortSignal | undefined,
  error: unknown,
) {
  if (signal?.aborted) return new OpenCodeFault("cancelled", "The call was cancelled");
  if (timeout?.aborted) return new OpenCodeFault("timeout", "OpenCode did not answer in time");
  return new OpenCodeFault("opencode_unavailable", OPENCODE_UNAVAILABLE, {
    cause: faultCause("call", error),
  });
}
