import type { Fixture } from "./fixture-service.js";

interface FaultOptions {
  loseSSE?: boolean;
  beforeForward?: (
    pathname: string,
    signal: AbortSignal,
    request: Request,
  ) => Promise<void | Response>;
}

export function faultProxy(destination: Pick<Fixture, "url">, options: FaultOptions = {}) {
  let eventConnections = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const intercepted = await options.beforeForward?.(url.pathname, request.signal, request);
      if (intercepted instanceof Response) return intercepted;
      const isEvents = url.pathname.includes("/event");
      if (isEvents) eventConnections++;
      // fetch decodes compressed bodies; forwarding their encoding header would decode twice.
      const headers = new Headers(request.headers);
      headers.set("accept-encoding", "identity");
      const body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.arrayBuffer();
      let response: Response;
      try {
        response = await fetch(new URL(url.pathname + url.search, destination.url), {
          method: request.method,
          headers,
          body,
          signal: request.signal,
        });
      } catch {
        // A fixture may still be closing a request when its upstream stops.
        return new Response("Upstream unavailable", { status: 502 });
      }
      if (isEvents && options.loseSSE && response.body !== null) {
        const reader = response.body.getReader();
        const first = await reader.read();
        await reader.cancel();
        return new Response(first.value ?? new Uint8Array(), {
          status: response.status,
          headers: response.headers,
        });
      }
      return response;
    },
  });
  return {
    url: server.url.href,
    get eventConnections() {
      return eventConnections;
    },
    async close() {
      await server.stop(true);
    },
  };
}
