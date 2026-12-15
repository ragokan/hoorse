import type { ConnectionAttemptReason } from "../daemon-client.js";

const INTERRUPT_INTERVAL_MS = 1_000;

interface DeferredOpen {
  timer?: ReturnType<typeof setTimeout>;
  retry: () => void;
}

export interface RetryInterrupt {
  at: number;
  wake?: object;
  target?: string;
}

/** A dial covers any open already waiting on this host, including an open during cooldown. */
export class RetryInterruptGate {
  last: RetryInterrupt | undefined;
  private deferred: DeferredOpen | undefined;

  constructor(private readonly now: () => number) {}

  accept(
    reason: ConnectionAttemptReason,
    wake: object | undefined,
    target: string | undefined,
    retry: () => void,
  ): boolean {
    if (reason !== "notification" && (!wake || (reason !== "focus" && reason !== "host_open")))
      return true;
    const now = this.now();
    const previous = this.last;
    if (previous && (reason !== "notification" || previous.wake === wake)) {
      const due = previous.at + INTERRUPT_INTERVAL_MS;
      if (now < due) {
        if (reason === "host_open" && target !== undefined && target !== previous.target) {
          this.last = { ...previous, target };
          if (this.deferred) this.deferred.retry = retry;
          else {
            const pending = { retry };
            this.deferred = pending;
            this.defer(due, pending);
          }
        }
        return false;
      }
    }
    this.last = { at: now, wake, target };
    return true;
  }

  private defer(due: number, pending: DeferredOpen) {
    const remaining = Math.ceil(due - this.now());
    if (remaining > 0) {
      pending.timer = setTimeout(() => this.defer(due, pending), remaining);
      return;
    }
    this.deferred = undefined;
    pending.retry();
  }

  cancelDeferred() {
    if (this.deferred) clearTimeout(this.deferred.timer);
    this.deferred = undefined;
  }
}
