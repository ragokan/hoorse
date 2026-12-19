import { getErrorMessage } from "@hoorse/protocol/error-utils";
import type {
  OpenCodeBody,
  OpenCodeCallRequest,
  OpenCodeEventMessage,
  OpenCodeEventsGap,
  OpenCodeEventsSubscribeResponse,
  OpenCodeInbound,
  OpenCodeNativeEvent,
  OpenCodeReplayCursor,
  OpenCodeStreamPosition,
} from "@hoorse/protocol/opencode/index";
import {
  OPENCODE_DEMAND_LIMITS,
  OpenCodeSessionIdSchema,
  OpenCodeFolderSchema,
} from "@hoorse/protocol/opencode/index";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { TraversalError } from "arktype/runtime";

export { OPENCODE_DEMAND_LIMITS };
export type { OpenCodeReplayCursor, OpenCodeStreamPosition };
import type { ConnectionState } from "../daemon-client.js";
import { DaemonMessageTooLargeError } from "../daemon-client-transport-utils.js";

/** The parts of a `DaemonClient` the tunnel reads. */
export interface OpenCodeTunnelHost {
  subscribeRawMessages(handler: (message: SessionOutboundMessage) => void): () => void;
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void;
  getConnectionState(): ConnectionState;
  getLastServerInfoMessage?(): { serverId: string } | null;
}
/** Writes one message on the client's socket. Rejects when the socket is not connected. */
export type OpenCodeTunnelSend = (message: OpenCodeInbound) => Promise<void>;

/** Why a timeline read was made. Reads made for different purposes are not shared. */
export type TimelineReadKind = "initial-page" | "verification-probe" | "history-page" | "task-scan";

/** A native OpenCode HTTP call: `path` is `/api/…` without a query string. */
export type OpenCodeCall = Omit<OpenCodeCallRequest, "type" | "requestId">;
export interface OpenCodeCallResult {
  status: number;
  headers: Record<string, string>;
  body: OpenCodeBody;
}
export interface OpenCodeCallOptions {
  signal?: AbortSignal;
  /**
   * A read that may share the request an identical read already has in flight, while nothing has
   * arrived that could change its answer: no event, gap or subscription change, and no call of
   * another kind. Sharers get the same result object, so they must not change it. Never set this
   * on a mutation.
   */
  share?: boolean;
  timelineRead?: TimelineReadKind;
}

/** A read in flight that identical shared reads join. */
interface SharedCall {
  key: string;
  /** What `eventSeq` and `writeSeq` were when it was sent; a later read joins only if unchanged. */
  eventSeq: number;
  writeSeq: number;
  /** Callers still waiting for it; at zero the daemon is told to stop. */
  refs: number;
  abort: AbortController;
  promise: Promise<OpenCodeCallResult>;
}

/**
 * The daemon answered without a native response. `code` is a wire code (`not_allowed`,
 * `version_mismatch`, …) or `connection_lost`: the client's socket closed first, so a mutation
 * already sent may have run.
 */
export class OpenCodeCallError extends Error {
  readonly serverId?: string;

  constructor(
    readonly code: string,
    message: string,
    context?: { serverId?: string },
  ) {
    super(message);
    this.name = "OpenCodeCallError";
    this.serverId = context?.serverId;
  }
}

/** Event tiers (CONTRACTS §2.2). Omitted fields are empty. */
export interface OpenCodeDemand {
  discovery?: boolean;
  folders?: readonly string[];
  sessions?: readonly string[];
}

/**
 * What an event listener receives. `generation` grows for the tunnel's lifetime, across daemon
 * sockets. A `reset` starts a new epoch: drop what came before and re-read snapshots for the
 * current demand. `disconnected` means no events will arrive until the next `reset`.
 * `restart` follows an OpenCode restart or replacement, `overflow` a dropped queue, and
 * `reconnect` every new subscription (first, after a demand change, after a socket loss).
 * `stream` says where the daemon's shared stream stood, for a repair that re-reads only what
 * changed since a cache.
 */
export type OpenCodeStreamFrame =
  | { type: "event"; generation: number; event: OpenCodeNativeEvent }
  | {
      type: "reset";
      generation: number;
      reason: "reconnect" | "restart" | "overflow";
      stream?: OpenCodeStreamPosition;
    }
  | { type: "disconnected"; generation: number };

/**
 * A resumable listener also gets `resumed` after a `disconnected`: the daemon replays exactly
 * the events it missed, which follow as ordinary events. Keep the state built so far. A live
 * demand change that the daemon can replay ends in `resumed` too, with no `disconnected` before
 * it; `added` names what it added.
 */
export type OpenCodeResumableStreamFrame =
  | OpenCodeStreamFrame
  | { type: "resumed"; generation: number; added?: OpenCodeAddedDemand };

/**
 * What a live demand change added to the subscription, on the `resumed` frame it ends with: the
 * sessions and folders the replica has no state for. Everything else kept its state, and the
 * replay brought it current. A frame without `added` added nothing.
 */
export interface OpenCodeAddedDemand {
  discovery: boolean;
  folders: string[];
  sessions: string[];
}

export interface OpenCodeEventsOptions {
  /**
   * The listener keeps its state while it is disconnected or released and re-registered, so it
   * can take `resumed` instead of a `reset`. Others get a `reset` either way.
   */
  resumable?: boolean;
}

/**
 * Where to resume and the demand that earned it: a later subscription resumes only when its
 * demand is within this one. Plain JSON, for storing with a cache.
 */
export interface OpenCodeResumePoint {
  cursor: OpenCodeReplayCursor;
  demand: { discovery: boolean; folders: string[]; sessions: string[] };
}

export interface OpenCodeEventsHandle {
  /** Replaces this listener's demand. A changed union resubscribes and resets every listener. */
  update(demand: OpenCodeDemand): void;
  release(): void;
}

type OpenCodeEventsState =
  | { status: "idle" }
  | { status: "subscribing" }
  | { status: "live"; subscriptionId: string; epoch: string }
  /** OpenCode is unreachable; the daemon sends a gap when it is back. */
  | { status: "upstream_down"; subscriptionId: string; epoch: string }
  /** The daemon socket is closed; the tunnel subscribes again when it reconnects. */
  | { status: "disconnected" }
  /**
   * The demand was refused: by the daemon, or here before sending (over 8 folders or 32
   * sessions, `global`, an empty or oversized ID, a frame the socket won't take). A demand
   * change, retryEvents(), or a new socket tries again.
   */
  | { status: "failed"; error: OpenCodeCallError };

export interface OpenCodeTunnelState {
  events: OpenCodeEventsState;
  /** The last `version_mismatch` message: OpenCode is older than tested and refuses changes. */
  versionMismatch: string | null;
}

interface PendingCall {
  resolve(result: OpenCodeCallResult): void;
  reject(error: unknown): void;
}
interface Demand {
  discovery: boolean;
  folders: string[];
  sessions: string[];
}
interface Registration {
  demand: Demand;
  // Method syntax keeps the parameter bivariant: a plain listener is typed for the frames
  // without `resumed`, and broadcastResumed gives that frame to resumable listeners only.
  listener(frame: OpenCodeResumableStreamFrame): void;
  resumable: boolean;
  // Events go only to listeners that have had a reset of the current subscription.
  primed: boolean;
}

const EMPTY: Demand = { discovery: false, folders: [], sessions: [] };

function normalize(demand: OpenCodeDemand): Demand {
  return {
    discovery: demand.discovery === true,
    folders: [...new Set(demand.folders ?? [])].sort(),
    sessions: [...new Set(demand.sessions ?? [])].sort(),
  };
}
function keyOf(demand: Demand): string {
  return JSON.stringify(demand);
}
// Replay through `next` is complete only for what `earned` already selected.
function within(next: Demand, earned: Demand): boolean {
  return (
    (!next.discovery || earned.discovery) &&
    next.folders.every((folder) => earned.folders.includes(folder)) &&
    next.sessions.every((session) => earned.sessions.includes(session))
  );
}
const EMPTY_KEY = keyOf(EMPTY);
function intersect(a: Demand, b: Demand): Demand {
  return {
    discovery: a.discovery && b.discovery,
    folders: a.folders.filter((folder) => b.folders.includes(folder)),
    sessions: a.sessions.filter((session) => b.sessions.includes(session)),
  };
}
// What `next` selects that `earned` does not, or null when `next` is within it.
function grownBy(next: Demand, earned: Demand): Demand | null {
  const grown: Demand = {
    discovery: next.discovery && !earned.discovery,
    folders: next.folders.filter((folder) => !earned.folders.includes(folder)),
    sessions: next.sessions.filter((session) => !earned.sessions.includes(session)),
  };
  return grown.discovery || grown.folders.length > 0 || grown.sessions.length > 0 ? grown : null;
}

// The daemon's own checks (CONTRACTS §2.2), so a demand it would refuse fails here with the reason.
function demandProblem(demand: Demand): string | undefined {
  const { folders, sessions } = OPENCODE_DEMAND_LIMITS;
  const over = [
    demand.folders.length > folders ? `${demand.folders.length} folders` : undefined,
    demand.sessions.length > sessions ? `${demand.sessions.length} sessions` : undefined,
  ].filter(Boolean);
  if (over.length > 0)
    return `A subscription selects at most ${folders} folders and ${sessions} sessions; this one has ${over.join(" and ")}`;
  if (demand.sessions.includes("global")) return "Select a folder to follow its global forms";
  if (demand.sessions.some((id) => !OpenCodeSessionIdSchema.allows(id)))
    return "Session IDs are 1 to 256 characters";
  if (demand.folders.some((folder) => !OpenCodeFolderSchema.allows(folder)))
    return "Folders are 1 to 8192 characters";
  return undefined;
}

// Why the client's own socket did not take a message: its schema or frame size refused it,
// or it was not connected.
function sendFailure(error: unknown, serverId: string | undefined): OpenCodeCallError {
  const context = { serverId };
  if (error instanceof DaemonMessageTooLargeError)
    return new OpenCodeCallError("too_large", error.message, context);
  if (error instanceof TraversalError)
    return new OpenCodeCallError("bad_request", error.message, context);
  return new OpenCodeCallError("connection_lost", getErrorMessage(error), context);
}
function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("The call was aborted");
  error.name = "AbortError";
  return error;
}
function requestId(): string {
  return crypto.randomUUID();
}

/**
 * Native OpenCode over one daemon connection: allowlisted HTTP calls (`call`), one
 * demand-filtered event subscription shared by every listener, and the connection's OpenCode state.
 */
export class OpenCodeTunnel {
  private readonly calls = new Map<string, PendingCall>();
  private readonly shared = new Map<string, SharedCall>();
  // Counts of what could make an answer in flight stale: an event, gap or subscription change
  // arriving, and a call that is not itself a shared read going out.
  private eventSeq = 0;
  private writeSeq = 0;
  private readonly registrations = new Set<Registration>();
  private readonly stateListeners = new Set<(state: OpenCodeTunnelState) => void>();
  private state: OpenCodeTunnelState = { events: { status: "idle" }, versionMismatch: null };
  private detach: (() => void) | null = null;
  private connected = false;
  // Keep request ownership after the host clears its last hello during teardown.
  private serverId: string | undefined;
  private disposed = false;
  private generation = 0;
  private lastFrame: "reset" | "resumed" | "disconnected" | null = null;
  // The demand the daemon has or is being sent, and the request that carries it.
  private sentKey = EMPTY_KEY;
  private sentDemand: Demand = EMPTY;
  private pendingRequest: string | null = null;
  // The cursor the pending request resumes from, and the demand of the live subscription.
  private sentResume: OpenCodeReplayCursor | null = null;
  private liveDemand: Demand = EMPTY;
  // The last position every listener has caught up to, kept across sockets and empty demand.
  private point: OpenCodeResumePoint | null = null;
  // For the pending live resume: what it adds, and the demand the point holds once it answers.
  private sentAdded: Demand | null = null;
  private sentKept: Demand | null = null;
  // After a widening that resumed, the point holds only the demand its cursor was earned under
  // until a cursor reaches `at`, the stream position where the added sessions' reads began.
  private uncovered: { at: OpenCodeReplayCursor | null } | null = null;
  // The union last refused before it reached the daemon; reported once.
  private refusedKey: string | null = null;
  private live: { subscriptionId: string; epoch: string } | null = null;
  private syncQueued = false;

  constructor(
    private readonly host: OpenCodeTunnelHost,
    private readonly send: OpenCodeTunnelSend,
  ) {}

  /** A call or the events subscription request is waiting for the daemon's reply. */
  get busy(): boolean {
    return this.calls.size > 0 || this.pendingRequest !== null;
  }

  getState(): OpenCodeTunnelState {
    this.attach();
    return this.state;
  }

  subscribeState(listener: (state: OpenCodeTunnelState) => void): () => void {
    this.attach();
    this.stateListeners.add(listener);
    listener(this.state);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  call(input: OpenCodeCall, options: OpenCodeCallOptions = {}): Promise<OpenCodeCallResult> {
    this.attach();
    if (options.share) return this.sharedCall(input, options.signal, options.timelineRead);
    this.writeSeq++;
    return this.dispatch(input, options.signal);
  }

  private sharedCall(
    input: OpenCodeCall,
    signal?: AbortSignal,
    timelineRead?: TimelineReadKind,
  ): Promise<OpenCodeCallResult> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const key = JSON.stringify([
      input.method,
      input.path,
      input.query ?? null,
      input.body ?? null,
      input.headers ?? null,
      input.refresh ?? null,
      timelineRead ?? null,
    ]);
    let entry = this.shared.get(key);
    // A read made after an event or a write needs an answer that follows it.
    if (entry && (entry.eventSeq !== this.eventSeq || entry.writeSeq !== this.writeSeq))
      entry = undefined;
    if (!entry) {
      const abort = new AbortController();
      const created: SharedCall = {
        key,
        eventSeq: this.eventSeq,
        writeSeq: this.writeSeq,
        refs: 0,
        abort,
        promise: this.dispatch(input, abort.signal).finally(() => {
          if (this.shared.get(key) === created) this.shared.delete(key);
        }),
      };
      // Every sharer reads the outcome itself; this keeps a read nobody waits for from being unhandled.
      created.promise.catch(() => {});
      this.shared.set(key, created);
      entry = created;
    }
    return this.follow(entry, signal);
  }

  private follow(entry: SharedCall, signal?: AbortSignal): Promise<OpenCodeCallResult> {
    entry.refs++;
    if (!signal) return entry.promise;
    return new Promise<OpenCodeCallResult>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(abortError(signal));
        if (--entry.refs > 0) return;
        // Nobody is waiting: stop the daemon's work and keep newcomers off the dying read.
        if (this.shared.get(entry.key) === entry) this.shared.delete(entry.key);
        entry.abort.abort();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (result) => {
          if (settled) return result;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve(result);
          return result;
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  private dispatch(input: OpenCodeCall, signal?: AbortSignal): Promise<OpenCodeCallResult> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const status = this.host.getConnectionState().status;
    if (this.disposed || (status !== "connected" && status !== "connecting"))
      return Promise.reject(
        new OpenCodeCallError("connection_lost", "The daemon is not connected", {
          serverId: this.serverId,
        }),
      );
    const id = requestId();
    return new Promise<OpenCodeCallResult>((resolve, reject) => {
      const abort = () => {
        if (!this.calls.delete(id)) return;
        reject(abortError(signal!));
        void this.post({
          type: "opencode.call.cancel.request",
          requestId: requestId(),
          target: id,
          // Best-effort cancel of a call the caller already abandoned.
        }).catch(() => {});
      };
      this.calls.set(id, {
        resolve: (result) => {
          signal?.removeEventListener("abort", abort);
          resolve(result);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      this.post({ type: "opencode.call.request", requestId: id, ...input }).catch(
        (error: unknown) => {
          const pending = this.calls.get(id);
          if (!pending) return;
          this.calls.delete(id);
          pending.reject(sendFailure(error, this.serverId));
        },
      );
    });
  }

  /**
   * Where the stream would resume: store it with a cache built from these events, and give it
   * back with `setResumePoint` on a cold start. Null when the next subscription must reset.
   */
  resumePoint(): OpenCodeResumePoint | null {
    if (!this.point) return null;
    const { cursor, demand } = this.point;
    return {
      cursor: { ...cursor },
      demand: { ...demand, folders: [...demand.folders], sessions: [...demand.sessions] },
    };
  }

  /** Seeds the point to resume from, before the first subscription. Ignored while live. */
  setResumePoint(point: OpenCodeResumePoint | null): void {
    if (this.live) return;
    this.point = point && { cursor: { ...point.cursor }, demand: normalize(point.demand) };
  }

  /** Adds a listener with its demand. The daemon gets the union of every listener's demand. */
  events(
    demand: OpenCodeDemand,
    listener: (frame: OpenCodeStreamFrame) => void,
  ): OpenCodeEventsHandle;
  events(
    demand: OpenCodeDemand,
    listener: (frame: OpenCodeResumableStreamFrame) => void,
    options: OpenCodeEventsOptions,
  ): OpenCodeEventsHandle;
  events(
    demand: OpenCodeDemand,
    listener:
      | ((frame: OpenCodeStreamFrame) => void)
      | ((frame: OpenCodeResumableStreamFrame) => void),
    options: OpenCodeEventsOptions = {},
  ): OpenCodeEventsHandle {
    this.attach();
    const registration: Registration = {
      demand: normalize(demand),
      // Only a resumable listener is ever given `resumed` (see broadcastResumed).
      listener,
      resumable: options.resumable === true,
      primed: false,
    };
    if (this.disposed) return { update() {}, release() {} };
    this.registrations.add(registration);
    const unchanged = keyOf(this.union()) === this.sentKey && this.pendingRequest === null;
    const events = this.state.events;
    if (unchanged && events.status === "live") {
      registration.primed = true;
      this.deliver(registration, {
        type: "reset",
        generation: this.generation,
        reason: "reconnect",
      });
    } else if (
      events.status === "disconnected" ||
      events.status === "failed" ||
      events.status === "upstream_down"
    )
      this.deliver(registration, { type: "disconnected", generation: this.generation });
    this.queueSync();
    return {
      update: (next) => {
        if (!this.registrations.has(registration)) return;
        registration.demand = normalize(next);
        this.queueSync();
      },
      release: () => {
        if (this.registrations.delete(registration)) this.queueSync();
      },
    };
  }

  /** Retries refused demand, or joins its pending retry, without replacing other listeners. */
  retryEvents(): boolean {
    if (this.disposed || !this.connected || this.registrations.size === 0) return false;
    if (this.state.events.status === "subscribing") return true;
    if (this.state.events.status !== "failed") return false;
    this.sentKey = EMPTY_KEY;
    this.refusedKey = null;
    this.queueSync();
    return true;
  }

  /** Ends the subscription, rejects calls in flight and detaches from the client. */
  dispose(): void {
    if (this.disposed) return;
    this.registrations.clear();
    this.sync();
    this.disposed = true;
    this.rejectCalls("The OpenCode tunnel was disposed");
    this.detach?.();
    this.detach = null;
    this.stateListeners.clear();
  }

  private attach() {
    if (this.detach || this.disposed) return;
    const messages = this.host.subscribeRawMessages((message) => this.receive(message));
    const statuses = this.host.subscribeConnectionStatus((state) => this.connection(state));
    this.detach = () => {
      messages();
      statuses();
    };
  }

  private connection(state: ConnectionState) {
    const connected = state.status === "connected";
    if (connected) this.serverId = this.host.getLastServerInfoMessage?.()?.serverId;
    if (connected === this.connected) return;
    this.connected = connected;
    this.sentKey = EMPTY_KEY;
    this.pendingRequest = null;
    this.refusedKey = null;
    this.live = null;
    this.forgetLiveResume();
    if (connected) {
      this.setState({ versionMismatch: null });
      this.queueSync();
      return;
    }
    this.rejectCalls("The daemon connection closed");
    if (this.registrations.size === 0) {
      this.setState({ events: { status: "idle" } });
      return;
    }
    this.setState({ events: { status: "disconnected" } });
    this.broadcastDown();
  }

  private receive(message: SessionOutboundMessage) {
    switch (message.type) {
      case "opencode.call.response": {
        const payload = message.payload;
        const pending = this.calls.get(payload.requestId);
        if (!pending) return;
        this.calls.delete(payload.requestId);
        if (payload.error) {
          if (payload.error.code === "version_mismatch")
            this.setState({ versionMismatch: payload.error.message });
          pending.reject(
            new OpenCodeCallError(payload.error.code, payload.error.message, {
              serverId: this.serverId,
            }),
          );
        } else
          pending.resolve({ status: payload.status, headers: payload.headers, body: payload.body });
        return;
      }
      case "opencode.events.subscribe.response":
        this.eventSeq++;
        this.subscribed(message.payload);
        return;
      case "opencode.events.gap":
        this.eventSeq++;
        this.gap(message.payload);
        return;
      case "opencode.event":
        this.eventSeq++;
        this.event(message.payload);
        return;
      default:
        return;
    }
  }

  private subscribed(payload: OpenCodeEventsSubscribeResponse["payload"]) {
    if (payload.requestId !== this.pendingRequest) return;
    this.pendingRequest = null;
    if (payload.error) {
      this.live = null;
      this.setState({
        events: {
          status: "failed",
          error: new OpenCodeCallError(payload.error.code, payload.error.message, {
            serverId: this.serverId,
          }),
        },
      });
      this.broadcastDown();
      return;
    }
    if (!payload.subscriptionId || !payload.epoch) {
      this.live = null;
      // Ending the daemon's subscription after a local refusal keeps the refusal visible.
      if (this.refusedKey === null) this.setState({ events: { status: "idle" } });
      return;
    }
    this.live = { subscriptionId: payload.subscriptionId, epoch: payload.epoch };
    this.liveDemand = this.sentDemand;
    this.setState({ events: { status: "live", ...this.live } });
    // A replay starts at the sent cursor, behind the response's position.
    if (this.sentResume && payload.replayed === true) {
      const grown = this.sentAdded;
      const kept = this.sentKept;
      this.forgetLiveResume();
      if (kept && this.point) this.holdAfterLiveResume(kept, grown, payload);
      this.broadcastResumed(grown ?? undefined);
      return;
    }
    this.forgetLiveResume();
    this.moveTo(payload.stream);
    this.broadcastReset("reconnect", payload.stream);
  }

  private forgetLiveResume() {
    this.sentAdded = null;
    this.sentKept = null;
    this.uncovered = null;
  }

  // What the point holds once a live change has resumed. The sessions it added are read after the
  // response, so the old cursor covers them only once the stream has passed the response's
  // position, which is when delivery reaches it, or at once when no event is left to replay.
  private holdAfterLiveResume(
    kept: Demand,
    grown: Demand | null,
    payload: OpenCodeEventsSubscribeResponse["payload"],
  ) {
    const position = payload.stream?.cursor ?? null;
    if (payload.replayedEvents === 0 && position) {
      this.point = { cursor: position, demand: this.liveDemand };
      return;
    }
    this.point = { cursor: this.point!.cursor, demand: kept };
    this.uncovered = grown ? { at: position } : null;
  }

  private gap(payload: OpenCodeEventsGap["payload"]) {
    if (payload.subscriptionId !== this.live?.subscriptionId) return;
    this.live = { subscriptionId: payload.subscriptionId, epoch: payload.epoch };
    this.moveTo(payload.stream);
    switch (payload.reason) {
      case "upstream_down":
        this.setState({ events: { status: "upstream_down", ...this.live } });
        this.broadcastDown();
        return;
      case "permissions_changed":
        // The old demand was revoked; ask again under the current permissions.
        this.point = null;
        this.live = null;
        this.forgetLiveResume();
        this.sentKey = EMPTY_KEY;
        this.setState({ events: { status: "subscribing" } });
        this.broadcastDown();
        this.queueSync();
        return;
      case "upstream_reconnect":
        // Possibly a replaced or updated OpenCode: its version is unknown again.
        this.setState({ events: { status: "live", ...this.live }, versionMismatch: null });
        this.broadcastReset("restart", payload.stream);
        return;
      case "overflow":
        this.setState({ events: { status: "live", ...this.live } });
        this.broadcastReset("overflow", payload.stream);
        return;
      default:
        this.setState({ events: { status: "live", ...this.live } });
        this.broadcastReset("reconnect", payload.stream);
    }
  }

  // A reset's position is where its events start; a stream that is gone has none.
  private moveTo(stream: OpenCodeStreamPosition | undefined) {
    this.forgetLiveResume();
    this.point = stream?.cursor ? { cursor: stream.cursor, demand: this.liveDemand } : null;
  }

  private event(payload: OpenCodeEventMessage["payload"]) {
    if (
      payload.subscriptionId !== this.live?.subscriptionId ||
      payload.epoch !== this.live.epoch ||
      this.state.events.status !== "live"
    )
      return;
    for (const event of payload.events)
      for (const registration of this.registrations)
        if (registration.primed)
          this.deliver(registration, { type: "event", generation: this.generation, event });
    if (payload.cursor) this.advance(payload.cursor);
  }

  // Delivery is confirmed up to `cursor`. After a widening that resumed, that covers the added
  // sessions only from the position their reads began at; before it, only the demand that had it.
  private advance(cursor: OpenCodeReplayCursor) {
    const waiting = this.uncovered;
    const covered =
      !waiting ||
      !waiting.at ||
      (cursor.epoch === waiting.at.epoch && cursor.lastEventId >= waiting.at.lastEventId);
    this.point = { cursor, demand: covered || !this.point ? this.liveDemand : this.point.demand };
    if (covered) this.uncovered = null;
  }

  private union(): Demand {
    const folders = new Set<string>();
    const sessions = new Set<string>();
    let discovery = false;
    for (const { demand } of this.registrations) {
      discovery ||= demand.discovery;
      demand.folders.forEach((folder) => folders.add(folder));
      demand.sessions.forEach((session) => sessions.add(session));
    }
    return { discovery, folders: [...folders].sort(), sessions: [...sessions].sort() };
  }

  private queueSync() {
    if (this.syncQueued) return;
    this.syncQueued = true;
    queueMicrotask(() => {
      this.syncQueued = false;
      this.sync();
    });
  }

  // Sends the union when it differs from what the daemon has. An empty demand ends the
  // subscription; a newer request supersedes one still in flight. A union the daemon would
  // refuse fails here and ends whatever older demand the daemon still streams.
  private sync() {
    if (this.disposed || !this.connected) return;
    const demand = this.union();
    const key = keyOf(demand);
    const problem = demandProblem(demand);
    if (problem) {
      this.refuse(key, new OpenCodeCallError("bad_request", problem));
      if (this.sentKey !== EMPTY_KEY) this.sendDemand(EMPTY, EMPTY_KEY);
      return;
    }
    this.refusedKey = null;
    if (key !== this.sentKey) this.sendDemand(demand, key);
  }

  // DaemonClient validates and frames a message synchronously while connected, so a bad one
  // throws before any Promise exists; only a closed socket rejects. Both become a rejection.
  private post(message: OpenCodeInbound): Promise<void> {
    try {
      return this.send(message);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private sendDemand(demand: Demand, key: string) {
    this.sentKey = key;
    this.sentDemand = demand;
    const id = requestId();
    this.pendingRequest = id;
    let resume: OpenCodeReplayCursor | null = null;
    let replayDemand: Demand | null = null;
    this.sentAdded = null;
    this.sentKept = null;
    if (key !== EMPTY_KEY) {
      if (!this.live) {
        // A subscription that starts over resumes within the demand its cursor was earned under.
        if (this.point && within(demand, this.point.demand)) resume = this.point.cursor;
      } else if (this.point) {
        // Replay a live change against the retained scope so the replica keeps what it already held.
        // Events of the old subscription are dropped until the answer, so none repeats. What the
        // cursor covers is its own demand within the live one: a session added by an earlier change
        // that no cursor has reached yet is added again, and read again.
        resume = this.point.cursor;
        const earned = intersect(this.point.demand, this.liveDemand);
        const grown = grownBy(demand, earned);
        this.sentKept = intersect(earned, demand);
        if (grown) {
          replayDemand = this.sentKept;
          this.sentAdded = grown;
        }
      }
    }
    this.sentResume = resume;
    if (key !== EMPTY_KEY) this.setState({ events: { status: "subscribing" } });
    this.post({
      type: "opencode.events.subscribe.request",
      requestId: id,
      ...demand,
      ...(resume ? { resume } : {}),
      ...(replayDemand ? { replayDemand } : {}),
    }).catch((error: unknown) => {
      // A failed write that closes the socket is followed by its status change, which
      // subscribes again. Anything else would leave the demand subscribing forever.
      if (this.pendingRequest !== id || !this.connected) return;
      this.pendingRequest = null;
      if (key !== EMPTY_KEY) this.refuse(key, sendFailure(error, this.serverId));
    });
  }

  private refuse(key: string, error: OpenCodeCallError) {
    if (this.refusedKey === key) return;
    this.refusedKey = key;
    this.live = null;
    this.setState({ events: { status: "failed", error } });
    this.broadcastDown();
  }

  private broadcastReset(
    reason: "reconnect" | "restart" | "overflow",
    stream?: OpenCodeStreamPosition,
  ) {
    this.generation++;
    this.lastFrame = "reset";
    for (const registration of this.registrations) {
      registration.primed = true;
      this.deliver(registration, {
        type: "reset",
        generation: this.generation,
        reason,
        ...(stream ? { stream } : {}),
      });
    }
  }

  // The replay follows; a listener that can't keep its state starts over instead.
  private broadcastResumed(added?: Demand) {
    this.generation++;
    this.lastFrame = "resumed";
    for (const registration of this.registrations) {
      registration.primed = true;
      this.deliver(
        registration,
        registration.resumable
          ? {
              type: "resumed",
              generation: this.generation,
              ...(added ? { added: { ...added } } : {}),
            }
          : { type: "reset", generation: this.generation, reason: "reconnect" },
      );
    }
  }

  private broadcastDown() {
    if (this.lastFrame === "disconnected") return;
    this.generation++;
    this.lastFrame = "disconnected";
    for (const registration of this.registrations)
      this.deliver(registration, { type: "disconnected", generation: this.generation });
  }

  private deliver(registration: Registration, frame: OpenCodeResumableStreamFrame) {
    try {
      registration.listener(frame);
    } catch (error) {
      // One failing listener never starves the others.
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  private rejectCalls(message: string) {
    const pending = [...this.calls.values()];
    this.calls.clear();
    this.shared.clear();
    for (const call of pending)
      call.reject(new OpenCodeCallError("connection_lost", message, { serverId: this.serverId }));
  }

  private setState(patch: Partial<OpenCodeTunnelState>) {
    const next = { ...this.state, ...patch };
    if (
      next.versionMismatch === this.state.versionMismatch &&
      JSON.stringify(next.events) === JSON.stringify(this.state.events)
    )
      return;
    this.state = next;
    for (const listener of this.stateListeners) listener(next);
  }
}
