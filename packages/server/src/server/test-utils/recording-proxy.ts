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
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      tunnels.push(request.url);
      return new Response(null, { status: 502 });
    },
  });
  if (server.port === undefined) throw new Error("Missing address");
  return {
    url: `http://127.0.0.1:${server.port}`,
    tunnels,
    stop: () => server.stop(true),
  };
}
