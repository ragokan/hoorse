/** A Bun WebSocket client with the `terminate`, `pause` and `resume` calls its tests use. */
export type BunWebSocket = WebSocket & Bun.WebSocket;

interface BunWebSocketConstructor {
  new (url: string | URL, options?: Bun.WebSocketOptions): BunWebSocket;
  new (url: string | URL, protocols?: string | string[]): BunWebSocket;
}

// A project that loads lib.dom types the global `WebSocket` as the browser's, without Bun's
// options and calls.
function isBunWebSocketConstructor(
  candidate: typeof WebSocket,
): candidate is BunWebSocketConstructor & typeof WebSocket {
  return "terminate" in candidate.prototype;
}

function bunWebSocketConstructor(): BunWebSocketConstructor & typeof WebSocket {
  if (!isBunWebSocketConstructor(WebSocket)) {
    throw new Error("These tests need Bun's WebSocket client");
  }
  return WebSocket;
}

export const BunWebSocket = bunWebSocketConstructor();
