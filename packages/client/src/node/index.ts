import { homedir } from "node:os";
import { parseHostTarget } from "@hoorse/protocol/host-target";
import { createWebSocketTransportFactory } from "../daemon-client-websocket-transport.js";
import type { DaemonTransportFactory, WebSocketLike } from "../daemon-client-transport-types.js";
import { DaemonClient, type DaemonClientConfig } from "../daemon-client.js";

export { parseHostTarget };

// Programs that compile this with lib DOM or Node 22 types get a WebSocket without Bun's options.
const BunWebSocket = WebSocket as unknown as new (
  url: string,
  options: Bun.WebSocketOptions,
) => WebSocketLike & Pick<WebSocket, "addEventListener" | "bufferedAmount">;

/** A factory for a daemon's own listen address (`parseHostTarget`); it owns one attempt. */
export function createHostTransportFactory(connection: string): DaemonTransportFactory {
  const target = parseHostTarget(connection);
  const socketPath = target.socketPath?.replace(/^~(?=\/)/, homedir());
  const factory = createWebSocketTransportFactory((url, socketOptions) => {
    const socket = new BunWebSocket(
      socketPath && url.startsWith("ws+unix:") ? `ws+unix://${socketPath}:/ws` : url,
      { protocols: socketOptions?.protocols, headers: socketOptions?.headers },
    );
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      let bytes: number;
      if (typeof data === "string") bytes = Buffer.byteLength(data);
      else if (data instanceof Blob) bytes = data.size;
      else bytes = data.byteLength;
      if (socket.bufferedAmount + bytes > 128 * 1024 * 1024) {
        throw Object.assign(new Error("Host socket buffer limit reached"), {
          code: "resource_limit",
        });
      }
      send(data);
    };
    return socket;
  });
  return (attemptOptions) => {
    const transport = factory({ ...attemptOptions, url: target.url });
    // A socket that errored is closed, so an attempt never sits open with nobody reading it.
    transport.onError(() => transport.close());
    return transport;
  };
}
export function createHostClient(
  connection: string,
  config: Omit<DaemonClientConfig, "url" | "transportFactory">,
): DaemonClient {
  return new DaemonClient({
    ...config,
    url: "ws://host-connector/ws",
    transportFactory: createHostTransportFactory(connection),
  });
}
