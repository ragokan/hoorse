import { existsSync, mkdirSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { addRegistry, describe, guarded, reap } from "./ci-local-guard";
import { createOwnedTemp, removeOwnedTemp } from "./ci-owned-temp";
import { REGISTRY, registered } from "./ci-registry";

export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
export { SIGNALS } from "./ci-local-guard";

export function jobEnv(tmp: string, bun: string, cache?: string): Record<string, string> {
  const privateDir = (name: string) => {
    const path = join(tmp, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  // Bun's userInfo() derives the name from its startup environment, which CI strips.
  const id = Bun.spawnSync(["/usr/bin/id", "-un"], { env: {} });
  const user = id.stdout.toString().trim();
  if (id.exitCode !== 0 || !user) throw new Error("could not resolve the macOS login user");
  return {
    HOME: privateDir("home"),
    TMPDIR: privateDir("tmp"),
    XDG_CONFIG_HOME: privateDir("config"),
    XDG_DATA_HOME: privateDir("data"),
    XDG_STATE_HOME: privateDir("state"),
    XDG_CACHE_HOME: privateDir("cache"),
    XDG_RUNTIME_DIR: privateDir("runtime"),
    PATH: `${dirname(bun)}:${SYSTEM_PATH}`,
    USER: user,
    LOGNAME: user,
    LANG: "en_US.UTF-8",
    CI: "true",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    // A frozen install still writes Git checkouts. Keep parallel jobs off the same cache.
    BUN_INSTALL_CACHE_DIR: privateDir("bun-cache"),
    HOORSE_TEST_OPENCODE_CACHE: cache
      ? join(cache, "opencode-cache")
      : privateDir("opencode-cache"),
  };
}

export function privateTemp() {
  // Keep Unix socket paths short even when the macOS per-user TMPDIR is long.
  return createOwnedTemp({ parent: "/tmp", prefix: "oi-ci." });
}

export class JobRun {
  cpu = 0;
  current = "setup";
  readonly failed: string[] = [];
  readonly env: Record<string, string>;
  readonly #tmp = privateTemp();
  readonly #registry: string;
  #steps = 0;

  constructor(
    readonly tree: string,
    readonly bun: string,
    readonly log: number,
    readonly signal: AbortSignal,
    cache?: string,
    /** The run's join pipe: each step's guardian holds it until the step's group has stopped. */
    readonly joinFd?: number,
    /** The run's record (ci-local-guard.ts), where the job's processes register. */
    readonly record = "",
  ) {
    // Where guardians, steps and fixture launchers register what they start (ci-registry.ts).
    this.#registry = addRegistry(record, basename(this.#tmp.path));
    this.env = { ...jobEnv(this.#tmp.path, bun, cache), [REGISTRY]: this.#registry };
  }

  /** The job's private temp directory. */
  get tmp() {
    return this.#tmp.path;
  }

  /**
   * Stops what the job registered; someone else's process using its directories is reported.
   * Returns what is not confirmed gone, which the run's record keeps for hold() and the next run.
   */
  async reap() {
    const dirs = [realpathSync(this.#tmp.path), realpathSync(this.tree)];
    const o = { record: this.record, departed: true };
    const { left, strangers, clean } = await reap(() => registered(this.#registry), dirs, o);
    for (const stranger of strangers) this.write(`left running, not the job's: ${stranger}`);
    if (clean) return [];
    return left.length ? describe(left) : ["an unreadable registry"];
  }

  write(line: string) {
    writeSync(this.log, `${line}\n`);
  }

  async step(label: string, cmd: string[], env: Record<string, string> = {}): Promise<boolean> {
    if (this.signal.aborted) return false;
    this.current = label;
    this.write(`==> ${label}`);
    const started = performance.now();
    const receipt = join(this.#tmp.path, `time-${this.#steps++}`);
    // The guardian stops the step's group, descendants included, when the step ends, when the
    // job is aborted, and when this process dies.
    const child = guarded(["/usr/bin/time", "-p", "-o", receipt, ...cmd], {
      cwd: this.tree,
      env: { ...this.env, ...env },
      log: this.log,
      join: this.joinFd,
    });
    const stop = () => void child.stdin.end();
    this.signal.addEventListener("abort", stop, { once: true });
    let code: number;
    try {
      code = await child.exited;
    } finally {
      this.signal.removeEventListener("abort", stop);
    }
    const elapsed = (performance.now() - started) / 1000;
    if (existsSync(receipt)) {
      const usage = readFileSync(receipt, "utf8");
      for (const [, seconds] of usage.matchAll(/^(?:user|sys) ([\d.]+)/gm))
        this.cpu += Number(seconds);
    }
    const ok = code === 0 && !this.signal.aborted;
    this.write(`<== ${label}: ${ok ? "ok" : `exit ${code}`} (${elapsed.toFixed(2)} s)`);
    if (!ok && !this.signal.aborted) this.failed.push(label);
    return ok;
  }

  async testedOpenCode() {
    const receipt = join(this.#tmp.path, "opencode.env");
    if (
      !(await this.step("tested OpenCode", [
        this.bun,
        "--no-env-file",
        "test-utils/opencode-binary.ts",
        "--env-file",
        receipt,
      ]))
    )
      return false;
    for (const [, name, value] of readFileSync(receipt, "utf8").matchAll(
      /^(HOORSE_TEST_OPENCODE_(?:BIN|VERSION))=(.+)$/gm,
    )) {
      this.env[name!] = value!;
    }
    return true;
  }

  async tests(files: readonly string[]) {
    for (const file of files) {
      if (this.signal.aborted) break;
      await this.step(file, [this.bun, "--no-env-file", "test", "--isolate", `./${file}`]);
    }
  }

  close() {
    removeOwnedTemp(this.#tmp);
  }
}

/** Each job has at most one child step at a time. Workers bound total concurrency. */
export async function runSlots<T>(
  entries: readonly T[],
  count: number,
  run: (entry: T) => Promise<void>,
) {
  let next = 0;
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(entries.length, count) }, async () => {
      while (next < entries.length) await run(entries[next++]!);
    }),
  );
  for (const result of settled) if (result.status === "rejected") throw result.reason;
}
