// Shared helpers for trustme/install scripts (run with Bun from the Hoorse checkout).
// No repo dependencies: node builtins and Bun APIs only, so the scripts run before bun install too.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Exit codes shared by every install script. */
export const EXIT_OK = 0;
export const EXIT_FAIL = 1;
export const EXIT_USAGE = 2;
/** Refused: the services are running, the checkout is dirty, or the live state is unexpected. */
export const EXIT_REFUSED = 3;

export const INSTANCE_LABEL = "com.ragokan.trustme-opencode";
export const DAEMON_LABEL = "com.ragokan.trustme-daemon";
export const INSTANCE_PORT = 49375;
export const DAEMON_PORT = 3739;
/** The host's live opencode-improved, under the login home (INTERFACES.md 3). */
export const LIVE_OC_PLUGIN = ["coding", "hoorse-live", "packages", "oc-plugin"];

export class UsageError extends Error {}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export function homeDir(): string {
  return process.env.HOME ?? homedir();
}

export function expandHome(path: string): string {
  if (path === "~") return homeDir();
  if (path.startsWith("~/")) return join(homeDir(), path.slice(2));
  return path;
}

export function uid(): number {
  return typeof process.getuid === "function" ? process.getuid() : 501;
}

/** Runs a command and returns its exit code and captured output; never throws on non-zero. */
export function run(cmd: string[], options: RunOptions = {}): RunResult {
  const result = Bun.spawnSync({
    cmd,
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode ?? (result.success ? 0 : 1),
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

export function requireSuccess(result: RunResult, what: string): RunResult {
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    throw new Error(`${what} failed (exit ${result.code})${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

/** Small long-option parser: `--name value`, `--name=value`, and boolean switches. */
export class Args {
  private readonly values = new Map<string, string>();
  private readonly switches = new Set<string>();
  readonly positionals: string[] = [];

  constructor(
    argv: string[],
    private readonly spec: { values?: readonly string[]; switches?: readonly string[] },
  ) {
    const switches = new Set(spec.switches ?? []);
    const values = new Set(spec.values ?? []);
    for (let index = 0; index < argv.length; index += 1) {
      const arg = argv[index]!;
      if (arg === "--") {
        this.positionals.push(...argv.slice(index + 1));
        break;
      }
      if (arg === "-h" || arg === "--help") {
        this.switches.add("help");
        continue;
      }
      if (!arg.startsWith("--")) {
        this.positionals.push(arg);
        continue;
      }
      const equals = arg.indexOf("=");
      const name = equals < 0 ? arg.slice(2) : arg.slice(2, equals);
      if (switches.has(name)) {
        if (equals >= 0) throw new UsageError(`--${name} takes no value`);
        this.switches.add(name);
        continue;
      }
      if (!values.has(name)) throw new UsageError(`unknown option --${name}`);
      const value = equals >= 0 ? arg.slice(equals + 1) : argv[++index];
      if (value === undefined) throw new UsageError(`--${name} needs a value`);
      this.values.set(name, value);
    }
  }

  has(name: string): boolean {
    return this.switches.has(name);
  }

  get(name: string, fallback?: string): string | undefined {
    return this.values.get(name) ?? fallback;
  }

  need(name: string): string {
    const value = this.values.get(name);
    if (value === undefined) throw new UsageError(`missing --${name}`);
    return value;
  }
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function writePrivateFile(path: string, content: string): void {
  ensurePrivateDir(dirname(path));
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function cacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME ?? homeDir();
  return env.HOORSE_CACHE_DIR ?? join(home, ".cache/hoorse");
}

/**
 * The directory name (and expected `bun --version`/`--revision` output) of the CI Bun a checkout pins in
 * scripts/bun-version.txt: the version itself, or for the canary channel the build recorded in the
 * checkout's scripts/bun-canary.json (the canary release tag moves, so the pin is its revision).
 */
export function ciBunId(version: string, checkout?: string): string | undefined {
  if (version !== "canary") return version || undefined;
  if (!checkout) return undefined;
  try {
    const pin = JSON.parse(readFileSync(join(checkout, "scripts/bun-canary.json"), "utf8")) as {
      revision?: unknown;
    };
    return typeof pin.revision === "string" && pin.revision ? pin.revision : undefined;
  } catch {
    return undefined;
  }
}

/** The CI Bun for a checkout's scripts/bun-version.txt, under ~/.cache/hoorse/tools. */
export function ciBun(
  version: string,
  env: NodeJS.ProcessEnv = process.env,
  checkout?: string,
): string | undefined {
  const id = ciBunId(version, checkout);
  if (!id) return undefined;
  const candidate = join(cacheRoot(env), "tools", `bun-${id}`, "bun");
  if (!existsSync(candidate)) return undefined;
  const result = run([candidate, version === "canary" ? "--revision" : "--version"], { env });
  return result.code === 0 && result.stdout.trim() === id ? candidate : undefined;
}

export function isRunning(label: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return run(["launchctl", "print", `gui/${uid()}/${label}`], { env }).code === 0;
}

export function bootout(label: string, env: NodeJS.ProcessEnv = process.env): void {
  requireSuccess(
    run(["launchctl", "bootout", `gui/${uid()}/${label}`], { env }),
    `launchctl bootout ${label}`,
  );
}

export function bootstrap(plist: string, env: NodeJS.ProcessEnv = process.env): void {
  requireSuccess(
    run(["launchctl", "bootstrap", `gui/${uid()}`, plist], { env }),
    `launchctl bootstrap ${plist}`,
  );
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil(
  check: () => boolean,
  timeoutMs: number,
  intervalMs = 200,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (check()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

export function log(line: string): void {
  console.log(line);
}

export function fail(line: string): void {
  console.error(line);
}

/** Prints a script's result: --json as one envelope, otherwise one line per result (dry-run prefixed). */
export function emitResult(
  result: { code: number; lines: string[] },
  options: { json: boolean; dryRun?: boolean },
): void {
  if (options.json) {
    log(
      JSON.stringify(
        { ok: result.code === EXIT_OK, code: result.code, lines: result.lines },
        null,
        2,
      ),
    );
    return;
  }
  for (const line of result.lines) {
    const prefix = options.dryRun && !line.startsWith("[dry-run]") ? "[dry-run] " : "";
    log(`${prefix}${line}`);
  }
}

/** Reads and parses a JSON file synchronously; undefined when missing or malformed. */
export function readJsonFile(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // A missing or unreadable file is reported by the caller's own check.
    return undefined;
  }
}
