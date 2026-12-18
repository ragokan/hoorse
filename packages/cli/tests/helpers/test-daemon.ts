/** Isolated daemon launches on ephemeral ports, with owned process-tree cleanup. */

import { rm } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import type { ChildProcess } from "child_process";
import { readDaemonInstance } from "@hoorse/server/daemon-control";
import { ciCommand } from "hoorse-oc-plugin/test-utils/ci-registry";
import { daemonHome, spawnTestProcess, testDirectory } from "./cleanup.ts";
import { isProcessRunning, readDaemonStatus, waitFor } from "./process.ts";
import { assertSafeDaemonPort, assertSafeListenEnv } from "../../../../test-utils/ports";

export interface TestDaemonContext {
  /** Port the test daemon bound (never a production or dev default port) */
  port: number;
  wsUrl: string;
  hoorseHome: string;
  workDir: string;
  process: ChildProcess | null;
  stop: () => Promise<void>;
}

const TEST_DAEMON_HOST = "127.0.0.1";

const DEFAULT_OUTPUT_CAPTURE_LIMIT = 256 * 1024;
const TEST_OUTPUT_CAPTURE_LIMIT = Number.parseInt(
  process.env.HOORSE_TEST_OUTPUT_CAPTURE_BYTES ?? `${DEFAULT_OUTPUT_CAPTURE_LIMIT}`,
  10,
);

interface OutputCapture {
  value: string;
  truncated: boolean;
}

function createOutputCapture(): OutputCapture {
  return { value: "", truncated: false };
}

function appendOutputCapture(target: OutputCapture, chunk: Buffer): void {
  const next = target.value + chunk.toString();
  if (next.length <= TEST_OUTPUT_CAPTURE_LIMIT) {
    target.value = next;
    return;
  }
  target.truncated = true;
  target.value = next.slice(next.length - TEST_OUTPUT_CAPTURE_LIMIT);
}

function formatOutputCapture(target: OutputCapture): string {
  if (!target.truncated) {
    return target.value;
  }
  return `[truncated; showing last ${TEST_OUTPUT_CAPTURE_LIMIT} chars]\n${target.value}`;
}

function readNodeErrnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  return typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : undefined;
}

function signalProcessTree(pid: number, signal: NodeJS.Signals): boolean {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const code = readNodeErrnoCode(error);
    if (code === "ESRCH") {
      return false;
    }
  }

  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    const code = readNodeErrnoCode(error);
    if (code === "ESRCH") {
      return false;
    }
    throw error;
  }
}

async function terminateProcessTree(processRef: ChildProcess, timeoutMs: number): Promise<void> {
  const pid = processRef.pid;
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) {
    return;
  }
  if (processRef.exitCode !== null || processRef.signalCode !== null) {
    return;
  }

  signalProcessTree(pid, "SIGTERM");

  await new Promise<void>((resolve) => {
    const done = () => resolve();
    const onExit = () => {
      clearTimeout(timeoutId);
      done();
    };
    const timeoutId = setTimeout(() => {
      signalProcessTree(pid, "SIGKILL");
      processRef.removeListener("exit", onExit);
      done();
    }, timeoutMs);
    processRef.once("exit", onExit);
  });
}

/**
 * Environment for a daemon a test launches: an isolated home on an explicit port, with every
 * ambient HOORSE_* variable dropped. Throws for production and dev daemon ports, and for an
 * `extra` HOORSE_LISTEN override that names one.
 */
export function testDaemonEnv(
  hoorseHome: string,
  port: number,
  extra?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  assertSafeDaemonPort(port);
  assertSafeListenEnv(extra);
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("HOORSE_")),
    ),
    HOORSE_HOME: hoorseHome,
    XDG_CONFIG_HOME: join(hoorseHome, "xdg-config"),
    XDG_DATA_HOME: join(hoorseHome, "xdg-data"),
    XDG_STATE_HOME: join(hoorseHome, "xdg-state"),
    XDG_CACHE_HOME: join(hoorseHome, "xdg-cache"),
    HOORSE_LISTEN: `${TEST_DAEMON_HOST}:${port}`,
    // Force no TTY to prevent QR code output
    CI: "true",
    ...extra,
    HOME: hoorseHome,
  };
}

async function createTempDirs(): Promise<{ hoorseHome: string; workDir: string }> {
  const hoorseHome = await testDirectory("hoorse-e2e-home-");
  const workDir = await testDirectory("hoorse-e2e-work-");

  return { hoorseHome, workDir };
}

async function probeDaemonReady(
  port: number,
  hoorseHome: string,
  env?: NodeJS.ProcessEnv,
): Promise<boolean> {
  try {
    const { exitCode, stdout } = await runHoorseCli(
      {
        port,
        wsUrl: `ws://${TEST_DAEMON_HOST}:${port}`,
        hoorseHome,
        workDir: "",
        process: null,
        stop: async () => {},
      },
      ["daemon", "status", "--home", hoorseHome, "--json"],
      { env },
    );
    return exitCode === 0 && JSON.parse(stdout).connectedDaemon === "reachable";
  } catch {
    return false;
  }
}

/**
 * Waits for the daemon in `hoorseHome` to publish its bound endpoint, then for it to answer, and
 * returns the port it bound. The port comes from the daemon instance, so a daemon asked for port 0
 * is found wherever the OS put it.
 */
async function waitForDaemonReady(
  hoorseHome: string,
  timeout = 30000,
  env?: NodeJS.ProcessEnv,
): Promise<number> {
  const deadline = Date.now() + timeout;

  async function poll(): Promise<number> {
    const instance = await readDaemonInstance(hoorseHome);
    if (instance?.listen) {
      const port = Number(new URL(`http://${instance.listen}`).port);
      // Whatever chose this port (the OS, a persisted config), never touch a protected one.
      assertSafeDaemonPort(port);
      if (await probeDaemonReady(port, hoorseHome, env)) return port;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Daemon failed to publish a ready endpoint within ${timeout}ms`);
    }
    await Bun.sleep(100);
    return poll();
  }

  return poll();
}

/**
 * Runs the daemon's entry point (`daemon-process.ts`) for a home and port in a process group of its
 * own and waits until it reports running. `logs()` is the tail of what it has printed.
 */
export async function startDaemonProcess(hoorseHome: string, port: number) {
  const daemonProcess = spawnTestProcess(
    process.execPath,
    ["../server/src/server/daemon-process.ts"],
    {
      cwd: join(import.meta.dirname, "..", ".."),
      env: testDaemonEnv(hoorseHome, port),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let logs = "";
  for (const stream of [daemonProcess.stdout, daemonProcess.stderr])
    stream?.on("data", (chunk) => {
      logs = (logs + chunk.toString()).slice(-8000);
    });
  await waitFor(
    async () => {
      const status = await readDaemonStatus(hoorseHome);
      return (
        status.localDaemon === "running" && status.pid !== null && isProcessRunning(status.pid)
      );
    },
    120000,
    "daemon did not become running in time",
  );
  return { daemonProcess, logs: () => logs };
}

/** Runs `hoorse daemon run` in its own process group with an isolated home and listener. */
export async function startTestDaemon(options?: {
  port?: number;
  hoorseHome?: string;
  workDir?: string;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<TestDaemonContext> {
  // Port 0 lets the daemon allocate its own port, with no reserve/release gap another listener
  // could take. An explicit port, like a HOORSE_LISTEN override, is guarded.
  const requestedPort = options?.port ?? 0;
  // Refuse before creating temp dirs or processes.
  assertSafeDaemonPort(requestedPort);
  assertSafeListenEnv(options?.env);
  const { hoorseHome, workDir } =
    options?.hoorseHome && options?.workDir
      ? { hoorseHome: options.hoorseHome, workDir: options.workDir }
      : await createTempDirs();
  const timeout = options?.timeout ?? 30000;
  daemonHome(hoorseHome);

  const cliDir = join(import.meta.dirname, "..", "..");
  const cliSrcPath = join(cliDir, "src", "index.ts");

  // A group of its own. In CI it registers itself before it runs (ci-registry.ts), and the gate
  // stops it by that when a run is cut short.
  const [daemonFile, ...daemonArgs] = ciCommand([
    process.execPath,
    ...sourcePreload(cliDir),
    cliSrcPath,
    "daemon",
    "run",
  ]);
  const daemonProcess = spawnTestProcess(daemonFile!, daemonArgs, {
    env: testDaemonEnv(hoorseHome, requestedPort, options?.env),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stdout = createOutputCapture();
  const stderr = createOutputCapture();

  daemonProcess.stdout?.on("data", (data) => {
    appendOutputCapture(stdout, data);
  });

  daemonProcess.stderr?.on("data", (data) => {
    appendOutputCapture(stderr, data);
  });

  const cleanup = async () => {
    if (daemonProcess) {
      await terminateProcessTree(daemonProcess, 5000);
    }

    try {
      if (existsSync(hoorseHome)) {
        await rm(hoorseHome, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }

    try {
      if (existsSync(workDir)) {
        await rm(workDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
  };

  daemonProcess.on("error", (err) => {
    console.error("Daemon process error:", err);
  });

  daemonProcess.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      console.error(`Daemon process exited with code ${code}`);
      const stderrText = formatOutputCapture(stderr);
      if (stderrText) {
        console.error("Daemon stderr:", stderrText);
      }
    }
  });

  try {
    const port = await waitForDaemonReady(hoorseHome, timeout, options?.env);
    return {
      port,
      wsUrl: `ws://${TEST_DAEMON_HOST}:${port}`,
      hoorseHome,
      workDir,
      process: daemonProcess,
      stop: cleanup,
    };
  } catch (err) {
    await cleanup();
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to start test daemon: ${message}\nStdout: ${formatOutputCapture(stdout)}\nStderr: ${formatOutputCapture(stderr)}`,
      { cause: err },
    );
  }
}

/**
 * The CLI's source needs ArkType's precompiler wherever it starts: a working directory outside
 * packages/cli has no bunfig to load it, so it's passed as daemonLaunchCommand() passes it.
 */
function sourcePreload(cliDir: string): string[] {
  return ["--preload", join(cliDir, "..", "..", "scripts", "arktype-preload.ts")];
}

/** Runs a `hoorse` command in `ctx`'s home, with launches bound to the test port. */
export async function runHoorseCli(
  ctx: TestDaemonContext,
  args: string[],
  options?: {
    timeout?: number;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    /** Close the reading end of the CLI's stdout, as a launcher that discards output does. */
    closedStdout?: boolean;
  },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const timeout = options?.timeout ?? 60000;
  const cwd = options?.cwd ?? ctx.workDir;
  assertSafeDaemonPort(ctx.port);
  assertSafeListenEnv(options?.env);
  if (args[0] === "daemon") daemonHome(ctx.hoorseHome);

  const cliDir = join(import.meta.dirname, "..", "..");
  const cliSrcPath = join(cliDir, "src", "index.ts");

  return new Promise((resolve, reject) => {
    const [file, ...argv] = ciCommand([
      process.execPath,
      ...sourcePreload(cliDir),
      cliSrcPath,
      ...args,
    ]);
    const proc = spawnTestProcess(file!, argv, {
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !key.startsWith("HOORSE_")),
        ),
        HOORSE_HOME: ctx.hoorseHome,
        // A launching command (`start`, `restart`) in this home binds the test port, never the default.
        HOORSE_LISTEN: `${TEST_DAEMON_HOST}:${ctx.port}`,
        ...options?.env,
        HOME: ctx.hoorseHome,
      },
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdout = createOutputCapture();
    const stderr = createOutputCapture();

    if (options?.closedStdout) {
      proc.stdout?.destroy();
    }

    proc.stdout?.on("data", (data) => {
      appendOutputCapture(stdout, data);
    });

    proc.stderr?.on("data", (data) => {
      appendOutputCapture(stderr, data);
    });

    const timeoutId = setTimeout(() => {
      if (proc.pid) {
        signalProcessTree(proc.pid, "SIGKILL");
      }
      reject(new Error(`CLI command timed out after ${timeout}ms: hoorse ${args.join(" ")}`));
    }, timeout);

    proc.on("exit", (code) => {
      clearTimeout(timeoutId);
      resolve({
        exitCode: code ?? 1,
        stdout: formatOutputCapture(stdout),
        stderr: formatOutputCapture(stderr),
      });
    });

    proc.on("error", (err) => {
      clearTimeout(timeoutId);
      reject(err);
    });
  });
}
