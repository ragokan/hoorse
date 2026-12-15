import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import type { OpenCodeNativeEvent } from "./opencode.js";
import type { SessionAttention } from "./session-notification.js";

const PassiveInput = type({
  item: {
    type: "'synthetic'",
    payload: {
      metadata: {
        source: "'subagent'",
        hostID: "string",
        state: "'permission-required' | 'question-required'",
      },
    },
  },
});
export function passiveCompletionNotice(data: unknown): boolean {
  return PassiveInput.allows(data);
}

export type CompletionResult = "done" | "retry";
interface Pending {
  attention: SessionAttention;
  controller: AbortController;
  expires: number;
  due: number;
  attempts: number;
  expiry?: ReturnType<typeof setTimeout>;
}
const MAX_PENDING = 128;
const LIFETIME = 24 * 60 * 60 * 1_000;
const INVALIDATIONS = new Set([
  "session.execution.started",
  "session.retry.scheduled",
  "session.inbox.enqueued",
  "rpc.hoorse.notifications.activity",
  "session.execution.failed",
  "session.execution.interrupted",
  "permission.asked",
  "form.created",
  "session.viewed",
  "session.deleted",
  "session.archived",
]);

export function completionEvent(type: string): boolean {
  return (
    INVALIDATIONS.has(type) ||
    type.startsWith("session.execution.") ||
    type.startsWith("form.") ||
    type.startsWith("permission.") ||
    type === "rpc.opencode-improved.edges.changed"
  );
}

/** Process-local notification observation only. Never admits input or wakes a model. */
export class CompletionDelivery {
  private readonly records = new Map<string, Pending>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: Promise<void> = Promise.resolve();
  private running = false;
  private closing = false;
  private stopped = false;
  private active: Pending | undefined;
  constructor(
    private readonly options: {
      attempt(attention: SessionAttention, signal: AbortSignal): Promise<CompletionResult>;
      log(reason: string, sessionID: string): void;
      now?: () => number;
      admit?(): boolean;
      added?(attention: SessionAttention, createdAt: number): void;
      removed?(sessionID: string): void;
    },
  ) {}
  private now() {
    return (this.options.now ?? Date.now)();
  }

  add(attention: SessionAttention, createdAt = this.now()): void {
    if (this.closing || this.stopped) return;
    this.cancel(attention.sessionID);
    if (this.options.admit?.() === false) return;
    if (this.waiting >= MAX_PENDING) this.evict();
    this.options.added?.(attention, createdAt);
    const now = this.now();
    const record: Pending = {
      attention,
      controller: new AbortController(),
      due: now,
      expires: createdAt + LIFETIME,
      attempts: 0,
    };
    record.expiry = setTimeout(
      () => {
        this.options.log("expired", attention.sessionID);
        this.cancel(attention.sessionID);
      },
      Math.max(0, record.expires - now),
    );
    this.records.set(attention.sessionID, record);
    this.start();
  }
  cancel(sessionID: string): void {
    clearTimeout(this.records.get(sessionID)?.expiry);
    this.records.get(sessionID)?.controller.abort();
    if (this.records.delete(sessionID)) this.options.removed?.(sessionID);
  }
  commit(attention: SessionAttention): void {
    if (this.records.get(attention.sessionID)?.attention === attention) {
      clearTimeout(this.records.get(attention.sessionID)?.expiry);
      this.records.delete(attention.sessionID);
      this.options.removed?.(attention.sessionID);
    }
  }
  cancelAll(): void {
    for (const id of this.records.keys()) this.cancel(id);
  }
  get waiting(): number {
    return [...this.records.values()].filter((record) => record !== this.active).length;
  }
  evict(): boolean {
    const entry = [...this.records].find(([, record]) => record !== this.active);
    if (!entry) return false;
    this.options.log("capacity", entry[0]);
    this.cancel(entry[0]);
    return true;
  }
  observe(event: OpenCodeNativeEvent): void {
    const data = event.data as { sessionID?: unknown; form?: { sessionID?: unknown } } | null;
    const id = data?.sessionID ?? data?.form?.sessionID;
    if (
      INVALIDATIONS.has(event.type) &&
      typeof id === "string" &&
      !(event.type === "session.inbox.enqueued" && passiveCompletionNotice(event.data))
    )
      this.cancel(id);
    if (
      event.type.startsWith("session.execution.") ||
      event.type.startsWith("form.") ||
      event.type.startsWith("permission.") ||
      event.type === "rpc.opencode-improved.edges.changed"
    )
      this.recheck();
  }
  recheck(): void {
    const now = this.now();
    for (const record of this.records.values()) {
      // A proof queued behind OS delivery is stale too. Abort that attempt, retain the completion,
      // and coalesce host-wide native invalidations before reading again.
      if (record === this.active) {
        record.controller.abort();
        record.controller = new AbortController();
      }
      record.due = Math.min(record.due, now + 1_000);
    }
    this.start();
  }
  private start(): void {
    if (this.running || this.stopped) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.running = true;
    this.work = this.drain();
  }
  private async drain(): Promise<void> {
    try {
      for (;;) {
        const now = this.now();
        const entry = [...this.records].find(
          ([, record]) => record.due <= now || record.expires <= now,
        );
        if (!entry || this.stopped) break;
        const [id, record] = entry;
        if (record.expires <= now) {
          this.options.log("expired", id);
          this.cancel(id);
          continue;
        }
        record.attempts++;
        this.active = record;
        const controller = record.controller;
        let result: CompletionResult = "retry";
        try {
          result = await this.options.attempt(record.attention, controller.signal);
        } catch {
          if (!controller.signal.aborted) this.options.log("read failed; retrying", id);
        }
        this.active = undefined;
        if (this.records.get(id) !== record) continue;
        if (controller !== record.controller && !this.closing) {
          record.due = this.now() + 1_000;
          continue;
        }
        if (result === "done") {
          this.cancel(id);
          continue;
        }
        if (this.closing) break;
        record.due = this.now() + Math.min(60_000, 1_000 * 2 ** Math.min(record.attempts - 1, 6));
      }
    } finally {
      this.running = false;
      if (!this.stopped && !this.closing && this.records.size) {
        const next = Math.min(
          ...[...this.records.values()].map((record) => Math.min(record.due, record.expires)),
        );
        this.timer = setTimeout(() => this.start(), Math.max(0, next - this.now()));
      }
    }
  }
  async close(): Promise<void> {
    this.closing = true;
    // Admission is durable before attempts start. Abort uncertain work; never drain proofs here.
    this.stop();
    await this.work;
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    // Shutdown releases process work, not durable pending attention.
    for (const record of this.records.values()) {
      clearTimeout(record.expiry);
      record.controller.abort();
    }
    this.records.clear();
  }
}
