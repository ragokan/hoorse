import type { ServerWebSocket } from "bun";
import { TextFrameCompressor } from "./text-frame-compressor.js";

const MIN_COMPRESSED_TEXT_BYTES = 8 * 1024;

export interface PhysicalSocketData {
  metadata: {
    host?: string;
    origin?: string;
    userAgent?: string;
    remoteAddress?: string;
    /** Upgraded on `/ws/e2ee`: the socket carries the encrypted route channel. */
    encrypted?: boolean;
    /** Frees an unadmitted extension-only socket's place (SocketRequestMetadata). */
    releaseHandshake?: () => void;
  };
  socket?: BunPhysicalSocket;
}

// Virtual host sockets keep their async send contract; this boundary exposes
// Bun's native send result and drain event to the same delivery pipeline.
export class BunPhysicalSocket {
  /** The one consumer's handlers; until it sets them, Bun's events are ignored. */
  onMessage: (data: string | Buffer) => void = () => undefined;
  onClose: (code: number, reason: string) => void = () => undefined;
  onError: (error: unknown) => void = () => undefined;
  /** Settles when Bun reports the socket closed. */
  private readonly closure = Promise.withResolvers<void>();
  readonly closed = this.closure.promise;
  private pendingDrain?: ReturnType<typeof Promise.withResolvers<void>>;
  private textCompressor?: TextFrameCompressor;

  constructor(
    private readonly raw: Pick<
      ServerWebSocket<PhysicalSocketData>,
      "readyState" | "getBufferedAmount" | "send" | "close" | "terminate"
    >,
  ) {}

  handleDrain(): void {
    const drain = this.pendingDrain;
    this.pendingDrain = undefined;
    drain?.resolve();
  }
  handleClose(code: number, reason: string): void {
    this.pendingDrain?.reject(new Error("Physical WebSocket closed before drain"));
    this.pendingDrain = undefined;
    this.closure.resolve();
    this.onClose(code, reason);
  }
  handleError(error: unknown): void {
    this.pendingDrain?.reject(error);
    this.pendingDrain = undefined;
    this.onError(error);
  }
  get readyState(): number {
    return this.raw.readyState;
  }
  get bufferedAmount(): number {
    return this.raw.getBufferedAmount();
  }
  /**
   * Sends later text as compressed binary frames (`compressed-text.ts`). Called once the socket is
   * admitted, so an unadmitted socket holds no compressor state.
   */
  compressText(): void {
    this.textCompressor ??= new TextFrameCompressor();
  }
  send(data: string | Uint8Array | ArrayBuffer): number {
    if (typeof data === "string" && this.textCompressor)
      return this.sendCompressedText(this.textCompressor, data);
    // Keep binary file bytes and small control messages off the compressor.
    return this.raw.send(
      data,
      typeof data === "string" && Buffer.byteLength(data) >= MIN_COMPRESSED_TEXT_BYTES,
    );
  }
  private sendCompressedText(compressor: TextFrameCompressor, data: string): number {
    let frame: Buffer;
    try {
      frame = compressor.encode(data);
    } catch {
      this.raw.terminate();
      return 0;
    }
    const result = this.raw.send(frame, false);
    // The compressor's window now includes a frame the client will never read.
    if (result === 0) this.raw.terminate();
    return result;
  }
  close(code?: number, reason?: string): void {
    this.raw.close(code, reason);
  }
  terminate(): void {
    this.raw.terminate();
  }
  waitForDrain(): Promise<void> {
    if (this.readyState !== 1) return Promise.reject(new Error("Physical WebSocket closed"));
    if (this.bufferedAmount === 0) return Promise.resolve();
    return (this.pendingDrain ??= Promise.withResolvers<void>()).promise;
  }
}

// OOM backstop for a socket whose client stopped draining. A daemon normally has
// 1-10 physical sockets (tens at the outside), so 64 MiB bounds abandoned queues
// without treating ordinary large frames as a protocol or frame-size violation.
export const MAX_PHYSICAL_SOCKET_BUFFERED_BYTES = 64 * 1024 * 1024;
// Clients ping every 10-15 seconds. Delayed cycles fit inside the lease without
// making an abandoned application socket linger for minutes.
export const APPLICATION_SOCKET_LEASE_MS = 45_000;
export const APPLICATION_SOCKET_LEASE_CHECK_INTERVAL_MS = 10_000;

type Clock = () => number;

export class ApplicationSocketLease<TSocket extends object> {
  private readonly deadlines = new Map<TSocket, number>();

  constructor(private readonly clock: Clock = Date.now) {}

  claim(socket: TSocket): void {
    this.deadlines.set(socket, this.clock() + APPLICATION_SOCKET_LEASE_MS);
  }

  renew(socket: TSocket): void {
    if (this.deadlines.has(socket)) {
      this.claim(socket);
    }
  }

  inboundAgeMs(socket: TSocket): number | null {
    const deadline = this.deadlines.get(socket);
    if (deadline === undefined) return null;
    return Math.max(0, this.clock() - (deadline - APPLICATION_SOCKET_LEASE_MS));
  }

  release(socket: TSocket): void {
    this.deadlines.delete(socket);
  }

  listExpired(): TSocket[] {
    const now = this.clock();
    const expired: TSocket[] = [];
    for (const [socket, deadline] of this.deadlines) {
      if (deadline > now) continue;
      expired.push(socket);
    }
    return expired;
  }

  clear(): void {
    this.deadlines.clear();
  }
}

export function outboundFrameByteLength(data: string | Uint8Array | ArrayBuffer): number {
  if (typeof data === "string") return Buffer.byteLength(data);
  return data.byteLength;
}

interface PhysicalSocket {
  readyState: number;
  send(data: string | Uint8Array | ArrayBuffer): number | void | Promise<void>;
  waitForDrain?(): Promise<void>;
}

// Bun's backpressureLimit bounds a socket's queue (bootstrap.ts): a send past it is dropped, which
// answers 0.
export async function sendPhysicalFrameAndWait(params: {
  socket: PhysicalSocket;
  frame: string | Uint8Array | ArrayBuffer;
}): Promise<boolean> {
  const { socket, frame } = params;
  if (socket.readyState !== 1) return false;
  const result = socket.send(frame);
  if (result === 0 && outboundFrameByteLength(frame) > 0) return false;
  if (result === -1) {
    if (!socket.waitForDrain) throw new Error("Physical WebSocket cannot await drain");
    await socket.waitForDrain();
  } else {
    await result;
  }
  return true;
}

export function sendPhysicalFrame(params: {
  socket: PhysicalSocket;
  frame: string | Uint8Array | ArrayBuffer;
}): boolean {
  const { socket, frame } = params;
  if (socket.readyState !== 1) return false;
  const result = socket.send(frame);
  if (result instanceof Promise) {
    // A send to a closing socket fails; the socket's own error and close handlers record that and detach it.
    void result.catch(() => undefined);
  }
  return result !== 0 || outboundFrameByteLength(frame) === 0;
}
