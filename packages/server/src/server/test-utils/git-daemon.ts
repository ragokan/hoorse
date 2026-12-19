import { afterAll, afterEach, beforeAll } from "bun:test";
import { rm } from "node:fs/promises";
import type { GitInboundRequest, GitOutboundMessage } from "@hoorse/protocol/git-messages";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { waitFor } from "../../../../../test-utils/bun.js";
import { createTestHoorseDaemon } from "./hoorse-daemon.js";
import { openSessionSocket } from "./websocket-client.js";

/** Git isolation: never read the user's config, never find a parent repository by accident. */
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Hoorse Test",
  GIT_AUTHOR_EMAIL: "hoorse-test@example.invalid",
  GIT_COMMITTER_NAME: "Hoorse Test",
  GIT_COMMITTER_EMAIL: "hoorse-test@example.invalid",
};
const CLEARED = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

/** Runs `git` in `cwd` under that isolation and returns its stdout. */
export async function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...GIT_ENV, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr}`);
  return stdout;
}

/**
 * For a test file that drives the daemon's git RPCs. The daemon's git children inherit this
 * process's environment, so it is isolated while the file runs and restored after. `roots` are
 * removed, and the sockets and daemons `connect` opened are closed, after each test.
 */
export function gitDaemonHarness() {
  const savedEnv: Record<string, string | undefined> = {};
  beforeAll(() => {
    for (const key of [...Object.keys(GIT_ENV), ...CLEARED]) savedEnv[key] = process.env[key];
    for (const key of CLEARED) delete process.env[key];
    Object.assign(process.env, GIT_ENV);
  });
  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const roots: string[] = [];
  const daemons: Awaited<ReturnType<typeof createTestHoorseDaemon>>[] = [];
  const sockets: Awaited<ReturnType<typeof openSessionSocket>>[] = [];
  afterEach(async () => {
    for (const socket of sockets.splice(0)) await socket.close().catch(() => {});
    for (const daemon of daemons.splice(0)) await daemon.close().catch(() => {});
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  return {
    roots,
    /** Starts a daemon and opens the socket `ask` uses, which is also returned. */
    connect: async (
      permissions: Parameters<typeof openSessionSocket>[2] = ["files.read", "files.write"],
    ) => {
      const daemon = await createTestHoorseDaemon();
      daemons.push(daemon);
      const socket = await openSessionSocket(daemon.port, crypto.randomUUID(), permissions);
      sockets.push(socket);
      return socket;
    },
    ask: async <T extends GitOutboundMessage>(request: GitInboundRequest): Promise<T> => {
      const socket = sockets[sockets.length - 1];
      socket.send(request);
      const responseType = request.type.replace(/\.request$/, ".response");
      const isResponse = (message: SessionOutboundMessage): message is T =>
        message.type === responseType &&
        "requestId" in message.payload &&
        message.payload.requestId === request.requestId;
      const find = () => socket.messages.find(isResponse);
      await waitFor(
        () => {
          if (!find()) throw new Error(`Waiting for ${responseType} ${request.requestId}`);
        },
        { timeout: 30_000 },
      );
      const response = find();
      if (!response) throw new Error(`Missing ${responseType} ${request.requestId}`);
      return response;
    },
  };
}
