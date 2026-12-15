import { createServer } from "node:http";
import { once } from "node:events";

export interface RecordingProxy {
  /** `http://127.0.0.1:<port>`, for `HTTP_PROXY` and `HTTPS_PROXY`. */
  url: string;
  /** What the proxy was asked to reach, in order: CONNECT `host:port` pairs and plain-HTTP URLs. */
  tunnels: string[];
  stop(): Promise<void>;
}

/**
 * A forward proxy on loopback that records each request and refuses it with 502, so a test can see
 * which traffic the daemon sent through the environment proxy without anything leaving the machine.
 */
export async function startRecordingProxy(): Promise<RecordingProxy> {
  const tunnels: string[] = [];
  const server = createServer((request, response) => {
    tunnels.push(request.url!);
    response.writeHead(502).end();
  });
  server.on("connect", (request, socket) => {
    tunnels.push(request.url!);
    socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    tunnels,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
