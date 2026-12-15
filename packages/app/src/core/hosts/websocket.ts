// The WebSocket under each route. A backup address can carry request headers, such as a Cloudflare Access token,
// which ride the upgrade request. NSH's global WebSocket can't send them, as a browser's can't; on
// every native host (iOS, Android and macOS) the `websocket` module's `connect(url, { headers })` can.
// So the native apps dial every route through `connect`, adapted to the WebSocket the client's
// transport expects: its writes finish when the network takes them, so the sends wait in a bounded buffer
// and the transport is woken by the finished write, not by a timer. The web, which has only the browser's
// WebSocket, leaves a route with headers out.
import { platform } from "nsh";
import { connect as nshConnect } from "websocket";
import type { WebSocketFactory } from "../client/daemon-client-transport-types";
import { type BufferEventSocket, defaultWebSocketFactory } from "../client/daemon-client-websocket-transport";
import type { HostRoutePlatform } from "./routes";

/** What `nativeWebSocket` needs of `websocket`'s `WebSocketConnection` (tests pass a fake). */
export interface NativeSocketConnection {
  read(): Promise<string | Uint8Array | null>;
  write(data: string | Uint8Array): Promise<void>;
  close(code?: number | null, reason?: string | null): Promise<void>;
  readonly closeCode: number | null;
  readonly closeReason: string | null;
}

export type NativeSocketConnect = (
  url: string,
  options: { headers: Record<string, string> },
) => Promise<NativeSocketConnection>;

/**
 * How this device dials routes (`HostRoutePlatform`'s socket part): on iOS, Android and macOS, every
 * route goes through `websocket.connect`; on the web the global WebSocket dials, and a route with
 * headers is left out of the plan.
 */
export function appRoutePlatform(os: string = platform.os): Pick<HostRoutePlatform, "webSocketFactory" | "canSendHeaders"> {
  return os === "web" ? {} : { webSocketFactory: nativeWebSocketFactory, canSendHeaders: true };
}

let connectOverride: NativeSocketConnect | null | undefined;

/** Tests: dial through `next` (null: through the global WebSocket, as a runtime with no `connect`; undefined: `websocket.connect` again). */
export function useNativeConnect(next: NativeSocketConnect | null | undefined): void {
  connectOverride = next;
}

/**
 * A factory that dials every route through `connect` (null: through the global WebSocket). `connect` sends no
 * subprotocols and nothing in the app asks for them, so a route that does is the global WebSocket's.
 */
export function createNativeWebSocketFactory(connect: NativeSocketConnect | null): WebSocketFactory {
  return (url, options) => {
    if (!connect) return defaultWebSocketFactory(url, options);
    const headers = options?.headers ?? {};
    if (Object.keys(headers).length === 0 && options?.protocols) return defaultWebSocketFactory(url, { protocols: options.protocols });
    return nativeWebSocket(url, headers, connect);
  };
}

/** The native hosts' factory: every route through `websocket.connect`. */
export const nativeWebSocketFactory: WebSocketFactory = (url, options) =>
  createNativeWebSocketFactory(connectOverride === undefined ? (nshConnect as NativeSocketConnect) : connectOverride)(url, options);

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

type SocketEvent = "open" | "message" | "error" | "close";

// What the global WebSocket holds unsent before its `send` throws (NSH's limits), and what the adapter holds.
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
const MAX_BUFFERED_MESSAGES = 1024;

/**
 * A WebSocket over `websocket.connect(url, { headers })`: `open`, `message` (binary as an
 * ArrayBuffer), `error` and `close` events, `readyState` and `bufferedAmount` as the global one
 * gives them. Writes go one at a time, since a connection holds at most eight pending operations. The
 * sends wait in a buffer of at most 8 MiB and 1,024 messages, as the global WebSocket's do: past that
 * `send` throws, and `onBufferedAmountChange` tells a waiting sender each time a write finished.
 */
export function nativeWebSocket(
  url: string,
  headers: Record<string, string>,
  connect: NativeSocketConnect = nshConnect as NativeSocketConnect,
): BufferEventSocket {
  return new NativeWebSocket(url, headers, connect);
}

class NativeWebSocket implements BufferEventSocket {
  readyState = CONNECTING;
  bufferedAmount = 0;
  binaryType = "arraybuffer";
  private readonly listeners = new Map<SocketEvent, Set<(event: unknown) => void>>();
  private connection: NativeSocketConnection | null = null;
  private pendingClose: { code?: number; reason?: string } | null = null;
  private readonly queue: { message: string | Uint8Array; size: number }[] = [];
  private readonly bufferListeners = new Set<() => void>();
  private writing = false;
  private closeSent = false;

  constructor(url: string, headers: Record<string, string>, connect: NativeSocketConnect) {
    connect(url, { headers }).then(
      (connection) => this.opened(connection),
      (error: unknown) => this.failed(error),
    );
  }

  addEventListener(event: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(event as SocketEvent) ?? new Set();
    set.add(listener);
    this.listeners.set(event as SocketEvent, set);
  }

  removeEventListener(event: string, listener: (event: unknown) => void): void {
    this.listeners.get(event as SocketEvent)?.delete(listener);
  }

  send(data: string | Uint8Array | ArrayBuffer): void {
    if (this.readyState !== OPEN) {
      // As a browser's: data sent while closing is dropped; before open it's an error.
      if (this.readyState === CONNECTING) throw new Error("WebSocket is not open");
      return;
    }
    const message = typeof data === "string" ? data : data instanceof Uint8Array ? data : new Uint8Array(data);
    const size = sizeOf(message);
    if (size > MAX_BUFFERED_BYTES) throw new RangeError(`WebSocket message of ${size} bytes is over ${MAX_BUFFERED_BYTES}`);
    if (this.queue.length >= MAX_BUFFERED_MESSAGES || this.bufferedAmount + size > MAX_BUFFERED_BYTES) {
      throw Object.assign(new Error("WebSocket send buffer is full"), { code: "ERR_NSH_QUOTA_EXCEEDED" });
    }
    this.bufferedAmount += size;
    this.queue.push({ message, size });
    void this.drain();
  }

  /** Calls `listener` each time a write finished, and when the socket starts to close; returns its remover. */
  onBufferedAmountChange(listener: () => void): () => void {
    this.bufferListeners.add(listener);
    return () => void this.bufferListeners.delete(listener);
  }

  close(code?: number, reason?: string): void {
    // As a browser's: only 1000 and 3000-4999, so the transport retries another code with 1000.
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
      throw new RangeError(`Invalid close code ${code}`);
    }
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    this.readyState = CLOSING;
    this.bufferChanged();
    if (!this.connection) {
      this.pendingClose = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
      return;
    }
    this.sendClose(code, reason);
  }

  private opened(connection: NativeSocketConnection): void {
    this.connection = connection;
    if (this.pendingClose) {
      // Closed while connecting: never open, as a browser's socket doesn't.
      const { code, reason } = this.pendingClose;
      void connection.close(code ?? 1000, reason ?? "").catch(() => {});
      this.finish({ code: code ?? 1000, reason: reason ?? "", wasClean: true });
      return;
    }
    this.readyState = OPEN;
    this.emit("open", { type: "open" });
    void this.readLoop(connection);
  }

  private failed(error: unknown): void {
    if (this.readyState === CLOSED) return;
    this.emit("error", { type: "error", message: messageOf(error), error });
    this.finish({ code: 1006, reason: "", wasClean: false });
  }

  private async readLoop(connection: NativeSocketConnection): Promise<void> {
    try {
      for (;;) {
        const message = await connection.read();
        if (message === null) break;
        if (this.readyState === CLOSED) return;
        this.emit("message", { type: "message", data: typeof message === "string" ? message : toArrayBuffer(message) });
      }
    } catch (error) {
      this.failed(error);
      return;
    }
    this.finish({ code: connection.closeCode ?? 1005, reason: connection.closeReason ?? "", wasClean: true });
  }

  private async drain(): Promise<void> {
    if (this.writing) return;
    this.writing = true;
    try {
      while (this.queue.length > 0 && this.readyState === OPEN && this.connection) {
        const { message, size } = this.queue[0]!;
        try {
          await this.connection.write(message);
        } catch {
          // The read loop reports the connection's end; what's left is dropped with it.
          this.queue.length = 0;
          this.bufferedAmount = 0;
          this.bufferChanged();
          return;
        }
        this.queue.shift();
        this.bufferedAmount = Math.max(0, this.bufferedAmount - size);
        this.bufferChanged();
      }
    } finally {
      this.writing = false;
    }
  }

  private sendClose(code: number | undefined, reason: string | undefined): void {
    if (this.closeSent || !this.connection) return;
    this.closeSent = true;
    // The read loop resolves null once the peer answers, and reports the close then.
    this.connection.close(code ?? 1000, reason ?? "").catch((error: unknown) => this.failed(error));
  }

  private finish(event: { code: number; reason: string; wasClean: boolean }): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.queue.length = 0;
    this.bufferedAmount = 0;
    this.bufferChanged();
    this.emit("close", { type: "close", ...event });
  }

  private bufferChanged(): void {
    for (const listener of [...this.bufferListeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[websocket] listener failed", messageOf(error));
      }
    }
  }

  private emit(event: SocketEvent, payload: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      try {
        listener(payload);
      } catch (error) {
        console.error("[websocket] listener failed", messageOf(error));
      }
    }
  }
}

function sizeOf(message: string | Uint8Array): number {
  return typeof message === "string" ? new TextEncoder().encode(message).byteLength : message.byteLength;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
