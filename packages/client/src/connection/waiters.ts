import type { SessionInboundMessage, SessionOutboundMessage } from "@hoorse/protocol/messages";

export interface MessageWaitersDeps {
  timeoutError: (message: string) => Error;
  asConnectionLost: (error: Error) => Error;
}

interface Waiter<T> {
  predicate: (msg: SessionOutboundMessage) => T | null;
  resolve(value: T): void;
  reject(error: Error): void;
  timeoutHandle: ReturnType<typeof setTimeout> | null;
  requestId?: string;
  submitted: boolean;
}

export interface WaitHandle<T> {
  promise: Promise<T>;
  cancel: (error: Error) => void;
}

export interface WaitOptions {
  requestId?: string;
  requestType?: SessionInboundMessage["type"];
}

export class MessageWaiters {
  private readonly pending = new Set<Waiter<unknown>>();

  constructor(private readonly deps: MessageWaitersDeps) {}

  get size(): number {
    return this.pending.size;
  }

  markSubmitted(requestId: string): void {
    for (const waiter of this.pending) {
      if (waiter.requestId === requestId) waiter.submitted = true;
    }
  }

  resolve(msg: SessionOutboundMessage): void {
    if (this.pending.size === 0) return;
    for (const waiter of Array.from(this.pending)) {
      try {
        const result = waiter.predicate(msg);
        if (result === null) continue;
        this.pending.delete(waiter);
        if (waiter.timeoutHandle) clearTimeout(waiter.timeoutHandle);
        waiter.resolve(result);
      } catch (error) {
        this.pending.delete(waiter);
        if (waiter.timeoutHandle) clearTimeout(waiter.timeoutHandle);
        waiter.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
  failForRequestId(requestId: string, error: Error): void {
    if (this.pending.size === 0) return;
    for (const waiter of Array.from(this.pending)) {
      if (waiter.requestId !== requestId) {
        continue;
      }
      this.pending.delete(waiter);
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(error);
    }
  }
  clear(error: Error, connectionLost = false): void {
    for (const waiter of Array.from(this.pending)) {
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(connectionLost && waiter.submitted ? this.deps.asConnectionLost(error) : error);
    }
    this.pending.clear();
  }
  wait<T>(
    predicate: (msg: SessionOutboundMessage) => T | null,
    timeout = 30000,
    options?: WaitOptions,
  ): WaitHandle<T> {
    // Capture stack trace at call site, not inside setTimeout
    const timeoutError = this.deps.timeoutError(
      options?.requestType
        ? `No response to ${options.requestType} after ${timeout}ms`
        : `Timeout waiting for message (${timeout}ms)`,
    );

    let waiter: Waiter<T> | null = null;
    let settled = false;
    let rejectFn!: (error: Error) => void;

    const promise = new Promise<T>((resolve, reject) => {
      const wrappedResolve = (value: T) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const wrappedReject = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      rejectFn = wrappedReject;

      const timeoutHandle =
        timeout > 0
          ? setTimeout(() => {
              if (waiter) {
                this.pending.delete(waiter);
              }
              wrappedReject(timeoutError);
            }, timeout)
          : null;

      waiter = {
        predicate,
        resolve: wrappedResolve,
        reject: wrappedReject,
        timeoutHandle,
        requestId: options?.requestId,
        submitted: false,
      };
      this.pending.add(waiter);
    });

    const cancel = (error: Error) => {
      if (settled) {
        return;
      }

      if (waiter) {
        this.pending.delete(waiter);
        if (waiter.timeoutHandle) {
          clearTimeout(waiter.timeoutHandle);
        }
      }

      rejectFn(error);
    };

    return { promise, cancel };
  }
}
