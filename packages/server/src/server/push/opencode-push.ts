import {
  ClientError,
  isInvalidRequestError,
  isSessionNotFoundError,
  isUnauthorizedError,
  type OpenCodeClient,
  type SessionInfo,
} from "@opencode/client";
import { setTimeout as delay } from "node:timers/promises";
import { createLimit } from "../../utils/limit.js";
import { PendingCompletions } from "./pending-completions.js";
import {
  MAX_OBSERVED_REQUESTS,
  MAX_OBSERVED_TURNS,
  ObservedCompletions,
} from "./observed-completions.js";
import { endedTurn, pendingRequests, requestIdentity, sessionInventory } from "./catch-up.js";
import { isParentQuestion } from "@hoorse/protocol/question-audience";
import type { CompletionNotificationMessage } from "@hoorse/protocol/messages";
import type { OpenCodeNativeEvent } from "@hoorse/protocol/opencode";
import { activePoolResumeRows } from "@hoorse/protocol/pool-resume";
import type { Logger } from "../logger.js";
import { type } from "arktype";
import type { ClientHeartbeatMessageSchema } from "@hoorse/protocol/messages";
import {
  buildSessionPushNotification,
  buildSessionNotification,
  sessionAssistantPreview,
  readSessionAttention,
  SessionSettlement,
  type SessionAttention,
} from "@hoorse/protocol/session-notification";
import type { OpenCodeBridge } from "../../opencode/index.js";
import { bridgeClient } from "../../opencode/sdk-fetch.js";
import type { PushPayload } from "./push-service.js";
import { CompletionDelivery, completionEvent } from "@hoorse/protocol/completion-delivery";
import {
  buildNeedsPush,
  workMetadataEvent,
  workNeedIds,
  workSessionEvent,
  WorkNeeds,
} from "./work-needs.js";

const PRESENCE_MS = 3 * 60 * 1000;
const RECENT_EVENTS_KEPT = 2_048;
const NOTIFIED_FINISHES_KEPT = 2_048;
// One send may be in flight; only the latest state of these sessions waits behind it.
const MAX_PENDING_PUSHES = 128;
// A new event stream catches up from a little before the last observed event: a turn's idle time
// is committed before OpenCode publishes it, so one can still be in flight when a stream drops.
// Turns observed in that margin are kept by identity, so the catch-up never repeats them.
const CATCH_UP_MARGIN_MS = 10_000;
// Only a turn that ended this long before the reconnect notifies; an older one is passed over.
const CATCH_UP_WINDOW_MS = 15 * 60 * 1_000;
const CATCH_UP_READ_CONCURRENCY = 4;
const SETTLED_REQUESTS_KEPT = 2_048;
// A child's ancestry is walked this far at most; a deeper tree stops at the last session read.
const MAX_ANCESTRY = 16;

export type PushHeartbeat = Pick<
  typeof ClientHeartbeatMessageSchema.infer,
  "deviceType" | "lastActivityAt" | "appVisible" | "focusedSessionID" | "completionNotifications"
>;

interface Presence {
  heartbeat: PushHeartbeat;
  receivedAt: number;
  lastActivityAt: number;
  send?: (message: CompletionNotificationMessage) => Promise<boolean>;
  /** The connection's person, when the daemon serves several (push/index.ts audience). */
  principal?: string;
}

/** Who may hear about a session: principals a multi-person daemon allows. */
export type PushAudience = (sessionID: string) => Promise<(principal: string) => boolean>;
type Allowed = (principal: string | undefined) => boolean;

function needsReply(push: SessionAttention): boolean {
  return push.type === "permission.asked" || push.type === "form.created";
}

export interface OpenCodePushOptions {
  bridge: Pick<OpenCodeBridge, "observeEvents" | "call">;
  serverId: string;
  logger: Logger;
  send: (payload: PushPayload, signal?: AbortSignal, allowed?: Allowed) => Promise<boolean>;
  now: () => number;
  hasTokens: (allowed?: Allowed) => boolean;
  /** Absent: one owner hears about everything, as in Hoorse. */
  audience?: PushAudience;
  pendingFile: string;
  observedFile: string;
}

type PushSession = SessionInfo;
interface ReadyCompletion {
  signal: AbortSignal;
  finish(result: "done" | "retry"): void;
}
interface QueuedPush {
  attention: SessionAttention;
  ready?: ReadyCompletion;
}

export class OpenCodePush {
  private readonly unsubscribe: () => void;
  private pending = Promise.resolve();
  private draining = false;
  private closed = false;
  private readonly queued = new Map<string, QueuedPush>();
  private readonly controller = new AbortController();
  private readonly clients = new Map<object, Presence>();
  // The latest audience read for each session, when the daemon has an audience.
  private readonly audiences = new Map<string, (principal: string) => boolean>();
  private readonly now: () => number;
  private readonly seen = new Set<string>();
  private readonly notifiedIdle = new Map<string, number>();
  private readonly completions: CompletionDelivery;
  private readonly turns = new WeakMap<SessionAttention, string>();
  private readonly created = new WeakMap<SessionAttention, number>();
  private readonly questions = new WeakSet<SessionAttention>();
  private readonly proofs = new WeakMap<SessionAttention, boolean>();
  private readonly saved: PendingCompletions;
  /** New needs_user items of each session, by need id; existing items at first sight never notify. */
  private readonly workNeeds = new WorkNeeds();
  private workNeedsWork: Promise<void> = Promise.resolve();
  private readonly initialized: Promise<void>;
  /** The saved state is loaded, so live events can be observed synchronously. */
  private restored = false;
  private readonly opencode: OpenCodeClient;
  private readonly observedFile: ObservedCompletions;
  /** Every completion idle before this time reached this daemon home, live or by catch-up. */
  private horizon: number;
  /** No catch-up reaches before this: a new home's start, or where the previous process stopped. */
  private floor: number;
  /** The current event stream has caught up, so its events move the horizon. */
  private live = false;
  /** No saved state: the first catch-up records pending requests instead of notifying them. */
  private fresh = true;
  /** Ended-turn identities observed near the horizon, with the time each arrived. */
  private readonly observed = new Map<string, number>();
  /**
   * Permission and form requests observed while pending, by native request and session identity,
   * least recently seen pending first. None notifies twice.
   */
  private readonly requests = new Map<string, { sessionID: string; at: number }>();
  /** Requests answered or cancelled while this process ran. */
  private readonly settledRequests = new Set<string>();
  private observedDirty = false;
  /** Live execution events in arrival order, and the last one that named each session. */
  private executions = 0;
  private readonly lastExecution = new Map<string, number>();
  private catchUpController: AbortController | undefined;
  private catchUpWork: Promise<void> = Promise.resolve();

  constructor(private readonly options: OpenCodePushOptions) {
    this.now = options.now;
    this.horizon = this.floor = this.now();
    this.opencode = bridgeClient(options.bridge, ["daemon.read", "session.read"]);
    this.saved = new PendingCompletions(options.pendingFile, options.logger);
    this.observedFile = new ObservedCompletions(options.observedFile, options.logger);
    this.completions = new CompletionDelivery({
      now: this.now,
      admit: () => this.reserve(false),
      added: (attention, createdAt) => {
        const turn = this.turns.get(attention) ?? attention.eventID;
        if (!turn) throw new Error("Completion has no native identity");
        this.saved.set({ sessionID: attention.sessionID, turn, createdAt });
        this.turns.set(attention, turn);
        this.created.set(attention, createdAt);
      },
      attempt: (attention, signal) => this.complete(attention, signal),
      log: (reason, sessionID) =>
        options.logger.info({ reason, sessionID }, "Pending completion notification"),
      removed: (sessionID) => {
        try {
          this.saved.remove(sessionID);
        } catch (err) {
          options.logger.warn({ err }, "Could not remove pending completion");
        }
      },
    });
    this.initialized = this.restore();
    // Subscribed before the bridge's stream connects, so its first server.connected arrives here.
    this.unsubscribe = options.bridge.observeEvents((event) => {
      const receivedAt = this.now();
      this.noteExecution(event);
      if (this.restored) {
        try {
          this.observe(event, receivedAt);
        } catch (err) {
          options.logger.error({ err }, "Failed to observe notification activity");
        }
        return;
      }
      void this.initialized
        .then(() => this.observe(event, receivedAt))
        .catch((err) => options.logger.error({ err }, "Failed to observe notification activity"));
    });
  }

  /** One path for live events and for the ones a new stream catches up on. */
  private observe(event: OpenCodeNativeEvent, receivedAt: number): void {
    if (this.closed) return;
    if (event.type === "server.connected") {
      this.catchUp(receivedAt);
      return;
    }
    this.observeWorkNeeds(event);
    if (this.live) this.horizon = Math.max(this.horizon, receivedAt);
    if (!completionEvent(event.type)) return;
    if (typeof event.id === "string") {
      if (this.seen.has(event.id)) return;
      this.remember(event.id);
    }
    if (!this.trackRequest(event, receivedAt)) return;
    this.completions.observe(event);
    const attention = readSessionAttention(event);
    if (!attention) return;
    if (
      attention.type === "form.created" &&
      isParentQuestion((event.data as { form?: unknown } | null)?.form)
    )
      this.questions.add(attention);
    try {
      if (attention.eventID && attention.type.startsWith("session.execution."))
        this.markObserved(attention.eventID, receivedAt);
      if (attention.type === "session.execution.succeeded") {
        this.queued.get(attention.sessionID)?.ready?.finish("retry");
        this.queued.delete(attention.sessionID);
        this.completions.add(attention);
      } else this.enqueue(attention);
    } catch (err) {
      this.options.logger.error({ err }, "Failed to send OpenCode session push");
    }
  }

  /** Tracks a session introduction or a metadata update; each newly appearing need pushes once. */
  private observeWorkNeeds(event: OpenCodeNativeEvent): void {
    const intro = workSessionEvent(event);
    if (intro) {
      this.workNeeds.noteSession(intro.sessionID, intro.ids);
      return;
    }
    const update = workMetadataEvent(event);
    if (!update) return;
    for (const _id of this.workNeeds.arrived(update.sessionID, update.ids))
      this.scheduleNeedPush(update.sessionID);
  }

  private scheduleNeedPush(sessionID: string): void {
    this.workNeedsWork = this.workNeedsWork
      .then(() => this.pushNeed(sessionID))
      .catch((err) => this.options.logger.error({ err, sessionID }, "Failed to send needs push"));
  }

  /** "Needs You" and the session's title only: nothing from the item's text leaves the host. */
  private async pushNeed(sessionID: string): Promise<void> {
    // The audience names whose phones hear about this session, as for completions.
    await this.readAudience(sessionID);
    // A session whose chat is focused on a visible client already shows its need: no push.
    if (this.closed || this.focused(sessionID) || !this.hasTokens(sessionID)) return;
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(5_000)]);
    signal.throwIfAborted();
    const session = await this.readSession(sessionID, signal);
    signal.throwIfAborted();
    if (!session || session.time?.archived || this.focused(sessionID)) return;
    // A subagent has no Work card (it cannot file an item any more): one it filed before stays in its
    // record, unpaged. Only the root's own items page the user. A child whose parent is gone has no
    // root to wait for.
    const quiet = await this.hasLiveParent(session, signal);
    signal.throwIfAborted();
    if (quiet) return;
    const payload = buildNeedsPush({
      serverId: this.options.serverId,
      sessionID,
      session,
    });
    if (payload) await this.options.send(payload, signal, this.allowed(sessionID));
  }

  /** Counted on arrival, before the event waits for restore, so a catch-up sees it at once. */
  private noteExecution(event: OpenCodeNativeEvent): void {
    if (!event.type.startsWith("session.execution.")) return;
    const sessionID = (event.data as { sessionID?: unknown } | null)?.sessionID;
    if (typeof sessionID !== "string") return;
    this.lastExecution.delete(sessionID);
    this.lastExecution.set(sessionID, ++this.executions);
    if (this.lastExecution.size > RECENT_EVENTS_KEPT)
      this.lastExecution.delete(this.lastExecution.keys().next().value!);
  }

  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > RECENT_EVENTS_KEPT) {
      const oldest = this.seen.values().next();
      if (!oldest.done) this.seen.delete(oldest.value);
    }
  }

  /**
   * False for a permission or form request this home already observed, live or by catch-up, or
   * saw settled. A request is notified once, ever.
   */
  private trackRequest(event: OpenCodeNativeEvent, at: number): boolean {
    const request = requestIdentity(event);
    if (!request) return true;
    if (request.settled) {
      this.settledRequests.add(request.id);
      if (this.settledRequests.size > SETTLED_REQUESTS_KEPT)
        this.settledRequests.delete(this.settledRequests.values().next().value!);
      if (this.requests.delete(request.id)) this.scheduleSave();
      return true;
    }
    if (this.requests.has(request.id) || this.settledRequests.has(request.id)) return false;
    this.requests.set(request.id, { sessionID: request.sessionID!, at });
    this.scheduleSave();
    return true;
  }

  /**
   * OpenCode's event stream has no resume cursor, so what happened while this daemon was stopped
   * or its stream was down never arrives. Each new stream reads it back and passes it through the
   * live path: the turns that ended within the window, and the requests still pending.
   */
  private catchUp(connectedAt: number): void {
    this.live = false;
    this.catchUpController?.abort();
    const controller = new AbortController();
    this.catchUpController = controller;
    this.catchUpWork = this.catchUpWork
      .then(() => this.runCatchUp(connectedAt, controller.signal))
      .catch((err) => this.options.logger.error({ err }, "Notification catch-up stopped"));
  }

  private async runCatchUp(connectedAt: number, signal: AbortSignal): Promise<void> {
    const from = this.catchUpFrom();
    for (let failures = 0; !signal.aborted && !this.closed; failures++) {
      const startedAt = this.now();
      // A retry measures the window from its own read, so a slow recovery sends nothing older.
      const since = Math.max(from, (failures ? startedAt : connectedAt) - CATCH_UP_WINDOW_MS);
      const executions = this.executions;
      try {
        // Every unarchived session: a request on an idle session changes nothing on it.
        const sessions = await sessionInventory(this.opencode, signal);
        if (signal.aborted || this.closed) return;
        // First sight of each session: its open needs are the baseline, never notified. A known
        // session's needs that appeared while the stream was down notify once here.
        for (const session of sessions)
          for (const _id of this.workNeeds.arrived(session.id, workNeedIds(session)))
            this.scheduleNeedPush(session.id);
        const turns = await this.endedTurns(sessions, since, signal);
        if (signal.aborted || this.closed) return;
        for (const { sessionID, event } of turns)
          // A live execution since this read began is newer than the turn it read; a stale turn
          // would take that completion's place and then fail its own identity check.
          if ((this.lastExecution.get(sessionID) ?? 0) <= executions)
            this.observe(event, startedAt);
        const pending = await pendingRequests(this.opencode, sessions, signal);
        if (signal.aborted || this.closed) return;
        this.observePending(pending, startedAt);
        // The stream connected before these reads, so everything before them is now observed.
        this.horizon = Math.max(this.horizon, startedAt);
        this.live = true;
        this.fresh = false;
        this.saveObserved();
        this.options.logger.info(
          { ended: turns.length, pending: pending.length },
          "Notification catch-up finished",
        );
        return;
      } catch (err) {
        if (signal.aborted || this.closed) return;
        this.options.logger.warn({ err }, "Notification catch-up failed; retrying");
        // An abort ends the wait quietly; the loop leaves through its own signal check.
        await delay(Math.min(60_000, 1_000 * 2 ** Math.min(failures, 6)), undefined, {
          signal,
        }).catch(() => {});
      }
    }
  }

  /** The last turn of each session that succeeded or failed after `since`, still unread. */
  private async endedTurns(
    sessions: readonly PushSession[],
    since: number,
    signal: AbortSignal,
  ): Promise<{ sessionID: string; event: OpenCodeNativeEvent }[]> {
    const candidates = sessions.filter((session) => {
      const idle = session.time.idle;
      return (
        idle !== undefined &&
        idle > since &&
        (session.outcome === "succeeded" || session.outcome === "failed") &&
        (session.time.busy ?? 0) <= idle &&
        !this.acknowledged(session)
      );
    });
    if (candidates.length === 0) return [];
    // One failing read stops its siblings in flight, just as one failing read ended the loop.
    const batch = new AbortController();
    const abortBatch = () => batch.abort(signal.reason);
    if (signal.aborted) abortBatch();
    else signal.addEventListener("abort", abortBatch, { once: true });
    const read = createLimit(CATCH_UP_READ_CONCURRENCY);
    try {
      const turns = await Promise.all(
        candidates.map((session) =>
          read(async () => {
            batch.signal.throwIfAborted();
            try {
              const event = await endedTurn(this.opencode, session, since, batch.signal);
              return event ? { sessionID: session.id, event } : undefined;
            } catch (error) {
              batch.abort(error);
              throw error;
            }
          }),
        ),
      );
      return turns.filter(
        (turn): turn is { sessionID: string; event: OpenCodeNativeEvent } => turn !== undefined,
      );
    } finally {
      signal.removeEventListener("abort", abortBatch);
    }
  }

  private observePending(events: OpenCodeNativeEvent[], readAt: number): void {
    // A read that leaves a request out does not settle it: the plugin reads a session's requests
    // in the folder the session lists now, and a session that moved can list another. Only an
    // answer or a cancellation drops a record; a request still listed moves to the newest end.
    for (const event of events) {
      const id = requestIdentity(event)?.id;
      const recorded = id === undefined ? undefined : this.requests.get(id);
      if (id !== undefined && recorded) {
        this.requests.delete(id);
        this.requests.set(id, { ...recorded, at: readAt });
      }
      // A new home's first catch-up cannot tell which requests an older daemon already notified.
      else if (this.fresh) this.trackRequest(event, readAt);
      else this.observe(event, readAt);
    }
  }

  /** Saved before any delivery can start, so a later process never catches up on it again. */
  private markObserved(id: string, at: number): void {
    this.observed.delete(id);
    this.observed.set(id, at);
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.observedDirty) return;
    this.observedDirty = true;
    queueMicrotask(() => this.saveObserved());
  }

  private catchUpFrom(): number {
    return Math.max(this.horizon - CATCH_UP_MARGIN_MS, this.floor);
  }

  private saveObserved(): void {
    this.observedDirty = false;
    const catchUpFrom = this.catchUpFrom();
    // A turn that arrived before either bound ended before it too: never a candidate again.
    const before = Math.max(catchUpFrom, this.now() - CATCH_UP_WINDOW_MS);
    for (const [id, at] of this.observed) if (at < before) this.observed.delete(id);
    while (this.observed.size > MAX_OBSERVED_TURNS)
      this.observed.delete(this.observed.keys().next().value!);
    while (this.requests.size > MAX_OBSERVED_REQUESTS)
      this.requests.delete(this.requests.keys().next().value!);
    this.observedFile.save({
      catchUpFrom,
      turns: [...this.observed],
      requests: [...this.requests].map(([id, { sessionID, at }]) => [id, sessionID, at]),
    });
  }

  private async restore(): Promise<void> {
    const observed = await this.observedFile.load();
    if (observed) {
      this.fresh = false;
      this.horizon = this.floor = observed.catchUpFrom;
      for (const [id, at] of observed.turns) {
        this.observed.set(id, at);
        this.remember(id);
      }
      for (const [id, sessionID, at] of observed.requests) this.requests.set(id, { sessionID, at });
    }
    const restored = await this.saved.load();
    for (const record of restored) {
      if (this.now() - record.createdAt >= 24 * 60 * 60 * 1_000) {
        this.options.logger.info({ sessionID: record.sessionID }, "Expired pending completion");
        this.saved.remove(record.sessionID);
        continue;
      }
      const attention: SessionAttention = {
        type: "session.execution.succeeded",
        sessionID: record.sessionID,
        eventID: record.turn.startsWith("evt_") ? record.turn : undefined,
      };
      this.turns.set(attention, record.turn);
      this.created.set(attention, record.createdAt);
      this.completions.add(attention, record.createdAt);
    }
    this.restored = true;
  }

  heartbeat(
    source: object,
    heartbeat: PushHeartbeat,
    send?: Presence["send"],
    principal?: string,
  ): void {
    const receivedAt = this.now();
    const lastActivityAt = Math.min(Date.parse(heartbeat.lastActivityAt), receivedAt);
    if (!Number.isFinite(lastActivityAt)) {
      this.clients.delete(source);
      return;
    }
    this.clients.set(source, {
      heartbeat,
      receivedAt,
      lastActivityAt,
      send,
      ...(principal === undefined ? {} : { principal }),
    });
    if (heartbeat.appVisible && heartbeat.focusedSessionID)
      this.completions.cancel(heartbeat.focusedSessionID);
  }

  detach(source: object): void {
    this.clients.delete(source);
  }

  async close(): Promise<void> {
    this.unsubscribe();
    await this.initialized;
    this.closed = true;
    this.catchUpController?.abort();
    const timer = setTimeout(() => this.controller.abort(), 1_000);
    try {
      await this.completions.close();
      await this.pending;
      await this.workNeedsWork;
      await this.catchUpWork;
    } finally {
      this.completions.stop();
      this.controller.abort();
      clearTimeout(timer);
      this.clients.clear();
      this.saveObserved();
    }
  }

  /**
   * Whether `newer` takes the place of the pending `older` for one session. A question the plugin
   * may route to a parent can turn out quiet, so it never displaces an earlier request that only
   * the human can answer: that notification would be lost behind a suppressed one.
   */
  private supersedes(newer: SessionAttention, older: SessionAttention): boolean {
    return !(this.questions.has(newer) && needsReply(older) && !this.questions.has(older));
  }

  /**
   * Whether a newer attention for the session waits to replace `attention`. A routed question that
   * arrived meanwhile does not: it rides on this request's notification, and goes.
   */
  private yieldsToNewer(attention: SessionAttention): boolean {
    const newer = this.queued.get(attention.sessionID);
    if (!newer) return false;
    if (this.supersedes(newer.attention, attention)) return true;
    this.queued.delete(attention.sessionID);
    return false;
  }

  private enqueue(push: SessionAttention, ready?: ReadyCompletion): void {
    if (this.closed && !ready) return;
    const { sessionID } = push;
    const pending = this.queued.get(sessionID);
    if (pending && !this.supersedes(push, pending.attention)) return;
    this.queued.get(sessionID)?.ready?.finish("retry");
    this.queued.delete(sessionID);
    if (!this.reserve(needsReply(push))) {
      ready?.finish("retry");
      return;
    }
    this.queued.set(sessionID, { attention: push, ready });
    if (!this.draining) {
      this.draining = true;
      this.pending = this.drain();
    }
  }

  private reserve(input: boolean): boolean {
    if (this.queued.size + this.completions.waiting >= MAX_PENDING_PUSHES) {
      if (this.completions.evict()) return true;
      let oldest: string | undefined;
      for (const [id, pending] of this.queued) {
        if (!needsReply(pending.attention)) {
          oldest = id;
          break;
        }
      }
      // Completions cannot evict pending requests for input.
      if (oldest === undefined && input) oldest = this.queued.keys().next().value;
      if (oldest === undefined) return false;
      this.queued.get(oldest)?.ready?.finish("retry");
      this.queued.delete(oldest);
    }
    return true;
  }

  private async drain(): Promise<void> {
    try {
      while (this.queued.size && !this.controller.signal.aborted) {
        let next = this.queued.entries().next().value;
        for (const entry of this.queued) {
          if (needsReply(entry[1].attention)) {
            next = entry;
            break;
          }
        }
        if (!next) break;
        this.queued.delete(next[0]);
        try {
          const result = await this.push(next[1].attention, next[1].ready);
          next[1].ready?.finish(result);
        } catch (err) {
          if (!this.controller.signal.aborted && !next[1].ready?.signal.aborted)
            this.options.logger.error({ err }, "Failed to send OpenCode session push");
          next[1].ready?.finish("retry");
        }
      }
    } finally {
      this.draining = false;
      for (const queued of this.queued.values()) queued.ready?.finish("retry");
      this.queued.clear();
    }
  }

  private async push(
    attention: SessionAttention,
    ready?: ReadyCompletion,
  ): Promise<"done" | "retry"> {
    const { sessionID } = attention;
    const signal = ready
      ? AbortSignal.any([this.controller.signal, ready.signal, AbortSignal.timeout(5_000)])
      : this.controller.signal;
    signal.throwIfAborted();
    await this.readAudience(sessionID);
    // Optional content must finish before the final authoritative target check.
    const assistantText =
      ready && this.desktopRecipient(sessionID) ? await this.preview(attention, signal) : undefined;
    signal.throwIfAborted();
    const session = await this.readSession(sessionID, signal);
    signal.throwIfAborted();
    if (!session) return "done";
    if (await this.quietChild(attention, session, signal)) return "done";
    if (await this.suppress(attention, session, signal)) return "done";
    signal.throwIfAborted();
    if (this.yieldsToNewer(attention)) return "retry";
    if (ready && this.obsolete(attention, session)) return "done";
    const delivered = ready
      ? await this.desktopCompletion(attention, session, assistantText, signal)
      : false;
    return await this.phonePush(attention, session, delivered, ready, signal);
  }

  private async phonePush(
    attention: SessionAttention,
    session: PushSession,
    delivered: boolean,
    ready: ReadyCompletion | undefined,
    signal: AbortSignal,
  ): Promise<"done" | "retry"> {
    const { sessionID } = attention;
    // A child's permission or human-only form pages the user once, under its root session's name
    // (the child's own tab holds it, and the root's row rolls it up): the child's own title never reaches the phone.
    const subject =
      needsReply(attention) && session.parentID ? await this.rootOf(session, signal) : session;
    signal.throwIfAborted();
    // Inactivity controls phone preference, never whether the live OS sender is usable.
    if (this.hasRecipient(sessionID) || (subject !== session && this.hasRecipient(subject.id)))
      return delivered ? "done" : "retry";
    signal.throwIfAborted();
    if (!this.hasTokens(sessionID)) return delivered ? "done" : "retry";
    const payload = buildSessionPushNotification({
      serverId: this.options.serverId,
      attention: subject === session ? attention : { ...attention, sessionID: subject.id },
      session: subject,
    });
    if (payload) {
      const accepted = await this.options.send(payload, signal, this.allowed(sessionID));
      if (ready && accepted) this.rememberNotifiedFinish(session);
      signal.throwIfAborted();
      // Expo rejections do not retry this turn or suppress a later one.
      if (ready) this.completions.commit(attention);
      return "done";
    }
    return delivered ? "done" : "retry";
  }

  private async desktopCompletion(
    attention: SessionAttention,
    session: PushSession,
    assistantText: string | undefined,
    signal: AbortSignal,
  ): Promise<boolean> {
    const desktop = this.desktopRecipient(attention.sessionID);
    if (!desktop?.send) return false;
    const notification = buildSessionNotification({
      serverId: this.options.serverId,
      attention,
      session,
      assistantText,
    });
    if (!notification) return false;
    signal.throwIfAborted();
    const delivered = await desktop.send({
      type: "notifications.completion",
      payload: { turnId: this.turn(session), notification },
    });
    if (delivered) {
      this.rememberNotifiedFinish(session);
      this.completions.commit(attention);
    } else
      for (const [source, presence] of this.clients)
        if (presence === desktop) this.clients.delete(source);
    return delivered;
  }

  private async readSession(
    sessionID: string,
    signal: AbortSignal,
  ): Promise<PushSession | null | undefined> {
    let session: PushSession;
    try {
      session = await this.opencode.session.get({ sessionID }, { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof ClientError ||
        isInvalidRequestError(error) ||
        isUnauthorizedError(error)
      )
        throw error;
      // Only a matching native not-found proves ancestry absent; another 404 stays unknown.
      return isSessionNotFoundError(error) && error.sessionID === sessionID ? null : undefined;
    }
    signal.throwIfAborted();
    if (session.id !== sessionID) throw new Error("OpenCode returned a different session");
    return session;
  }

  /** The plugin routes a native child's answerable question to its parent agent. */
  private async suppress(
    attention: SessionAttention,
    session: PushSession,
    signal: AbortSignal,
  ): Promise<boolean> {
    return (
      (this.questions.has(attention) && Boolean(session.parentID)) ||
      (await this.scheduledPoolResume(attention, signal))
    );
  }

  /**
   * A native child cannot send its own completion or failure unless its parent is proved missing.
   * Permissions and forms are separate.
   */
  private async quietChild(
    attention: SessionAttention,
    session: PushSession,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (needsReply(attention)) return false;
    const cached = this.proofs.get(attention);
    if (cached !== undefined) return cached;
    const proof = await this.hasLiveParent(session, signal);
    // Settlement and delivery share the same ancestry result for this attention.
    // An invalidated attempt has no answer. The next attempt must read the proof again.
    signal.throwIfAborted();
    this.proofs.set(attention, proof);
    return proof;
  }

  /** Whether the session is a native child whose parent is not proved missing. */
  private async hasLiveParent(session: PushSession, signal: AbortSignal): Promise<boolean> {
    if (!session.parentID || session.parentID === session.id) return false;
    try {
      return (
        (await this.readSession(
          session.parentID,
          AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
        )) !== null
      );
    } catch {
      // A timeout or failed read cannot promote an ordinary child to an orphan.
      return true;
    }
  }

  /**
   * The session a child's permission or human-only form is attributed to: the top of its native
   * ancestry. An ancestor that cannot be read (missing, failed or slow) ends the walk where it is.
   */
  private async rootOf(session: PushSession, signal: AbortSignal): Promise<PushSession> {
    const visited = new Set([session.id]);
    let top = session;
    while (top.parentID && !visited.has(top.parentID) && visited.size < MAX_ANCESTRY) {
      let parent: PushSession | null | undefined;
      try {
        parent = await this.readSession(
          top.parentID,
          AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
        );
      } catch {
        signal.throwIfAborted();
        break;
      }
      if (!parent) break;
      visited.add(parent.id);
      top = parent;
    }
    return top;
  }

  private async scheduledPoolResume(
    attention: SessionAttention,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (attention.type !== "session.execution.failed") return false;
    const { sessionID } = attention;
    try {
      const automations = await this.opencode.experimental.automation.list(
        { sessionID },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]) },
      );
      return activePoolResumeRows(automations, sessionID).some((row) => row.nextDueAt !== null);
    } catch {
      // This optional native signal must not conceal a failure when automations are unavailable.
      return false;
    }
  }

  private async complete(
    attention: SessionAttention,
    cancel: AbortSignal,
  ): Promise<"done" | "retry"> {
    const { sessionID } = attention;
    await this.readAudience(sessionID);
    if (this.focused(sessionID)) return "done";
    const recipient = this.hasTokens(sessionID) || !!this.desktopRecipient(sessionID);
    const admitted = this.turns.get(attention)!;
    if (!recipient && !admitted.startsWith("evt_")) return "retry";
    const signal = AbortSignal.any([this.controller.signal, cancel, AbortSignal.timeout(5_000)]);
    const session = await this.readSession(sessionID, signal);
    signal.throwIfAborted();
    if (!session || (await this.quietChild(attention, session, signal))) return "done";
    if (this.acknowledged(session) || this.alreadyNotified(session)) return "done";
    if (!(await this.bindTurn(attention, session, signal))) return "done";
    if (!recipient) return "retry";
    if (!(await this.settled(sessionID, signal))) return "retry";
    signal.throwIfAborted();
    if (this.focused(sessionID)) return "done";
    return await new Promise<"done" | "retry">((resolve) =>
      this.enqueue(attention, {
        signal: cancel,
        finish: resolve,
      }),
    );
  }

  private async bindTurn(
    attention: SessionAttention,
    session: PushSession,
    signal: AbortSignal,
  ): Promise<boolean> {
    const turn = this.turn(session);
    const admitted = this.turns.get(attention)!;
    if (admitted.startsWith("evt_")) {
      // A queued admission already has its event identity on disk. Bind timestamps only if
      // the native projected idle marker still names that completion (including on restart).
      if (!(await this.matchesIdle(attention.sessionID, admitted, signal))) return false;
      if ((session.time?.busy ?? 0) > (session.time?.idle ?? 0)) return false;
    } else if (admitted !== turn) return false;
    this.turns.set(attention, turn);
    this.saved.set({
      sessionID: attention.sessionID,
      turn,
      createdAt: this.created.get(attention) ?? this.now(),
    });
    return true;
  }

  private async matchesIdle(
    sessionID: string,
    eventID: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    let page;
    try {
      page = await this.opencode.message.list(
        { sessionID, type: "idle", order: "desc", limit: 1 },
        { signal },
      );
    } catch (error) {
      signal.throwIfAborted();
      if (isSessionNotFoundError(error)) return false;
      throw new Error("Could not reconcile completion identity", { cause: error });
    }
    signal.throwIfAborted();
    const idle = page.data[0];
    if (idle?.type !== "idle") throw new Error("Completion idle marker is unavailable");
    return idle.id === `msg_${eventID.slice(4)}`;
  }

  private turn(session: PushSession): string {
    return JSON.stringify([session.time?.busy, session.time?.idle]);
  }
  private obsolete(attention: SessionAttention, session: PushSession): boolean {
    return (
      this.acknowledged(session) ||
      this.turns.get(attention) !== this.turn(session) ||
      this.focused(attention.sessionID)
    );
  }
  private acknowledged(session: PushSession): boolean {
    return (
      !!session.time?.archived ||
      (session.time?.idle !== undefined &&
        session.time.viewed !== undefined &&
        session.time.viewed >= session.time.idle)
    );
  }

  private alreadyNotified(session: PushSession): boolean {
    const idle = this.notifiedIdle.get(session.id);
    if (idle === undefined) return false;
    const viewed = session.time?.viewed;
    if (viewed === undefined || viewed < idle) return true;
    this.notifiedIdle.delete(session.id);
    return false;
  }

  private rememberNotifiedFinish(session: PushSession): void {
    const idle = session.time?.idle;
    if (idle === undefined) return;
    this.notifiedIdle.set(session.id, idle);
    if (this.notifiedIdle.size > NOTIFIED_FINISHES_KEPT) {
      this.notifiedIdle.delete(this.notifiedIdle.keys().next().value!);
    }
  }

  /** The audience's test for a session; undefined when everyone hears about everything. */
  private allowed(sessionID: string): Allowed | undefined {
    if (!this.options.audience) return undefined;
    // Not read yet: nobody, until it is.
    const audience = this.audiences.get(sessionID);
    return (principal) => principal !== undefined && audience?.(principal) === true;
  }
  private async readAudience(sessionID: string): Promise<void> {
    if (!this.options.audience) return;
    const audience = await this.options.audience(sessionID);
    this.audiences.delete(sessionID);
    this.audiences.set(sessionID, audience);
    if (this.audiences.size > SETTLED_REQUESTS_KEPT)
      this.audiences.delete(this.audiences.keys().next().value!);
  }
  /** The connections that may hear about a session. */
  private presences(sessionID: string): Presence[] {
    const allowed = this.allowed(sessionID);
    const all = [...this.clients.values()];
    return allowed ? all.filter((presence) => allowed(presence.principal)) : all;
  }
  private focused(sessionID: string): boolean {
    return this.presences(sessionID).some(
      ({ heartbeat, receivedAt, lastActivityAt }) =>
        this.now() - receivedAt < PRESENCE_MS &&
        this.now() - lastActivityAt < PRESENCE_MS &&
        heartbeat.appVisible &&
        heartbeat.focusedSessionID === sessionID,
    );
  }
  private desktopRecipient(sessionID: string): Presence | undefined {
    return this.presences(sessionID).find(
      ({ heartbeat, receivedAt, send }) =>
        heartbeat.deviceType === "web" &&
        heartbeat.completionNotifications &&
        send &&
        this.now() - receivedAt < PRESENCE_MS,
    );
  }
  private hasTokens(sessionID: string): boolean {
    return this.options.hasTokens(this.allowed(sessionID));
  }

  private async preview(
    attention: SessionAttention,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (!attention.eventID?.startsWith("evt_")) return;
    const previewSignal = AbortSignal.any([signal, AbortSignal.timeout(500)]);
    try {
      const page = await this.opencode.message.list(
        { sessionID: attention.sessionID, order: "desc", limit: 10 },
        { signal: previewSignal },
      );
      return sessionAssistantPreview(page, attention.eventID);
    } catch {
      /* Optional desktop preview, never required for completion. */
    }
    return;
  }

  private async settled(sessionID: string, signal: AbortSignal): Promise<boolean> {
    // Any answer but a settled subtree, including a failed read, waits for the next attempt.
    const result = await this.opencode.rpc
      .call(
        { rpcID: "opencode-improved", method: "sessions.settlement", input: { sessionID } },
        { signal },
      )
      .catch((err: unknown) => {
        this.options.logger.debug({ err, sessionID }, "Session settlement read failed; retrying");
        return undefined;
      });
    const proof = SessionSettlement(result?.output);
    return !(proof instanceof type.errors) && proof.settled && !proof.running;
  }

  private hasRecipient(sessionID: string): boolean {
    const now = this.now();
    let available = false;
    for (const { heartbeat, receivedAt, lastActivityAt } of this.presences(sessionID)) {
      if (now - receivedAt >= PRESENCE_MS || now - lastActivityAt >= PRESENCE_MS) continue;
      if (heartbeat.appVisible && heartbeat.focusedSessionID === sessionID) return true;
      // The desktop can deliver OS notifications while its window is backgrounded.
      if (heartbeat.deviceType === "web" && heartbeat.completionNotifications !== false)
        available = true;
    }
    return available;
  }
}
