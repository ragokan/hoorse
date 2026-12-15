import type {
  DaemonTransportFactory,
  WebSocketFactory,
  WebSocketLike,
} from "./daemon-client-transport-types.js";
import { extractTransportMessage } from "./daemon-client-transport-utils.js";

type GlobalWebSocketConstructor = new (url: string, protocols?: string | string[]) => WebSocketLike;

function getGlobalWebSocket(): GlobalWebSocketConstructor {
  const globalWs = (globalThis as { WebSocket?: GlobalWebSocketConstructor }).WebSocket;
  if (!globalWs) {
    throw new Error("WebSocket is not available in this runtime");
  }
  return globalWs;
}

/**
 * The runtime's WebSocket. Bun sends headers, such as a route's Cloudflare Access token. A browser
 * cannot, and neither can NSH's global WebSocket, so a route with headers fails here rather than
 * meeting a silent 403. The phones dial such routes through `websocket.connect` instead
 * (packages/app/src/core/hosts/websocket.ts).
 */
export function defaultWebSocketFactory(
  url: string,
  options?: { headers?: Record<string, string>; protocols?: string[] },
): WebSocketLike {
  const globalWs = getGlobalWebSocket();
  const headers = options?.headers;
  if (headers && Object.keys(headers).length > 0) {
    if (typeof (globalThis as { Bun?: unknown }).Bun === "undefined")
      throw new Error("This runtime's WebSocket cannot send route headers");
    const BunWebSocket = globalWs as unknown as new (
      url: string,
      options: { headers: Record<string, string>; protocols?: string[] },
    ) => WebSocketLike;
    return new BunWebSocket(url, { headers, protocols: options?.protocols });
  }
  if (options?.protocols === undefined) {
    return new globalWs(url);
  }
  return new globalWs(url, options.protocols);
}

/**
 * A socket that tells when a write finished and the buffer shrank, and when it starts to close (the native
 * sockets, hosts/websocket.ts): a send waiting on its buffer is woken by that, where the browser's WebSocket,
 * with no such event, is polled.
 */
export interface BufferEventSocket extends WebSocketLike {
  onBufferedAmountChange?(listener: () => void): () => void;
}

const DRAINED_BYTES = 1024 * 1024;
export const WEBSOCKET_WRITE_STALL_TIMEOUT_MS = 20_000;
const DRAIN_SUSPEND_GAP_MS = 5_000;
// A socket with no event for its buffer is polled; one with it is woken by the event, and a slower check watches for a stall.
const DRAIN_POLL_MS = 10;
const DRAIN_WATCH_MS = 1_000;

export function createWebSocketTransportFactory(
  factory: WebSocketFactory,
  options: { drainWatchMs?: number } = {},
): DaemonTransportFactory {
  return ({ url, headers, protocols }) => {
    const ws = factory(url, { headers, protocols });
    if ("binaryType" in ws) {
      try {
        ws.binaryType = "arraybuffer";
      } catch {
        // no-op
      }
    }
    return {
      send: (data) => {
        if (typeof ws.readyState === "number" && ws.readyState !== 1) {
          throw new Error(`WebSocket not open (readyState=${ws.readyState})`);
        }
        ws.send(data);
        if ((ws.bufferedAmount ?? 0) <= DRAINED_BYTES) return;
        // The browser's WebSocket has no drain event, so it is polled; the native sockets (hosts/websocket.ts)
        // tell when a write finished. A stuck TCP path can leave readyState open for minutes, so shrinking
        // buffered output renews the no-progress deadline.
        return new Promise<void>((resolve, reject) => {
          let buffered = ws.bufferedAmount ?? 0;
          let progressedAt = Date.now();
          let tickedAt = progressedAt;
          let settled = false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          let unsubscribe: (() => void) | undefined;
          const finish = (settle: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            unsubscribe?.();
            settle();
          };
          const drain = () => {
            if (settled) return;
            if (ws.readyState !== 1) {
              finish(() => reject(new Error("WebSocket closed while draining")));
              return;
            }
            const remaining = ws.bufferedAmount ?? 0;
            if (remaining <= DRAINED_BYTES) {
              finish(resolve);
              return;
            }
            const now = Date.now();
            // Local sleep or a paused event loop is not evidence of a stalled peer.
            if (now - tickedAt >= DRAIN_SUSPEND_GAP_MS || remaining < buffered) progressedAt = now;
            tickedAt = now;
            buffered = remaining;
            if (now - progressedAt >= WEBSOCKET_WRITE_STALL_TIMEOUT_MS) {
              finish(() =>
                reject(
                  Object.assign(new Error("WebSocket write stopped making progress"), {
                    code: "transport_write_timeout",
                    dueAt: progressedAt + WEBSOCKET_WRITE_STALL_TIMEOUT_MS,
                  }),
                ),
              );
            }
          };
          unsubscribe = (ws as BufferEventSocket).onBufferedAmountChange?.(drain);
          const everyMs = unsubscribe ? (options.drainWatchMs ?? DRAIN_WATCH_MS) : DRAIN_POLL_MS;
          const watch = () => {
            drain();
            if (!settled) timer = setTimeout(watch, everyMs);
          };
          watch();
        });
      },
      close: (code, reason) => {
        // EventTarget adapters can emit an unhandled error when closing a pending handshake.
        if (ws.readyState === 0 && ws.addEventListener) {
          const removeError = bindWsHandler(ws, "error", () => {});
          // A socket that ignores close() until it has opened would finish an attempt cancelled
          // while connecting later and sit open with nobody to say hello (the source added this for
          // React Native on Android; NSH's sockets are not known to do it). If it opens anyway,
          // close it then. A socket that never opens after close() leaves this handler unused.
          const removeOpen = bindWsHandler(ws, "open", () => {
            removeOpen();
            try {
              closeSocket(ws, 1000, reason);
            } catch {
              // already closing
            }
          });
          const removeClose = bindWsHandler(ws, "close", () => {
            removeClose();
            removeError();
            removeOpen();
          });
        }
        closeSocket(ws, code, reason);
      },
      onOpen: (handler) => bindWsHandler(ws, "open", handler),
      onClose: (handler) => bindWsHandler(ws, "close", handler),
      onError: (handler) => bindWsHandler(ws, "error", handler),
      onMessage: (handler) => bindWsMessageHandler(ws, handler),
    };
  };
}

/**
 * A browser's `close()` accepts only 1000 and 3000-4999 and throws InvalidAccessError for any
 * other code before it looks at the socket, so a socket closed with the reconnect code 1001 would
 * stay as it was. Retry with 1000. A socket that accepts the code keeps it.
 */
function closeSocket(
  ws: WebSocketLike,
  code: number | undefined,
  reason: string | undefined,
): void {
  try {
    ws.close(code, reason);
  } catch (error) {
    if (code === undefined || code === 1000 || (code >= 3000 && code <= 4999)) throw error;
    ws.close(1000, reason);
  }
}

function bindWsMessageHandler(
  ws: WebSocketLike,
  handler: (data: unknown, isBinary: boolean) => void,
): () => void {
  const listener = (...args: unknown[]) => {
    const message = extractTransportMessage(
      args[0],
      typeof args[1] === "boolean" ? args[1] : undefined,
    );
    handler(message.data, message.isBinary);
  };
  return bindWsHandler(ws, "message", listener);
}

function bindWsHandler(
  ws: WebSocketLike,
  event: "open" | "close" | "error" | "message",
  handler: (...args: unknown[]) => void,
): () => void {
  if (typeof ws.addEventListener === "function") {
    ws.addEventListener(event, handler);
    return () => {
      if (typeof ws.removeEventListener === "function") {
        ws.removeEventListener(event, handler);
      }
    };
  }
  const prop = `on${event}`;
  const wsRecord = ws as unknown as Record<string, unknown>;
  const previous = wsRecord[prop];
  wsRecord[prop] = handler;
  return () => {
    if (wsRecord[prop] === handler) {
      wsRecord[prop] = previous ?? null;
    }
  };
}
