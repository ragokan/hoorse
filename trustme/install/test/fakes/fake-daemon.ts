// Fake Trustme daemon for checks tests: health/status on loopback, and 403 for everything on
// the tunnel's hostname.

export interface FakeDaemon {
  port: number;
  requests: Array<{ method: string; path: string; host: string | undefined }>;
  stop(): void;
}

export function startFakeDaemon(options: { hostname: string; password: string }): FakeDaemon {
  const requests: FakeDaemon["requests"] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request: Request): Response {
      const url = new URL(request.url);
      const host = request.headers.get("host") ?? undefined;
      requests.push({ method: request.method, path: url.pathname, host });
      const hostname = (host ?? "").replace(/:\d+$/, "").toLowerCase();
      if (hostname === options.hostname.toLowerCase()) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
      if (url.pathname === "/api/health")
        return Response.json({ status: "ok", timestamp: new Date().toISOString() });
      if (url.pathname === "/api/status") {
        if (request.headers.get("authorization") !== `Bearer ${options.password}`) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }
        return Response.json({
          status: "server_info",
          serverId: "server-fake",
          hostname: "fake",
          version: "0.1.0",
          listen: `127.0.0.1:${server.port}`,
        });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  return {
    port: server.port!,
    requests,
    stop() {
      // Teardown of a test fake: nothing waits for the listener to close.
      void server.stop(true);
    },
  };
}
