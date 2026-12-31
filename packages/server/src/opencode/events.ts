import { type } from "arktype";
import { sseReader } from "hoorse-oc-plugin/sse";
import { passiveCompletionNotice } from "@hoorse/protocol/completion-delivery";
import {
  OPENCODE_DEMAND_LIMITS,
  OpenCodeEventsSubscribeRequestSchema,
  OpenCodeNativeEventSchema,
  type OpenCodeEventMessage,
  type OpenCodeEventsGap,
  type OpenCodeEventsSubscribeRequest,
  type OpenCodeEventsSubscribeResponse,
  type OpenCodeGapReason,
  type OpenCodeNativeEvent,
  type OpenCodeReplayCursor,
  type OpenCodeStreamPosition,
} from "@hoorse/protocol/opencode";
import { OpenCodeConnection, OpenCodeFault } from "./connection.js";
import { checkFolder, requirePermissions } from "./policy.js";
import type { OpenCodePermission } from "@hoorse/protocol/opencode-routes";
import { EventStreamDiagnostics } from "./diagnostics.js";
import { field, isNonNullObject } from "@hoorse/protocol/guards";

class StreamFault extends Error {
  constructor(readonly reason: "invalid_event" | "event_too_large") {
    super(reason);
  }
}

function streamFailureReason(error: unknown, fallback: string) {
  if (error instanceof OpenCodeFault) return error.code;
  if (error instanceof StreamFault) return error.reason;
  if (error instanceof SyntaxError) return "invalid_event";
  return fallback;
}

interface EventIdleClock {
  wallNow(): number;
  awakeNow(): number;
  schedule(callback: () => void, ms: number): () => void;
}

const eventIdleClock: EventIdleClock = {
  wallNow: Date.now,
  awakeNow: () => performance.now(),
  schedule(callback, ms) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};
const SUSPEND_GAP_MS = 5_000;

export interface OpenCodeEventsOptions {
  // Per subscription. Past either bound the queue is dropped and an overflow gap sent.
  // Bytes are counted as the characters of each event's JSON.
  maxQueuedEvents?: number;
  maxQueuedBytes?: number;
  // Leading + trailing: the first event after a quiet window goes at once, the rest of a
  // burst waits, so a subscription gets at most one message per window.
  batchWindowMs?: number;
  // OpenCode writes a heartbeat every 15 s. A stream whose headers or bytes stop for this
  // long is reconnected.
  eventIdleTimeoutMs?: number;
  eventIdleClock?: EventIdleClock;
  // The shared stream's retained suffix for apps that reconnect with a cursor, in events and
  // in UTF-8 bytes of their JSON. OpenChamber's bounds: 2,048 events and 8 MiB.
  replayEvents?: number;
  replayBytes?: number;
}

type Outbound = OpenCodeEventsSubscribeResponse | OpenCodeEventMessage | OpenCodeEventsGap;
export type OpenCodeEventSend = (message: Outbound) => void | Promise<void>;

const { folders: MAX_FOLDERS, sessions: MAX_SESSIONS } = OPENCODE_DEMAND_LIMITS;
const MAX_FRAME_CHARS = 8 * 1024 * 1024;
const MAX_EVENTS_PER_MESSAGE = 512;

// Tier 1, host-wide light discovery: the session list, its status and needs-input badges.
// OpenCode 2.2.6 never publishes `session.status` or `session.idle`; status is the
// execution events plus GET /api/session/active.
const DISCOVERY = new Set([
  "session.created",
  "session.deleted",
  "session.renamed",
  "session.archived",
  "session.unarchived",
  "session.metadata.updated",
  "session.moved",
  "session.forked",
  "session.viewed",
  "session.execution.started",
  "session.inbox.enqueued",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  "project.updated",
  "worktree.updated",
  "worktree.resolved",
]);
// Tier 2, the selected folders' catalogs. Invalidations only: their data is `{}` or names.
// Without a location they go to every subscription that selected a folder.
const CATALOG = new Set([
  "agent.updated",
  "model.updated",
  "provider.updated",
  "integration.updated",
  "command.updated",
  "skill.updated",
  "reference.updated",
  "config.updated",
  "plugin.updated",
  "mcp.status.changed",
  "mcp.resources.changed",
  "vcs.branch.updated",
  "location.shutdown",
]);
const HOST_CATALOG = new Set(["models-dev.refreshed", "credential.updated", "credential.switched"]);
// opencode-improved events (CONTRACTS §4.3). Host-wide ones reach discovery from any folder;
// the rest reach subscriptions that selected the folder that emitted them.
const PLUGIN_EVENT = "rpc.opencode-improved.";
const HOST_PLUGIN_EVENTS = new Set(
  ["ccproxy.event", "config.changed", "marks.changed"].map((name) => PLUGIN_EVENT + name),
);
// The daemon's own push reads this one; no client does, so its folder's subscribers don't get it either.
const EDGES_CHANGED = PLUGIN_EVENT + "edges.changed";
const pluginEvent = (type: string) => type.startsWith(PLUGIN_EVENT) && type !== EDGES_CHANGED;
// Tier 3 also carries OpenCode's own goal plugin event, keyed by session.
const SESSION_RPC_EVENTS = new Set(["rpc.opencode.goal.changed"]);
const JOB_UPDATED = "experimental.job.updated";
// A job's start time is on OpenCode's clock, which can run ahead of the daemon's on its host.
const JOB_CLOCK_ALLOWANCE_MS = 60_000;

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function sessionOf(event: OpenCodeNativeEvent): string | undefined {
  if (event.type === JOB_UPDATED) return text(field(field(event.data, "info"), "sessionID"));
  return (
    text(field(event.data, "sessionID")) ?? text(field(field(event.data, "form"), "sessionID"))
  );
}
function folderOf(event: OpenCodeNativeEvent): string | undefined {
  return text(field(event.location, "directory"));
}

interface Demand {
  discovery: boolean;
  folders: ReadonlySet<string>;
  sessions: ReadonlySet<string>;
  // A scoped connection's filter (scope.ts): events from folders it may not see never reach it.
  visible?: (event: OpenCodeNativeEvent) => boolean;
}
function discoveryEvent(type: string) {
  return (
    type === "hoorse.background-shells.changed" ||
    DISCOVERY.has(type) ||
    HOST_CATALOG.has(type) ||
    HOST_PLUGIN_EVENTS.has(type)
  );
}

// Native job updates (`experimental.job.updated`, via `changesRunningJobs`) are authoritative
// for the running-job list: OpenCode publishes one when a background job starts or ends, and the
// daemon's native parity proof covers running/completed/cancelled. Shell lifecycle and tool
// events only repeated that signal, so they no longer invalidate host discovery. Execution and
// synthetic shell-inbox events stay as fallbacks for shells with no native job update.
function invalidatesBackgroundShells(event: OpenCodeNativeEvent) {
  const item = field(event.data, "item");
  return (
    event.type === "session.execution.started" ||
    event.type === "session.execution.succeeded" ||
    event.type === "session.execution.failed" ||
    event.type === "session.execution.interrupted" ||
    (event.type === "session.inbox.enqueued" &&
      field(item, "type") === "synthetic" &&
      field(field(field(item, "payload"), "metadata"), "source") === "shell")
  );
}
function wanted(demand: Demand, event: OpenCodeNativeEvent): boolean {
  const type = event.type;
  if (demand.discovery && discoveryEvent(type)) return true;
  const folder = folderOf(event);
  const session = sessionOf(event);
  if (demand.folders.size > 0) {
    const atFolder = folder !== undefined && demand.folders.has(folder);
    if (CATALOG.has(type) && (folder === undefined || atFolder)) return true;
    if (HOST_CATALOG.has(type)) return true;
    if (atFolder && pluginEvent(type)) return true;
    if (type.startsWith("form.") && session === "global" && atFolder) return true;
  }
  if (session === undefined || !demand.sessions.has(session)) return false;
  return (
    type === JOB_UPDATED ||
    type.startsWith("session.") ||
    type.startsWith("permission.") ||
    type.startsWith("form.") ||
    SESSION_RPC_EVENTS.has(type)
  );
}

// A form answer is what a person typed, possibly a token an MCP server asked for. Only the
// viewers of that session get it; other tiers get the reply without `answer`, which is all
// OpenCode's own store reads (it settles the form like `form.cancelled`).
function delivered(demand: Demand, event: OpenCodeNativeEvent): OpenCodeNativeEvent | undefined {
  if (!wanted(demand, event)) return undefined;
  if (demand.visible && !demand.visible(event)) return undefined;
  if (event.type === "hoorse.background-shells.changed") return { type: event.type, data: {} };
  if (event.type === "session.inbox.enqueued" && !demand.sessions.has(sessionOf(event) ?? "")) {
    if (passiveCompletionNotice(event.data)) return undefined;
    // Discovery needs cancellation identity, never the newly queued prompt or attachments.
    return {
      ...event,
      type: "rpc.hoorse.notifications.activity",
      data: { sessionID: sessionOf(event) },
    };
  }
  if (event.type !== "form.replied") return event;
  const session = sessionOf(event);
  if (session !== undefined && demand.sessions.has(session)) return event;
  const { answer: _answer, ...data } = isNonNullObject(event.data) ? event.data : {};
  return { ...event, data };
}

type Item =
  | { kind: "event"; epoch: string; event: OpenCodeNativeEvent; bytes: number; id: number }
  | { kind: "gap"; epoch: string; reason: OpenCodeGapReason; stream: OpenCodeStreamPosition };

interface ReplayEntry {
  id: number;
  event: OpenCodeNativeEvent;
  // The event's raw text length, which bounds a subscription queue.
  length: number;
  // Its UTF-8 byte length, which bounds the replay log.
  bytes: number;
}

// The bounded suffix of the shared upstream stream that reconnecting apps resume from. Each
// connection to OpenCode's `/api/event` starts a new epoch: that stream has no resume cursor,
// so nothing carries across it. Events are numbered from 1 within an epoch.
class ReplayLog {
  epoch: string | null = null;
  private startedAt: number | null = null;
  private last = 0;
  private entries: ReplayEntry[] = [];
  private head = 0;
  private bytes = 0;
  // The oldest cursor that still resumes: every event after it is retained.
  private floor = 0;
  constructor(
    private readonly maxEvents: number,
    private readonly maxBytes: number,
  ) {}
  begin() {
    this.epoch = crypto.randomUUID();
    this.startedAt = Date.now();
    this.last = 0;
    this.floor = 0;
    this.clear();
  }
  end() {
    this.epoch = null;
    this.startedAt = null;
    this.clear();
  }
  private clear() {
    this.entries = [];
    this.head = 0;
    this.bytes = 0;
  }
  append(event: OpenCodeNativeEvent, length: number, bytes: number): number {
    const id = ++this.last;
    if (bytes > this.maxBytes) {
      // Live apps still get it; replay can't cross it, so coverage restarts after it.
      this.clear();
      this.floor = id;
      return id;
    }
    this.entries.push({ id, event, length, bytes });
    this.bytes += bytes;
    while (this.entries.length - this.head > this.maxEvents || this.bytes > this.maxBytes) {
      const dropped = this.entries[this.head++];
      this.bytes -= dropped.bytes;
      this.floor = dropped.id;
    }
    if (this.head >= 64 || this.head === this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
    return id;
  }
  cursor(id = this.last): OpenCodeReplayCursor | null {
    return this.epoch ? { epoch: this.epoch, lastEventId: id } : null;
  }
  position(): OpenCodeStreamPosition {
    return { cursor: this.cursor(), startedAt: this.startedAt, serverTime: Date.now() };
  }
  // Every retained event after `cursor`, or undefined when some of them are gone.
  after(cursor: OpenCodeReplayCursor) {
    if (!this.epoch || cursor.epoch !== this.epoch) return undefined;
    if (cursor.lastEventId < this.floor || cursor.lastEventId > this.last) return undefined;
    const first = this.entries[this.head]?.id ?? this.last + 1;
    return this.entries.slice(this.head + Math.max(0, cursor.lastEventId + 1 - first));
  }
}

// The demand a resume's replay is filtered by, in place of the subscription's own: the part a
// widened subscription's cursor was earned under. It can only narrow the subscription's demand.
async function replayDemandOf(
  given: { discovery: boolean; folders: string[]; sessions: string[] } | undefined,
  demand: Demand,
): Promise<Demand | undefined> {
  if (!given) return undefined;
  const replay: Demand = {
    discovery: given.discovery,
    folders: new Set(await Promise.all(given.folders.map(checkFolder))),
    sessions: new Set(given.sessions),
    ...(demand.visible ? { visible: demand.visible } : {}),
  };
  const within =
    (!replay.discovery || demand.discovery) &&
    [...replay.folders].every((folder) => demand.folders.has(folder)) &&
    [...replay.sessions].every((session) => demand.sessions.has(session));
  if (!within)
    throw new OpenCodeFault(
      "bad_request",
      "A replay demand must be within the subscription's demand",
    );
  return replay;
}

interface Subscription {
  id: string;
  epoch: string;
  demand: Demand;
  send: OpenCodeEventSend;
  queue: Item[];
  queuedEvents: number;
  queuedBytes: number;
  // Holds delivery until the subscribe response is out, so it precedes every event.
  held: boolean;
  flushing: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  lastFlush: number;
  closed: boolean;
}

export class OpenCodeEvents {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly pending = new Map<string, object>();
  private readonly listeners = new Set<(event: OpenCodeNativeEvent) => void>();
  private readonly controller = new AbortController();
  private readonly done: Promise<void>;
  private readonly replay: ReplayLog;
  private connected = false;
  // Jobs this stream has seen running, and when the stream began on the daemon's clock.
  private readonly runningJobs = new Set<string>();
  private readonly sideThreads = new Set<string>();
  private jobsSeenSince: number | null = null;
  constructor(
    private readonly connection: OpenCodeConnection,
    private readonly options: OpenCodeEventsOptions = {},
  ) {
    this.replay = new ReplayLog(
      options.replayEvents ?? 2_048,
      options.replayBytes ?? 8 * 1024 * 1024,
    );
    // One upstream stream per service, from start to close, apps connected or not.
    this.done = this.run(this.controller.signal);
  }

  /**
   * A daemon's own host-wide event (an extension's invalidation), delivered to discovery subscriptions as OpenCode's
   * are, and replayed on resume like them: an app that resumes does not refetch what these events tell it.
   */
  publish(event: OpenCodeNativeEvent) {
    const data = JSON.stringify(event);
    const id = this.replay.append(event, data.length, Buffer.byteLength(data));
    for (const subscription of this.subscriptions.values()) {
      const { demand } = subscription;
      if (demand.discovery && (!demand.visible || demand.visible(event)))
        this.enqueue(subscription, event, data.length, id);
    }
  }

  observe(listener: (event: OpenCodeNativeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // The demand a request selects, after the checks that gate it, and what its resume replays by.
  private async admit(
    permissions: readonly OpenCodePermission[],
    request: OpenCodeEventsSubscribeRequest,
    visible?: (event: OpenCodeNativeEvent) => boolean,
  ) {
    const parsed = OpenCodeEventsSubscribeRequestSchema(request);
    if (parsed instanceof type.errors)
      throw new OpenCodeFault("bad_request", "Invalid OpenCode event demand");
    requirePermissions(permissions, ["session.read", "daemon.read"]);
    if (parsed.folders.length > MAX_FOLDERS || parsed.sessions.length > MAX_SESSIONS)
      throw new OpenCodeFault(
        "bad_request",
        `A subscription selects at most ${MAX_FOLDERS} folders and ${MAX_SESSIONS} sessions`,
      );
    // `global` forms belong to a folder's tier, not to a viewed session.
    if (parsed.sessions.includes("global"))
      throw new OpenCodeFault("bad_request", "Select a folder to follow its global forms");
    const folders = await Promise.all(parsed.folders.map(checkFolder));
    const demand: Demand = {
      discovery: parsed.discovery,
      folders: new Set(folders),
      sessions: new Set(parsed.sessions),
      ...(visible ? { visible } : {}),
    };
    const resume: OpenCodeReplayCursor | undefined = parsed.resume;
    const replayDemand = resume ? await replayDemandOf(parsed.replayDemand, demand) : undefined;
    return { demand, resume, replayDemand };
  }

  async subscribe(options: {
    connectionID: string;
    permissions: readonly OpenCodePermission[];
    request: OpenCodeEventsSubscribeRequest;
    send: OpenCodeEventSend;
    visible?: (event: OpenCodeNativeEvent) => boolean;
  }) {
    const { connectionID, permissions, request, send } = options;
    const token = {};
    this.pending.set(connectionID, token);
    const current = () =>
      !this.controller.signal.aborted && this.pending.get(connectionID) === token;
    let admitted: Awaited<ReturnType<typeof this.admit>>;
    try {
      admitted = await this.admit(permissions, request, options.visible);
    } catch (error) {
      // Annotated, so ArkType's precompiler can tell no Type is read.
      const fault: { code: OpenCodeFault["code"]; message: string } =
        error instanceof OpenCodeFault
          ? error
          : new OpenCodeFault("bad_request", "Invalid OpenCode event demand");
      if (current()) this.pending.delete(connectionID);
      await send({
        type: "opencode.events.subscribe.response",
        payload: {
          requestId: request.requestId,
          subscriptionId: null,
          epoch: null,
          error: { code: fault.code, message: fault.message },
        },
      });
      return;
    }
    const { demand, resume, replayDemand } = admitted;
    // A newer request from the same connection supersedes this one; its caller still gets an answer.
    if (!current()) {
      await send({
        type: "opencode.events.subscribe.response",
        payload: {
          requestId: request.requestId,
          subscriptionId: null,
          epoch: null,
          error: { code: "cancelled", message: "A newer subscribe request replaced this one" },
        },
      });
      return;
    }
    this.pending.delete(connectionID);
    const previous = this.subscriptions.get(connectionID);
    this.end(connectionID);
    const empty = !demand.discovery && demand.folders.size === 0 && demand.sessions.size === 0;
    if (empty) {
      await send({
        type: "opencode.events.subscribe.response",
        payload: { requestId: request.requestId, subscriptionId: null, epoch: null, error: null },
      });
      return;
    }
    const subscription: Subscription = {
      id: previous?.id ?? crypto.randomUUID(),
      epoch: crypto.randomUUID(),
      demand,
      send,
      queue: [],
      queuedEvents: 0,
      queuedBytes: 0,
      held: true,
      flushing: false,
      timer: undefined,
      lastFlush: 0,
      closed: false,
    };
    this.subscriptions.set(connectionID, subscription);
    // In the same step as registering, so the replay and live events meet without a gap.
    const replayedEvents = resume ? this.replayInto(subscription, resume, replayDemand) : false;
    const replayed = resume ? replayedEvents !== false : undefined;
    const stream = this.replay.position();
    this.connection.logger?.debug(
      { subscriptionId: subscription.id, replayed },
      "OpenCode event subscription started",
    );
    try {
      await send({
        type: "opencode.events.subscribe.response",
        payload: {
          requestId: request.requestId,
          subscriptionId: subscription.id,
          epoch: subscription.epoch,
          error: null,
          ...(replayed === undefined ? {} : { replayed }),
          ...(replayedEvents === false ? {} : { replayedEvents }),
          stream,
        },
      });
    } catch {
      if (this.subscriptions.get(connectionID) === subscription) this.end(connectionID);
      return;
    }
    subscription.held = false;
    this.schedule(subscription);
  }

  // Queues the retained events after `cursor` that `replayed` selects: the demand the cursor was
  // earned under, which is the subscription's own unless it widened. A session or folder the
  // subscription adds has no replay, so its reader starts from the response and sees no half of a
  // history. False when the suffix no longer covers the cursor, or the replay would overflow the
  // queue: the app resets. Otherwise how many events it queued.
  private replayInto(
    subscription: Subscription,
    cursor: OpenCodeReplayCursor,
    replayed: Demand = subscription.demand,
  ): number | false {
    const suffix = this.replay.after(cursor);
    if (!suffix) return false;
    const items: Item[] = [];
    let bytes = 0;
    for (const entry of suffix) {
      const event = delivered(replayed, entry.event);
      if (!event) continue;
      items.push({
        kind: "event",
        epoch: subscription.epoch,
        event,
        bytes: entry.length,
        id: entry.id,
      });
      bytes += entry.length;
    }
    if (
      items.length > (this.options.maxQueuedEvents ?? 4_096) ||
      bytes > (this.options.maxQueuedBytes ?? 8 * 1024 * 1024)
    )
      return false;
    subscription.queue.push(...items);
    subscription.queuedEvents += items.length;
    subscription.queuedBytes += bytes;
    return items.length;
  }

  detach(connectionID: string) {
    this.pending.delete(connectionID);
    this.end(connectionID);
  }
  private end(connectionID: string) {
    const subscription = this.subscriptions.get(connectionID);
    if (!subscription) return;
    this.connection.logger?.debug(
      { subscriptionId: subscription.id },
      "OpenCode event subscription ended",
    );
    subscription.closed = true;
    subscription.queue = [];
    clearTimeout(subscription.timer);
    this.subscriptions.delete(connectionID);
  }
  async close(): Promise<void> {
    this.controller.abort();
    this.listeners.clear();
    for (const connectionID of this.subscriptions.keys()) this.detach(connectionID);
    await this.done;
  }

  private idleTimeoutMs() {
    return this.options.eventIdleTimeoutMs ?? 45_000;
  }

  private async run(signal: AbortSignal) {
    const diagnostics = new EventStreamDiagnostics(this.connection);
    while (!signal.aborted) {
      let reason = "network";
      try {
        const endpoint = await this.connection.endpoint();
        // Upstream fetches have no idle timer of their own, so an attempt whose headers don't
        // arrive within the idle window is abandoned; after them, `consume` watches silence.
        const attempt = new AbortController();
        const headers = setTimeout(() => {
          reason = "headers_timeout";
          attempt.abort();
        }, this.idleTimeoutMs());
        let response: Response;
        try {
          response = await this.connection.fetch(endpoint, "/api/event", {
            signal: AbortSignal.any([signal, attempt.signal]),
            headers: { accept: "text/event-stream" },
          });
        } finally {
          clearTimeout(headers);
        }
        if (!response.ok || !response.body) {
          reason = response.status === 401 || response.status === 403 ? "auth" : "http";
          await response.body?.cancel();
          throw new Error("OpenCode event stream is unavailable");
        }
        reason = await this.consume(response.body, signal, () => {
          diagnostics.recovered();
          // Each instance's version is checked, and reported once, as soon as it connects.
          void this.connection
            .endpoint()
            .then((current) => this.connection.observeVersion(current))
            .catch(() => {});
        });
      } catch (error) {
        // Upstream errors can name the service URL; only the gap crosses this boundary.
        reason = streamFailureReason(error, reason);
      }
      this.connection.forget();
      if (this.connected) {
        this.connected = false;
        this.replay.end();
        for (const subscription of this.subscriptions.values())
          this.gap(subscription, "upstream_down");
      }
      if (signal.aborted) break;
      const failures = await diagnostics.failed(reason);
      await delay(Math.min(250 * 2 ** (failures - 1), 3_000), signal);
    }
  }

  private async consume(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    onConnected: () => void,
  ) {
    const reader = body.getReader();
    // One event's data or the buffered remainder over the bound ends the stream.
    const frames = sseReader(MAX_FRAME_CHARS, () => new StreamFault("event_too_large"));
    const clock = this.options.eventIdleClock ?? eventIdleClock;
    const timeout = this.idleTimeoutMs();
    let cancelIdle: (() => void) | undefined;
    let wakeGraceUsed = false;
    let reason = "stream_closed";
    const arm = () => {
      cancelIdle?.();
      const wallAt = clock.wallNow();
      const awakeAt = clock.awakeNow();
      cancelIdle = clock.schedule(() => {
        const awakeMs = clock.awakeNow() - awakeAt;
        const sleptMs = clock.wallNow() - wallAt - awakeMs;
        // A local sleep advances only the wall clock on macOS. Let the reader see its next
        // heartbeat before invalidating every subscriber; ordinary event-loop lag advances both.
        if (!wakeGraceUsed && awakeMs < timeout && sleptMs >= SUSPEND_GAP_MS) {
          wakeGraceUsed = true;
          arm();
          return;
        }
        reason = "idle_timeout";
        // Abandoning a response body or reader whose outcome is already decided; nothing waits on the cancel.
        void reader.cancel().catch(() => {});
      }, timeout);
    };
    const abort = () => {
      // Abandoning a response body or reader whose outcome is already decided; nothing waits on the cancel.
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    arm();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || signal.aborted) return reason;
        wakeGraceUsed = false;
        arm();
        for (const data of frames.push(chunk.value)) this.frame(data, onConnected);
      }
    } finally {
      cancelIdle?.();
      signal.removeEventListener("abort", abort);
      // Abandoning a response body or reader whose outcome is already decided; nothing waits on the cancel.
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  private frame(data: string, onConnected: () => void) {
    if (!data) return; // heartbeat comment
    const event = OpenCodeNativeEventSchema(JSON.parse(data));
    if (event instanceof type.errors) throw new StreamFault("invalid_event");
    if (event.type === "server.connected") {
      // A new stream may come from a replaced or updated service.
      this.connection.forget();
      onConnected();
      this.connected = true;
      this.runningJobs.clear();
      this.jobsSeenSince = Date.now();
      this.replay.begin();
      for (const subscription of this.subscriptions.values())
        this.gap(subscription, "upstream_reconnect");
    }
    if (this.ofSideThread(event)) return;
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // One daemon consumer cannot stop delivery to the others.
      }
    }
    if (event.type === "server.connected") return;
    this.forward(event, data);
    if (
      event.type === JOB_UPDATED
        ? this.changesRunningJobs(event)
        : invalidatesBackgroundShells(event)
    ) {
      // The app's Waiting counts every job kind; the event keeps its shell name for older apps.
      const invalidation = { type: "hoorse.background-shells.changed", data: {} };
      this.forward(invalidation, JSON.stringify(invalidation));
    }
  }

  /**
   * Whether the event is of a `/btw` side thread, which OpenCode's own clients open. OpenCode leaves these out of its
   * session list, and only the fork's event says what the session is, so no app lists one and no push reports it.
   */
  private ofSideThread(event: OpenCodeNativeEvent) {
    const session = sessionOf(event);
    if (session === undefined) return false;
    if (event.type === "session.forked" && field(event.metadata, "sideThread") === true)
      this.sideThreads.add(session);
    return event.type === "session.deleted"
      ? this.sideThreads.delete(session)
      : this.sideThreads.has(session);
  }

  /**
   * Whether a native job update changes the running jobs apps list. OpenCode publishes one when a
   * background job starts or a foreground job moves to the background, and when any job ends,
   * foreground ones included: with full Code Mode, every Code Mode call and shell command. The list
   * holds background jobs only, so the end of a job this stream never saw running changes nothing,
   * unless the job started before this stream did.
   */
  private changesRunningJobs(event: OpenCodeNativeEvent) {
    const info = field(event.data, "info");
    const id = text(field(info, "id"));
    if (id === undefined) return true;
    if (field(info, "status") === "running") {
      if (this.runningJobs.has(id)) return false;
      this.runningJobs.add(id);
      return true;
    }
    if (this.runningJobs.delete(id)) return true;
    const started = field(field(info, "time"), "started");
    return (
      this.jobsSeenSince === null ||
      typeof started !== "number" ||
      started < this.jobsSeenSince + JOB_CLOCK_ALLOWANCE_MS
    );
  }

  private forward(event: OpenCodeNativeEvent, data: string) {
    // Retained and fanned out in one step, so a cursor always names a retained boundary.
    const length = data.length;
    const id = this.replay.append(event, length, Buffer.byteLength(data));
    for (const subscription of this.subscriptions.values()) {
      const delivery = delivered(subscription.demand, event);
      if (delivery) this.enqueue(subscription, delivery, length, id);
    }
  }

  private gap(subscription: Subscription, reason: OpenCodeGapReason) {
    subscription.epoch = crypto.randomUUID();
    subscription.queue = [
      { kind: "gap", epoch: subscription.epoch, reason, stream: this.replay.position() },
    ];
    subscription.queuedEvents = 0;
    subscription.queuedBytes = 0;
    this.schedule(subscription);
  }

  private enqueue(
    subscription: Subscription,
    event: OpenCodeNativeEvent,
    bytes: number,
    id: number,
  ) {
    const full =
      subscription.queuedEvents >= (this.options.maxQueuedEvents ?? 4_096) ||
      subscription.queuedBytes + bytes > (this.options.maxQueuedBytes ?? 8 * 1024 * 1024);
    if (full) {
      this.gap(subscription, "overflow");
      return;
    }
    subscription.queue.push({ kind: "event", epoch: subscription.epoch, event, bytes, id });
    subscription.queuedEvents++;
    subscription.queuedBytes += bytes;
    this.schedule(subscription);
  }

  private schedule(subscription: Subscription) {
    if (subscription.closed || subscription.held || subscription.flushing) return;
    if (subscription.timer !== undefined || subscription.queue.length === 0) return;
    const window = this.options.batchWindowMs ?? 60;
    const wait = subscription.lastFlush + window - performance.now();
    if (wait <= 0) {
      // The leading flush waits a microtask so events from one upstream chunk travel together.
      subscription.flushing = true;
      queueMicrotask(() => void this.flush(subscription));
      return;
    }
    subscription.timer = setTimeout(() => {
      subscription.timer = undefined;
      // Timers may wake early. The monotonic deadline, not the wakeup, admits a frame.
      this.schedule(subscription);
    }, Math.ceil(wait));
  }

  private async flush(subscription: Subscription) {
    subscription.flushing = true;
    const items = takeFrame(subscription);
    // With nothing left queued, every event so far that the demand selects has been taken.
    const last = items.findLast((item) => item.kind === "event");
    const cursor =
      last?.kind !== "event"
        ? undefined
        : (this.replay.cursor(subscription.queue.length === 0 ? undefined : last.id) ?? undefined);
    try {
      for (const message of messages(subscription.id, items, cursor)) {
        if (subscription.closed) return;
        // Building a frame, or awaiting its preceding gap, can consume part of the window.
        subscription.lastFlush = performance.now();
        await subscription.send(message);
      }
    } catch {
      // A socket that can't take a message is closed by its owner; stop sending to it.
      for (const [connectionID, candidate] of this.subscriptions)
        if (candidate === subscription) this.end(connectionID);
      return;
    } finally {
      subscription.flushing = false;
    }
    this.schedule(subscription);
  }
}

// At most one event frame per window: a leading gap plus up to MAX_EVENTS_PER_MESSAGE events of
// one epoch. The rest stays queued, inside the queue's bounds, for the next window.
function takeFrame(subscription: Subscription): Item[] {
  const queue = subscription.queue;
  let end = queue[0]?.kind === "gap" ? 1 : 0;
  const epoch = queue[end]?.epoch;
  let events = 0;
  while (end < queue.length && events < MAX_EVENTS_PER_MESSAGE) {
    const item = queue[end];
    if (item.kind !== "event" || item.epoch !== epoch) break;
    subscription.queuedEvents--;
    subscription.queuedBytes -= item.bytes;
    events++;
    end++;
  }
  subscription.queue = queue.slice(end);
  return queue.slice(0, end);
}

function* messages(
  subscriptionId: string,
  items: Item[],
  cursor: OpenCodeReplayCursor | undefined,
): Generator<Outbound> {
  const batch: { epoch: string; events: OpenCodeNativeEvent[] } = { epoch: "", events: [] };
  for (const item of items) {
    if (item.kind === "gap") {
      yield {
        type: "opencode.events.gap",
        payload: { subscriptionId, epoch: item.epoch, reason: item.reason, stream: item.stream },
      };
      continue;
    }
    batch.epoch = item.epoch;
    batch.events.push(item.event);
  }
  if (batch.events.length > 0) yield eventMessage(subscriptionId, batch, cursor);
}
function eventMessage(
  subscriptionId: string,
  batch: { epoch: string; events: OpenCodeNativeEvent[] },
  cursor: OpenCodeReplayCursor | undefined,
): OpenCodeEventMessage {
  return {
    type: "opencode.event",
    payload: {
      subscriptionId,
      epoch: batch.epoch,
      events: batch.events,
      ...(cursor ? { cursor } : {}),
    },
  };
}

function delay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    if (signal.aborted) finish();
    else signal.addEventListener("abort", finish, { once: true });
  });
}
