// The ardia command side: explicit-environment child processes, the save prompt's fixed failure
// messages, and the few system probes the browser lifecycle uses (lsappinfo, open).
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";

export const BUNDLE_ID = "com.ardia.browser";
export const NAMESPACE = "trustme";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const MAX_CLI_OUTPUT = 256 * 1024;

export type ArdiaReason =
  | "not_installed"
  | "no_control"
  | "start_failed"
  | "no_tab"
  | "call"
  | "ended";

const MESSAGES: Record<ArdiaReason, string> = {
  not_installed:
    "Ardia isn't installed on this Mac (or the ardia command is missing); ask the owner to install it.",
  no_control:
    "Ardia is open but doesn't let the ardia command control it; ask the owner to turn on its command control setting.",
  start_failed: "Ardia didn't start on this Mac. Try again in a minute.",
  no_tab: "The browser couldn't open a tab of your own, so nothing ran. Try again.",
  call: "The browser didn't answer. Try again.",
  ended: "This browser session has ended.",
};

export class ArdiaError extends Error {
  override readonly name = "ArdiaError";
  constructor(readonly reason: ArdiaReason) {
    super(MESSAGES[reason]);
  }

  get text(): string {
    return MESSAGES[this.reason];
  }
}

export interface ArdiaConfig {
  /** The ardia command; undefined when the host has none. */
  readonly binary: string | undefined;
  /** The owner's login home, passed to ardia children as HOME. */
  readonly home: string;
  readonly namespace: string;
  /** <root>/run/browser: each session's private folder, and cli/ for the lifecycle. */
  readonly runDir: string;
  readonly callTimeoutMs: number;
  readonly cliTimeoutMs: number;
}

export interface CliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** What an ardia child gets: never the Trustme instance's own environment. */
export const childEnv = (home: string, dir: string): Record<string, string> => ({
  HOME: home,
  PATH: SYSTEM_PATH,
  LANG: "en_US.UTF-8",
  ARDIA_TELEMETRY: "0",
  TMPDIR: dir,
  AGENT_BROWSER_SCREENSHOT_DIR: dir,
});

export async function spawnCollect(
  command: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: Record<string, string>;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<CliResult> {
  options.signal?.throwIfAborted();
  let child;
  try {
    child = Bun.spawn([...command], {
      cwd: options.cwd,
      env: options.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    throw new ArdiaError("not_installed");
  }
  let force: ReturnType<typeof setTimeout> | undefined;
  const kill = () => {
    if (force) return;
    child.kill("SIGTERM");
    force = setTimeout(() => child.kill("SIGKILL"), 250);
  };
  const timer = setTimeout(kill, options.timeoutMs);
  options.signal?.addEventListener("abort", kill, { once: true });
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return {
      code,
      stdout: stdout.slice(0, MAX_CLI_OUTPUT),
      stderr: stderr.slice(0, MAX_CLI_OUTPUT),
    };
  } finally {
    clearTimeout(timer);
    clearTimeout(force);
    options.signal?.removeEventListener("abort", kill);
  }
}

export async function runCli(
  config: ArdiaConfig,
  args: readonly string[],
  options: { readonly dir: string; readonly timeoutMs?: number; readonly signal?: AbortSignal },
): Promise<CliResult> {
  if (config.binary === undefined) throw new ArdiaError("not_installed");
  try {
    return await spawnCollect([config.binary, ...args], {
      cwd: options.dir,
      env: childEnv(config.home, options.dir),
      timeoutMs: options.timeoutMs ?? config.cliTimeoutMs,
      signal: options.signal,
    });
  } catch {
    throw new ArdiaError("not_installed");
  }
}

export const cliWorkdir = (config: ArdiaConfig) => join(config.runDir, "cli");

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Ardia answers the ardia command. */
export async function ardiaReachable(config: ArdiaConfig, signal?: AbortSignal): Promise<boolean> {
  if (config.binary === undefined) return false;
  const dir = cliWorkdir(config);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const result = await runCli(config, ["windows", "--json"], { dir, timeoutMs: 5_000, signal });
    return result.code === 0;
  } catch {
    return false;
  }
}

const systemEnv = (home: string): Record<string, string> => ({
  HOME: home,
  PATH: SYSTEM_PATH,
  LANG: "en_US.UTF-8",
});

const system = (home: string, command: readonly string[], timeoutMs = 5_000) =>
  spawnCollect(command, { cwd: "/", env: systemEnv(home), timeoutMs }).catch(() => null);

const PID = /\bpid"?\s*=\s*(\d+)/;

/** Ardia's pid from LaunchServices, never the process table. */
export async function ardiaRunningPid(config: ArdiaConfig): Promise<number | undefined> {
  const out = await system(config.home, [
    "/usr/bin/lsappinfo",
    "info",
    "-only",
    "pid",
    "-app",
    BUNDLE_ID,
  ]);
  const match = out?.code === 0 ? PID.exec(out.stdout) : null;
  return match ? Number(match[1]) : undefined;
}

/** Ask Ardia to quit cleanly (Chromium shuts down on SIGTERM). Only the pid we found. */
export function quitArdia(pid: number) {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Already gone.
  }
}

export async function startArdia(config: ArdiaConfig): Promise<boolean> {
  const started = await system(config.home, ["/usr/bin/open", "-g", "-b", BUNDLE_ID], 15_000);
  return started?.code === 0;
}

export async function closeAllArdia(config: ArdiaConfig, signal?: AbortSignal): Promise<void> {
  const dir = cliWorkdir(config);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await runCli(config, ["browse", "--namespace", config.namespace, "close", "--all"], {
      dir,
      timeoutMs: 10_000,
      signal,
    });
  } catch {
    // Ardia is not answering; nothing is left to close through it.
  }
}
