import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { REGISTRY, ciCommand } from "./ci-registry";

export interface TestProcess {
  readonly pid: number;
  readonly owner: ChildProcess;
  readonly stdout: Readable;
  readonly stderr: Readable;
  stop(): Promise<void>;
}

interface Launch {
  binary: string;
  args: string[];
  stdio: boolean;
}

/** A separate pipe guardian survives even SIGKILL of the test runner or its process group. */
export async function spawnTestProcess(
  launch: Launch,
  options: { env: NodeJS.ProcessEnv; cwd: string },
): Promise<TestProcess> {
  // The guardian and the process each lead a group of their own. In CI each registers itself
  // before it runs (ci-registry.ts), and the gate stops them by that when a run is cut short.
  const registry = process.env[REGISTRY];
  const guardian = [process.execPath, fileURLToPath(import.meta.url), JSON.stringify(launch)];
  const [file, ...args] = ciCommand(registry ? [...guardian, registry] : guardian, registry);
  const owner = spawn(file, args, {
    ...options,
    detached: true,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  const closed = new Promise<void>((resolve, reject) => {
    owner.once("error", reject);
    owner.once("close", () => resolve());
  });
  // Also observe a spawn failure before the separate PID channel has opened.
  void closed.catch(() => undefined);
  try {
    const pid = await new Promise<number>((resolve, reject) => {
      owner.once("error", reject);
      const channel = owner.stdio[3];
      if (!channel) {
        owner.once("close", () =>
          reject(new Error("Test process exited before publishing its PID")),
        );
        return;
      }
      let output = "";
      channel.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        if (!output.includes("\n")) return;
        const publishedPID = Number(output.trim());
        if (Number.isSafeInteger(publishedPID) && publishedPID > 1) resolve(publishedPID);
        else reject(new Error("Invalid test process PID"));
      });
      channel.once("error", reject);
      channel.once("end", () => reject(new Error("Test process exited before publishing its PID")));
    });
    return {
      pid,
      owner,
      stdout: owner.stdout,
      stderr: owner.stderr,
      async stop() {
        owner.stdin?.end();
        await closed;
      },
    };
  } catch (error) {
    owner.stdin?.end();
    await closed;
    throw error;
  }
}

/** How long a group's last members get to finish exiting before an EPERM stands. */
const EXIT_GRACE_MS = 2000;

function groupIsLive(pid: number): boolean {
  const groups = spawnSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" });
  return (
    groups.status !== 0 ||
    groups.stdout.split("\n").some((row) => {
      const [group, state] = row.trim().split(/\s+/);
      return Number(group) === pid && state && !state.startsWith("Z");
    })
  );
}

export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  const deadline = Date.now() + EXIT_GRACE_MS;
  for (;;) {
    try {
      process.kill(-pid, signal);
      return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error)) throw error;
      if (error.code === "ESRCH") return;
      if (error.code !== "EPERM") throw error;
      // macOS answers EPERM for a group whose members are all exiting or zombies, and for a moment while its
      // last live member is still exiting: the group is gone once none of them is live, so wait that out.
      if (!groupIsLive(pid)) return;
      if (Date.now() >= deadline) throw error;
      Bun.sleepSync(25);
    }
  }
}

// The guardian's own death, SIGKILL or a crash, runs none of its handlers and left the process it
// guards (a test OpenCode, a browser) alive with launchd as its parent, for days. The guarded process
// therefore carries a watchdog in its own group: it kills the group once the guardian (`$1`) is gone,
// and after MAX_LIFETIME seconds whatever the guardian does.
const MAX_LIFETIME = 2 * 60 * 60;
const WATCHDOG = `g=$1; shift; (n=0; while kill -0 "$g" 2>/dev/null && [ $n -lt ${MAX_LIFETIME} ]; do sleep 1; n=$((n+1)); done; kill -KILL -- -$$ 2>/dev/null) & exec "$@"`;

function guard(launch: Launch, registry?: string) {
  // The runner owns only this lease pipe. It is never inherited by OpenCode or its tools.
  const [file, ...args] = ciCommand(
    ["/bin/sh", "-c", WATCHDOG, "watchdog", String(process.pid), launch.binary, ...launch.args],
    registry,
  );
  const child = spawn(file, args, {
    detached: true,
    stdio: ["pipe", "inherit", "inherit"],
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  const stop = () => {
    if (stopping || !child.pid) return;
    stopping = true;
    if (launch.stdio) child.stdin?.end();
    else signalGroup(child.pid, "SIGTERM");
    // Match the harness grace period; native shell groups have their own 3 s deadline.
    timer = setTimeout(() => {
      if (child.pid) signalGroup(child.pid, "SIGKILL");
    }, 10_000);
  };
  process.stdin.on("end", stop);
  process.stdin.resume();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, stop);
  process.on("exit", () => {
    if (child.pid) signalGroup(child.pid, "SIGKILL");
  });
  child.once("spawn", () => writeSync(3, `${child.pid}\n`));
  child.once("error", () => process.exit(1));
  child.once("exit", (code) => {
    clearTimeout(timer);
    process.exit(code ?? 1);
  });
}

if (import.meta.main) {
  const launch: Launch = JSON.parse(process.argv[2]);
  guard(launch, process.argv[3]);
}
