import { isReply } from "@hoorse/protocol/replies";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SessionInboundMessage, SessionOutboundMessage } from "@hoorse/protocol/messages";

interface Source {
  socket: object;
  active: boolean;
  handshakePending: boolean;
  cancellation: AbortController;
  subscriptions: Map<string, SubscriptionOwner>;
  operations: Set<RetainedOwner>;
}
interface DeliveryOwner {
  source: Source;
  active: boolean;
}
interface RequestOwner extends DeliveryOwner {
  scope: object;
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
  responseId: string;
}

export interface OwnedOperation {
  readonly source: object;
  readonly signal: AbortSignal;
  emit(message: SessionOutboundMessage): void;
  release(): Promise<void>;
}

export interface OwnedSubscription {
  readonly id: string;
  readonly responseId: string;
  readonly source: object;
  readonly signal: AbortSignal;
  emit(message: SessionOutboundMessage): void;
  emitBinary(frame: Uint8Array): void;
  emitAndWait(message: SessionOutboundMessage): Promise<void>;
  release(): Promise<void>;
}

// One registration for every delivery; per-session registrations outlive closed sessions in Node.
const requests = new AsyncLocalStorage<RequestOwner>();

/** Source provenance and lifetimes. Domain producers own snapshots, filters and buffering. */
export class SessionDelivery {
  private readonly sources = new Map<object, Source>();
  private readonly proofs = new WeakMap<object, DeliveryOwner>();
  private readonly defaultSource = {};
  private readonly scope = {};
  private closing?: Promise<void>;

  constructor(
    private readonly send: (
      source: object,
      message: SessionOutboundMessage,
    ) => void | Promise<void>,
    private readonly sendBinary: (
      source: object,
      frame: Uint8Array,
    ) => void | Promise<void> = () => {},
    private readonly unexpectedReply: (
      request: SessionInboundMessage,
      message: SessionOutboundMessage,
    ) => void = () => {},
  ) {}

  attach(socket: object): void {
    if (this.closing) throw new Error("Session delivery is closed");
    if (this.sources.has(socket)) return;
    this.sources.set(socket, {
      socket,
      active: true,
      handshakePending: true,
      cancellation: new AbortController(),
      subscriptions: new Map(),
      operations: new Set(),
    });
  }

  get currentSource(): object | undefined {
    return this.currentRequest?.source.socket;
  }

  private get currentRequest(): RequestOwner | undefined {
    const owner = requests.getStore();
    return owner?.scope === this.scope ? owner : undefined;
  }

  subscriptionIds(source: object, family: string): string[] {
    return [...(this.sources.get(source)?.subscriptions.values() ?? [])]
      .filter((owner) => owner.active && owner.family === family)
      .map((owner) => owner.id);
  }

  async releaseFamily(family: string): Promise<void> {
    await Promise.all(
      [...this.sources.values()].flatMap((source) =>
        [...source.subscriptions.values()]
          .filter((owner) => owner.family === family)
          .map((owner) => this.releaseOwner(owner)),
      ),
    );
  }

  async detach(socket: object): Promise<void> {
    const source = this.sources.get(socket);
    if (!source) return;
    source.active = false;
    source.cancellation.abort();
    await Promise.all(
      [...source.subscriptions.values(), ...source.operations].map((owner) =>
        this.releaseOwner(owner),
      ),
    );
    this.sources.delete(socket);
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(() => this.dispose());
    return this.closing;
  }

  private async dispose(): Promise<void> {
    const releases = [...this.sources.keys()].map((socket) => this.detach(socket));
    const releaseResults = await Promise.allSettled(releases);
    for (const result of releaseResults) {
      if (result.status === "rejected") throw result.reason;
    }
  }

  async request(
    socket: object | undefined,
    request: SessionInboundMessage,
    run: () => Promise<void>,
  ): Promise<void> {
    if (this.closing) throw new Error("Session delivery is closed");
    socket ??= this.defaultSource;
    if (!this.sources.has(socket)) this.attach(socket);
    const source = this.sources.get(socket)!;
    const owner: RequestOwner = { scope: this.scope, source, request, active: true };
    try {
      await requests.run(owner, run);
    } finally {
      owner.active = false;
    }
  }

  protocolFailure(
    socket: object,
    failure: {
      requestId?: string;
      requestType?: string;
      error: string;
      code: "invalid_message" | "unknown_schema" | "unsupported";
    },
  ): void {
    const source = this.sources.get(socket);
    if (!source?.active) return;
    const message: SessionOutboundMessage =
      failure.requestId !== undefined
        ? { type: "rpc_error", payload: { ...failure, requestId: failure.requestId } }
        : { type: "status", payload: { status: "error", message: failure.error } };
    const owner: DeliveryOwner = { source, active: true };
    try {
      this.sendOwned(owner, message);
    } finally {
      owner.active = false;
    }
  }

  authorizeReply(message: SessionOutboundMessage, socket: object): SessionOutboundMessage {
    const owner = this.currentRequest;
    if (
      owner?.active &&
      owner.source.active &&
      owner.source.socket === socket &&
      isReply(owner.request, message)
    )
      this.proofs.set(message, owner);
    return message;
  }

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
    if (owner.active && owner.source.active) {
      this.sendOwned(owner, message);
    }
    return true;
  }

  begin(
    family: string,
    requestedId: string | undefined,
    stop: (id: string) => void | Promise<void>,
  ): OwnedSubscription {
    const request = this.currentRequest;
    if (!request?.active || !request.source.active)
      throw new Error("Subscription source is closed");
    const source = request.source;
    if (!("requestId" in request.request) || !request.request.requestId)
      throw new Error("Owned subscriptions require a requestId");
    if (requestedId !== undefined) throw new Error("Subscription IDs are assigned by the host");
    const id = crypto.randomUUID();
    const responseId = id;
    const owner: SubscriptionOwner = {
      id,
      responseId,
      source,
      family,
      active: true,
      cancellation: new AbortController(),
      stop: () => stop(id),
      forget: () => {
        source.subscriptions.delete(id);
      },
    };
    source.subscriptions.set(id, owner);
    return {
      id,
      responseId,
      source: source.socket,
      signal: owner.cancellation.signal,
      emit: (message) => {
        if (!owner.active || !source.active) return;
        const tagged = withSubscriptionId(message, responseId);
        this.sendOwned(owner, tagged);
      },
      emitBinary: (frame) => {
        if (!owner.active || !source.active) return;
        this.proofs.set(frame, owner);
        // A send to a closing socket fails; the socket's own error and close handlers record that and detach it.
        void Promise.resolve(this.sendBinary(source.socket, frame)).catch(() => {});
      },
      emitAndWait: async (message) => {
        if (!owner.active || !source.active) throw new Error("Subscription source is closed");
        const projected = withSubscriptionId(message, responseId);
        this.proofs.set(projected, owner);
        await this.send(source.socket, projected);
      },
      release: () => this.releaseOwner(owner),
    };
  }

  /** A domain extends the originating request until its asynchronous operation ends. */
  operation(
    accepts: (message: SessionOutboundMessage) => boolean,
    stop: () => void | Promise<void>,
  ): OwnedOperation {
    const request = this.currentRequest;
    if (!request?.active || !request.source.active) throw new Error("Operation source is closed");
    const source = request.source;
    const owner: RetainedOwner = {
      source,
      active: true,
      cancellation: new AbortController(),
      stop,
      forget: () => {
        source.operations.delete(owner);
      },
    };
    source.operations.add(owner);
    return {
      source: source.socket,
      signal: owner.cancellation.signal,
      emit: (message) => {
        if (!owner.active || !source.active || !accepts(message)) return;
        this.sendOwned(owner, message);
      },
      release: () => this.releaseOwner(owner),
    };
  }

  async release(id: string): Promise<void> {
    const source = this.currentRequest?.source;
    const owner = source?.subscriptions.get(id);
    if (owner) await this.releaseOwner(owner);
  }

  authorizeFileReply(frame: Uint8Array, socket: object): void {
    const owner = this.currentRequest;
    if (
      owner?.active &&
      owner.source.socket === socket &&
      owner.request.type === "file_explorer_request"
    )
      this.proofs.set(frame, owner);
  }

  permitsBinary(socket: object, frame: Uint8Array): boolean {
    const source = this.sources.get(socket);
    if (!source?.active) return false;
    const owner = this.proofs.get(frame);
    return owner?.active === true && owner.source === source;
  }

  permits(socket: object, message: SessionOutboundMessage): boolean {
    const source = this.sources.get(socket);
    if (!source?.active) return false;
    if (
      message.type === "status" &&
      message.payload.status === "server_info" &&
      source.handshakePending
    ) {
      source.handshakePending = false;
      return true;
    }
    // Daemon-owned notifications answer no request: they go to any attached source once its handshake is done.
    if (
      (message.type === "notifications.completion" || message.type === "notifications.board") &&
      !source.handshakePending
    )
      return true;
    const owner = this.proofs.get(message);
    return owner?.active === true && owner.source === source;
  }

  private sendOwned(owner: DeliveryOwner, message: SessionOutboundMessage): void {
    this.proofs.set(message, owner);
    // A send to a closing socket fails; the socket's own error and close handlers record that and detach it.
    void Promise.resolve(this.send(owner.source.socket, message)).catch(() => {});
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
