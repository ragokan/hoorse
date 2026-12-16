// The sealed widget frame for the app's web frames tests (`nsh test --target web`), whose dev server answers every
// path with its own page: `bun trustme/daemon/genui/dev-frame-server.ts` serves it at
// http://127.0.0.1:47390/genui/frame, the address those tests give the app (a test reads no environment variable
// its manifest does not grant). The daemon's own response, but embeddable by local pages on any port (the dev
// server's) rather than only by its own origin.
import { GENUI_FRAME_PATH, genuiFrameResponse } from "./frame";

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 47390,
  fetch(request) {
    if (new URL(request.url).pathname !== GENUI_FRAME_PATH)
      return new Response("Not found", { status: 404 });
    const response = genuiFrameResponse(request.method);
    const policy = response.headers.get("content-security-policy") ?? "";
    response.headers.set(
      "content-security-policy",
      policy.replace(
        "frame-ancestors 'self'",
        "frame-ancestors http://127.0.0.1:* http://localhost:*",
      ),
    );
    response.headers.delete("x-frame-options");
    return response;
  },
});
console.log(`http://127.0.0.1:${server.port}${GENUI_FRAME_PATH}`);
