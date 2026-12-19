// Fake coding OpenCode service (unchanged PID probe) for checks tests: GET /api/info with Basic auth.
//   bun fake-coding.ts --port N --ready FILE [--registration FILE] [--password P] [--version V]
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf("--" + name);
  return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};
const port = Number(flag("port", "0"));
const ready = flag("ready", "");
const registration = flag("registration", "");
const password = flag("password", "coding-password");
const version = flag("version", "2.6.1");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch(request: Request): Response {
    const url = new URL(request.url);
    const expected = "Basic " + Buffer.from("opencode:" + password).toString("base64");
    if (url.pathname === "/api/info" && request.headers.get("authorization") === expected) {
      return Response.json({
        version,
        pid: process.pid,
        hostname: "fake-coding",
        urls: [server.url.origin],
      });
    }
    return Response.json({ error: "unauthorized" }, { status: 401 });
  },
});
if (registration) {
  mkdirSync(dirname(registration), { recursive: true });
  writeFileSync(
    registration,
    JSON.stringify({
      id: "fake-coding",
      version,
      url: server.url.origin,
      pid: process.pid,
      password,
    }),
    { mode: 0o600 },
  );
  chmodSync(registration, 0o600);
}
if (ready) writeFileSync(ready, String(process.pid));
process.on("SIGTERM", () => {
  // The process exits on the next line: there is nothing to wait for.
  void server.stop(true);
  process.exit(0);
});
