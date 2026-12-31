import { isReply } from "@hoorse/protocol/replies";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SessionInboundMessage, SessionOutboundMessage } from "@hoorse/protocol/messages";

interface DeliveryOwner {
  active: boolean;
}
interface RequestOwner extends DeliveryOwner {
  delivery: SessionDelivery;
  request: SessionInboundMessage;
}
interface RetainedOwner extends DeliveryOwner {
  cancellation: AbortController;
  stop(): void | Promise<void>;
  forget(): void;
  release?: Promise<void>;
}
interface SubscriptionOwner extends RetainedOwner {
  id: string;
  family: string;
}

export interface OwnedOperation {
  readonly signal: AbortSignal;
  emit(message: SessionOutboundMessage): void;
  release(): Promise<void>;
}

export interface OwnedSubscription {
  readonly id: string;
  readonly signal: AbortSignal;
  emit(message: SessionOutboundMessage): void;
  emitAndWait(message: SessionOutboundMessage): Promise<void>;
  release(): Promise<void>;
}

// One registration for every delivery; per-session registrations outlive closed sessions in Node.
const requests = new AsyncLocalStorage<RequestOwner>();

/**
 * What one socket is sent: replies to its running requests, and the messages of the subscriptions
 * and operations those requests began. Domain producers own snapshots, filters and buffering.
 */
export class SessionDelivery {
  private readonly subscriptions = new Map<string, SubscriptionOwner>();
  private readonly operations = new Set<RetainedOwner>();
  private closing?: Promise<void>;

  constructor(
    private readonly send: (message: SessionOutboundMessage) => void | Promise<void>,
    /** Whether the client may still get a retained owner's message; its permissions can change. */
    private readonly allows: (message: SessionOutboundMessage) => boolean = () => true,
    private readonly unexpectedReply: (
      request: SessionInboundMessage,
      message: SessionOutboundMessage,
    ) => void = () => {},
  ) {}

  get closed(): boolean {
    return this.closing !== undefined;
  }

  private get currentRequest(): RequestOwner | undefined {
    const owner = requests.getStore();
    return owner?.delivery === this ? owner : undefined;
  }

  subscriptionIds(family: string): string[] {
    return [...this.subscriptions.values()]
      .filter((owner) => owner.active && owner.family === family)
      .map((owner) => owner.id);
  }

  async releaseFamily(family: string): Promise<void> {
    await Promise.all(
      [...this.subscriptions.values()]
        .filter((owner) => owner.family === family)
        .map((owner) => this.releaseOwner(owner)),
    );
  }

  /** Ends everything the socket's requests began. Nothing is sent after this, running requests included. */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.closing = promise;
    const owners = [...this.subscriptions.values(), ...this.operations];
    Promise.allSettled(owners.map((owner) => this.releaseOwner(owner))).then((results) => {
      const failed = results.find((result) => result.status === "rejected");
      if (failed) reject(failed.reason);
      else resolve();
      return undefined;
    }, reject);
    return promise;
  }

  async request(request: SessionInboundMessage, run: () => Promise<void>): Promise<void> {
    if (this.closed) throw new Error("Session delivery is closed");
    const owner: RequestOwner = { delivery: this, request, active: true };
    try {
      await requests.run(owner, run);
    } finally {
      owner.active = false;
    }
  }

  protocolFailure(failure: {
    requestId?: string;
    requestType?: string;
    error: string;
    code: "invalid_message" | "unknown_schema";
  }): void {
    const { requestId } = failure;
    this.sendRetained(
      requestId !== undefined
        ? { type: "rpc_error", payload: { ...failure, requestId } }
        : { type: "status", payload: { status: "error", message: failure.error } },
    );
  }

  /** Sends the running request's own reply; false for a message that is not one. */
  reply(message: SessionOutboundMessage): boolean {
    const owner = this.currentRequest;
    if (!owner) return false;
    if (!isReply(owner.request, message)) {
      if (
        "requestId" in owner.request &&
        "payload" in message &&
        "requestId" in message.payload &&
        message.payload.requestId === owner.request.requestId
      ) {
        this.unexpectedReply(owner.request, message);
      }
      return false;
    }
    if (owner.active) this.sendOpen(message);
    return true;
  }

  begin(family: string, stop: () => void | Promise<void>): OwnedSubscription {
    const request = this.currentRequest;
    if (!request?.active || this.closed) throw new Error("Subscription source is closed");
    if (!("requestId" in request.request) || !request.request.requestId)
      throw new Error("Owned subscriptions require a requestId");
    const id = crypto.randomUUID();
    const owner: SubscriptionOwner = {
      id,
      family,
      active: true,
      cancellation: new AbortController(),
      stop,
      forget: () => {
        this.subscriptions.delete(id);
      },
    };
    this.subscriptions.set(id, owner);
    return {
      id,
      signal: owner.cancellation.signal,
      emit: (message) => {
        if (owner.active) this.sendRetained(withSubscriptionId(message, id));
      },
      emitAndWait: async (message) => {
        if (!owner.active || this.closed) throw new Error("Subscription source is closed");
        const tagged = withSubscriptionId(message, id);
        if (this.allows(tagged)) await this.send(tagged);
      },
      release: () => this.releaseOwner(owner),
    };
  }

  /** A domain extends the originating request until its asynchronous operation ends. */
  operation(
    accepts: (message: SessionOutboundMessage) => boolean,
    stop: () => void | Promise<void>,
  ): OwnedOperation {
    if (!this.currentRequest?.active || this.closed) throw new Error("Operation source is closed");
    const owner: RetainedOwner = {
      active: true,
      cancellation: new AbortController(),
      stop,
      forget: () => {
        this.operations.delete(owner);
      },
    };
    this.operations.add(owner);
    return {
      signal: owner.cancellation.signal,
      emit: (message) => {
        if (owner.active && accepts(message)) this.sendRetained(message);
      },
      release: () => this.releaseOwner(owner),
    };
  }

  async release(id: string): Promise<void> {
    const owner = this.subscriptions.get(id);
    if (owner) await this.releaseOwner(owner);
  }

  private sendRetained(message: SessionOutboundMessage): void {
    if (this.allows(message)) this.sendOpen(message);
  }

  private sendOpen(message: SessionOutboundMessage): void {
    if (this.closed) return;
    // A send to a closing socket fails; the socket's own error and close handlers record that and end its session.
    void Promise.resolve(this.send(message)).catch(() => {});
  }

  private releaseOwner(owner: RetainedOwner): Promise<void> {
    if (owner.release) return owner.release;
    owner.active = false;
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    owner.release = new Promise<void>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    owner.cancellation.abort();
    try {
      void Promise.resolve(owner.stop()).then(() => {
        owner.forget();
        resolve();
        return undefined;
      }, reject);
    } catch (error) {
      reject(error);
    }
    return owner.release;
  }
}

function withSubscriptionId<T extends SessionOutboundMessage>(
  message: T,
  subscriptionId: string,
): T {
  return { ...message, payload: { ...message.payload, subscriptionId } };
}
