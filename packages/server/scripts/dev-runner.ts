import { fileURLToPath } from "url";
import { existsSync } from "node:fs";
import { DAEMON_RESTART_EXIT_CODE } from "../src/server/runtime.js";

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const daemonEntry = fileURLToPath(new URL("../src/server/daemon-process.ts", import.meta.url));
// ArkType's precompiler, whatever directory or flags this runner was started with.
const arktypePreload = fileURLToPath(
  new URL("../../../scripts/arktype-preload.ts", import.meta.url),
);
// A daemon that crashes after this long is restarted; one that crashes sooner failed to start.
const STABLE_RUN_MS = 10_000;
const CRASH_RESTART_DELAY_MS = 1_000;

// The inspector is opt-in: a fixed default port made parallel test daemons collide on it.
// `scripts/dev-daemon.sh` sets HOORSE_NODE_INSPECT for `bun run dev`.
function inspectArgs(): string[] {
  const inspect = process.env.HOORSE_NODE_INSPECT;
  if (!inspect || inspect === "0" || inspect === "false" || inspect === "off") return [];
  return [inspect];
}

const daemonArgs = [
  ...process.execArgv,
  "--preload",
  arktypePreload,
  ...inspectArgs(),
  daemonEntry,
  ...process.argv.slice(2),
];

let daemon: Bun.Subprocess<"inherit", "inherit", "inherit">;
let stopping = false;

function exitCodeForSignal(signal: NodeJS.Signals | number): number {
  return signal === "SIGINT" ? 130 : 1;
}

// The dev runner relaunches the daemon when it exits to restart, as launchd does for the installed
// service, and after a crash once it had been running.
function launch(): void {
  const startedAt = Date.now();
  const child = Bun.spawn([process.execPath, ...daemonArgs], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  daemon = child;
  void (async () => {
    await child.exited;
    const code = child.exitCode;
    const signal = child.signalCode;
    if (!stopping && code === DAEMON_RESTART_EXIT_CODE) {
      launch();
      return;
    }
    const crashed = code !== 0 && signal !== "SIGTERM" && signal !== "SIGINT";
    if (!stopping && crashed && Date.now() - startedAt >= STABLE_RUN_MS) {
      console.error(`[dev-runner] daemon exited (${signal ?? `code ${code}`}); restarting`);
      setTimeout(() => (stopping ? process.exit(1) : launch()), CRASH_RESTART_DELAY_MS);
      return;
    }
    process.exit(code ?? (signal ? exitCodeForSignal(signal) : 1));
  })();
}

// The daemon handles SIGINT/SIGTERM itself and needs time to drain. Keep the dev launcher alive
// until it finishes logging its shutdown.
function forwardSignal(signal: NodeJS.Signals): void {
  stopping = true;
  if (daemon.exitCode !== null || daemon.signalCode !== null || daemon.killed) return;
  daemon.kill(signal);
}

process.on("SIGINT", () => forwardSignal("SIGINT"));
process.on("SIGTERM", () => forwardSignal("SIGTERM"));
launch();
