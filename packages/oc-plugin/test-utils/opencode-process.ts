import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { REGISTRY, ciCommand } from "../scripts/ci-registry";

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
  const owner = spawn(file!, args, {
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
      const channel = owner.stdio[3] as Readable;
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
      owner.once("error", reject);
    });
    return {
      pid,
      owner,
      stdout: owner.stdout!,
      stderr: owner.stderr!,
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

export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
    if (error instanceof Error && "code" in error && error.code === "EPERM") {
      const groups = spawnSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" });
      if (
        groups.status === 0 &&
        !groups.stdout.split("\n").some((row) => {
          const [group, state] = row.trim().split(/\s+/);
          return Number(group) === pid && state && !state.startsWith("Z");
        })
      )
        return;
    }
    throw error;
  }
}

function guard(launch: Launch, registry?: string) {
  // The runner owns only this lease pipe. It is never inherited by OpenCode or its tools.
  const [file, ...args] = ciCommand([launch.binary, ...launch.args], registry);
  const child = spawn(file!, args, {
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
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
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

if (import.meta.main) guard(JSON.parse(process.argv[2]!) as Launch, process.argv[3]);
