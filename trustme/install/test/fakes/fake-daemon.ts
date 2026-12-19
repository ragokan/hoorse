// Fake Trustme daemon for checks tests: health/status on loopback, the tunnel hostname refuses
// plain routes with 403 and serves bootstrap.json and the web shell only with an Access JWT header.
import { readFileSync } from "node:fs";

export interface FakeDaemon {
  port: number;
  requests: Array<{ method: string; path: string; host: string | undefined }>;
  stop(): void;
}

export function startFakeDaemon(options: {
  hostname: string;
  password: string;
  jwt: string;
  webRoot: string;
  daemonVersion?: string;
}): FakeDaemon {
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
        const jwt = request.headers.get("cf-access-jwt-assertion");
        if (jwt !== options.jwt) {
          return Response.json({ error: "Forbidden" }, { status: 403 });
        }
        if (
          (request.method === "GET" || request.method === "HEAD") &&
          url.pathname === "/trustme/bootstrap.json"
        ) {
          return Response.json({
            serverId: "server-fake",
            e2eePublicKey: "fake-public-key",
            daemonVersion: options.daemonVersion ?? "0.1.0",
            me: { id: "alex", name: "Alex", seesAll: true },
          });
        }
        if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/") {
          try {
            return new Response(readFileSync(options.webRoot + "/index.html", "utf8"), {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            });
          } catch {
            // Missing shell is reported as 404 below.
            return new Response("missing shell", { status: 404 });
          }
        }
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
