// Fake Cloudflare API for trustme/install/tunnel tests: the two configurations routes of a
// remotely managed tunnel, with bearer auth and a call log.
//   startFakeCloudflare({ accountId, tunnelId, token, config }) -> { url, calls, config(), setStatus }
import { isRecord } from "../../lib";

export interface FakeCloudflare {
  url: string;
  calls: Array<{ method: string; path: string; body?: unknown }>;
  config(): { ingress: Array<Record<string, unknown>>; [key: string]: unknown };
  setStatus(status: number): void;
  stop(): void;
}

export function startFakeCloudflare(options: {
  accountId: string;
  tunnelId: string;
  token: string;
  config: { ingress: Array<Record<string, unknown>>; [key: string]: unknown };
}): FakeCloudflare {
  const base = `/accounts/${options.accountId}/cfd_tunnel/${options.tunnelId}/configurations`;
  const calls: FakeCloudflare["calls"] = [];
  let config = structuredClone(options.config);
  let status = 200;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== base) {
        return Response.json(
          { success: false, errors: [{ message: "not found" }] },
          { status: 404 },
        );
      }
      if (request.headers.get("authorization") !== `Bearer ${options.token}`) {
        return Response.json(
          { success: false, errors: [{ message: "Invalid access token" }] },
          { status: 403 },
        );
      }
      if (status !== 200) {
        return Response.json(
          { success: false, errors: [{ message: `forced status ${status}` }] },
          { status },
        );
      }
      if (request.method === "GET") {
        calls.push({ method: "GET", path: url.pathname });
        return Response.json({
          success: true,
          result: {
            account_id: options.accountId,
            tunnel_id: options.tunnelId,
            source: "cloudflare",
            config,
          },
        });
      }
      if (request.method === "PUT") {
        const body: unknown = await request.json();
        calls.push({ method: "PUT", path: url.pathname, body });
        const sent = isRecord(body) && isRecord(body.config) ? structuredClone(body.config) : {};
        const ingress = sent.ingress;
        if (!Array.isArray(ingress)) {
          return Response.json(
            { success: false, errors: [{ message: "config.ingress required" }] },
            { status: 400 },
          );
        }
        config = { ...sent, ingress: ingress.filter(isRecord) };
        return Response.json({
          success: true,
          result: {
            account_id: options.accountId,
            tunnel_id: options.tunnelId,
            source: "cloudflare",
            config,
          },
        });
      }
      return Response.json(
        { success: false, errors: [{ message: "method not allowed" }] },
        { status: 405 },
      );
    },
  });
  return {
    url: server.url.origin,
    calls,
    config: () => structuredClone(config),
    setStatus(next) {
      status = next;
    },
    stop() {
      // Teardown of a test fake: nothing waits for the listener to close.
      void server.stop(true);
    },
  };
}
