import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TESTED_OPENCODE_VERSION } from "../opencode-version.js";

/**
 * This process's own OpenCode service as `ownService` discovers it: a registration under a private
 * `XDG_STATE_HOME` naming a local server that proves this process's identity on `/api/info` and
 * answers other requests with `answer`. Override `info` to simulate discovery and recheck failures.
 */
export async function fakeOwnService(
  answer: (request: Request) => Response | Promise<Response>,
  info = () => Response.json({ pid: process.pid, version: TESTED_OPENCODE_VERSION }),
) {
  const root = await mkdtemp(join(tmpdir(), "own-service-"));
  const previous = process.env.XDG_STATE_HOME;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => (new URL(request.url).pathname === "/api/info" ? info() : answer(request)),
  });
  await mkdir(join(root, "opencode"));
  await Bun.write(
    join(root, "opencode/service.json"),
    JSON.stringify({ pid: process.pid, url: server.url.href }),
  );
  process.env.XDG_STATE_HOME = root;
  return {
    server,
    async close() {
      await server.stop(true);
      if (previous === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = previous;
      await rm(root, { recursive: true, force: true });
    },
  };
}
