// The login shell's attempts, over a recorded `execFile`: headless tests never run real processes. What only
// a real shell can answer is native/hoorse-local-daemon's `cargo test` (system.rs
// `the_login_shell_prints_its_environment_between_the_markers`: .zprofile's PATH both ways, .zshrc only with
// `-i`), and its deadline, signal and missing file are system.rs tests too.
//   nsh test -j 1 src/features/system/local-daemon/login-shell-env.test.ts
import { describe, expect, test } from "nsh/test";
import type { ExecFile, ExecOptions, ExecResult } from "./exec";
import type { ProcessEnv } from "./daemon-identity";
import { inheritLoginShellEnv, type LoginShellEnvDependencies } from "./login-shell-env";

const zsh = "/bin/zsh";
const basePath = "/usr/bin:/bin:/usr/sbin:/sbin";
const home = "/tmp/hoorse-login-shell-env-fake-home";
/** basePath after a failed login shell: the usual tool directories in front (login-shell-env.ts `fallbackPath`). */
const fallbackPath = `${home}/.local/bin:${home}/.bun/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:${basePath}`;

const createEnv = (overrides: ProcessEnv = {}): ProcessEnv => ({ HOME: home, SHELL: zsh, PATH: basePath, ...overrides });

const answer = (result: Partial<ExecResult>): ExecResult => ({
  stdout: "",
  stderr: "",
  exitCode: 0,
  signal: null,
  timedOut: false,
  maxBufferExceeded: false,
  spawnError: null,
  ...result,
});

/** What the command prints: `env` as `env -0` does, between the command's markers. */
function printed(command: string, env: ProcessEnv): string {
  const mark = /^printf '%s' '([0-9a-f]{12})'; \/usr\/bin\/env -0; printf '%s' '\1'$/.exec(command)?.[1];
  if (!mark) throw new Error(`no env markers in the shell command: ${command}`);
  return `${mark}${Object.entries(env).map(([key, value]) => `${key}=${value}\0`).join("")}${mark}`;
}

/**
 * Runs `inheritLoginShellEnv` over an `execFile` that records each call and answers with `respond`, on a clock
 * only `advance` moves; returns the calls and the warnings.
 */
async function inherit(
  env: ProcessEnv,
  respond: (command: string, attempt: number, advance: (ms: number) => void, timeoutMs: number) => Partial<ExecResult>,
  deps: Partial<LoginShellEnvDependencies> = {},
) {
  let clock = 1_000;
  const calls: { shell: string; flags: string[]; options: ExecOptions }[] = [];
  const warnings: string[] = [];
  const execFile: ExecFile = async (shell, args, options) => {
    calls.push({ shell, flags: args.slice(0, -1), options: options! });
    return answer(respond(args.at(-1)!, calls.length, (ms) => (clock += ms), options!.timeoutMs!));
  };
  const warn = console.warn;
  console.warn = (...values: unknown[]) => void warnings.push(values.join(" "));
  try {
    await inheritLoginShellEnv({ env, execFile, now: () => clock, ...deps });
  } finally {
    console.warn = warn;
  }
  return { calls, warnings, timeouts: calls.map((call) => call.options.timeoutMs) };
}

describe("login shell env", () => {
  test("applies the interactive shell's environment without retrying", async () => {
    const env = createEnv();
    const run = await inherit(env, (command) => ({ stdout: printed(command, { ...env, PATH: "/interactive/bin", MULTI: "one\ntwo=2" }) }));

    expect(env.PATH).toBe("/interactive/bin");
    expect(env.MULTI).toBe("one\ntwo=2");
    expect(run.calls.map((call) => call.flags)).toEqual([["-i", "-l", "-c"]]);
    expect(run.timeouts).toEqual([5_000]);
    expect(run.warnings).toEqual([]);
  });

  test("runs the shell with its environment and deadline, killed with SIGKILL", async () => {
    const env = createEnv({ HOORSE_NODE_ENV: "development", UNSET: undefined });
    const run = await inherit(env, (command) => ({ stdout: printed(command, { PATH: "/p" }) }));

    expect(run.calls[0]?.shell).toBe(zsh);
    expect(run.calls[0]?.options).toEqual({ env: { HOME: home, SHELL: zsh, PATH: basePath }, argv0: null, timeoutMs: 5_000, killSignal: "SIGKILL" });
    expect(env.HOORSE_NODE_ENV).toBe("development");
  });

  // Each of these prints an environment too: none of it may be taken.
  const failures: [string, Partial<ExecResult>, string][] = [
    ["a timeout", { timedOut: true, exitCode: null, signal: "SIGKILL" }, "no answer in 5000 ms"],
    ["a non-zero exit", { exitCode: 42, stderr: "dotfile broke" }, "dotfile broke"],
    ["a signal", { exitCode: null, signal: "SIGKILL" }, "Command failed"],
    ["a shell that does not start", { exitCode: null, spawnError: "ENOENT" }, "ENOENT"],
  ];
  for (const [name, failure, said] of failures) {
    test(`retries non-interactively after ${name}, taking nothing from the failed run`, async () => {
      const env = createEnv();
      const run = await inherit(env, (command, attempt) =>
        attempt === 1
          ? { ...failure, stdout: printed(command, { ...env, PATH: "/failed/bin", FAILED: "1" }) }
          : { stdout: printed(command, { ...env, PATH: "/login/bin" }) },
      );

      expect(env.PATH).toBe("/login/bin");
      expect(env.FAILED).toBeUndefined();
      expect(run.calls.map((call) => call.flags)).toEqual([["-i", "-l", "-c"], ["-l", "-c"]]);
      expect(run.warnings).toHaveLength(1);
      expect(run.warnings[0]).toContain("[login-shell-env] /bin/zsh -i -l -c failed:");
      expect(run.warnings[0]).toContain(said);
    });
  }

  test("falls back to the usual tool directories after both attempts fail", async () => {
    const env = createEnv();
    const run = await inherit(env, (_command, attempt, advance) => {
      advance(attempt === 1 ? 10 : 5);
      return attempt === 1 ? { stdout: "switched shells before the command\n" } : { exitCode: null, spawnError: "ENOENT" };
    });

    expect(env.PATH).toBe(fallbackPath);
    expect(run.timeouts).toEqual([5_000, 9_990]);
    expect(run.warnings).toHaveLength(2);
    expect(run.warnings[0]).toContain("no environment in the shell's output");
    expect(run.warnings[1]).toContain("-l -c failed:");
  });

  test("the fallback PATH adds only the directories the inherited one lacks", async () => {
    const inherited = `/opt/homebrew/bin:${home}/.bun/bin:${basePath}`;
    const env = createEnv({ PATH: inherited });
    await inherit(env, () => ({ exitCode: 1 }));

    expect(env.PATH).toBe(`${home}/.local/bin:/opt/homebrew/sbin:/usr/local/bin:${inherited}`);
  });

  test("a login shell that never answers costs at most 10 s, not 30", async () => {
    const run = await inherit(createEnv(), (_command, _attempt, advance, timeoutMs) => {
      // A shell stuck on a privacy prompt: each attempt runs to its whole budget, then is killed.
      advance(timeoutMs);
      return { timedOut: true, exitCode: null, signal: "SIGKILL" };
    });

    expect(run.timeouts).toEqual([5_000, 5_000]);
  });

  test("uses the configured timeout", async () => {
    const run = await inherit(createEnv({ HOORSE_SHELL_ENV_TIMEOUT_MS: "1234" }), () => ({ exitCode: 1 }));

    expect(run.timeouts).toEqual([617, 1_234]);
  });

  test("uses argv0 for the non-interactive tcsh login retry", async () => {
    const env = createEnv({ SHELL: "/bin/tcsh" });
    const run = await inherit(env, (command, attempt) => (attempt === 1 ? { stdout: "no marker\n" } : { stdout: printed(command, { ...env, PATH: "/tcsh/bin" }) }));

    expect(env.PATH).toBe("/tcsh/bin");
    expect(run.calls.map((call) => [call.flags, call.options.argv0])).toEqual([
      [["-ic"], null],
      [["-c"], "-tcsh"],
    ]);
  });

  test("a shell without its own flags (nu, xonsh) gets -i -l -c", async () => {
    for (const shell of ["/opt/homebrew/bin/nu", "/opt/homebrew/bin/xonsh"]) {
      const env = createEnv({ SHELL: shell });
      const run = await inherit(env, (command) => ({ stdout: printed(command, { ...env, PATH: "/login/bin" }) }));

      expect(env.PATH).toBe("/login/bin");
      expect(run.calls.map((call) => call.flags)).toEqual([["-i", "-l", "-c"]]);
    }
  });

  test("takes the account's shell when SHELL is unset, else zsh", async () => {
    const asked: string[] = [];
    for (const account of ["/opt/homebrew/bin/fish", "/bin/false", null]) {
      const run = await inherit(createEnv({ SHELL: undefined }), (command) => ({ stdout: printed(command, { PATH: "/x" }) }), { userShell: () => account });
      asked.push(run.calls[0]!.shell);
    }
    expect(asked).toEqual(["/opt/homebrew/bin/fish", zsh, zsh]);
  });

  test("returns while the login shell is pending and applies its environment after", async () => {
    const env = createEnv();
    let complete!: () => void;
    const pending = inheritLoginShellEnv({
      env,
      execFile: (_shell, args) => new Promise((resolve) => (complete = () => resolve(answer({ stdout: printed(args.at(-1)!, { PATH: "/resolved/bin" }) })))),
    });
    expect(env.PATH).toBe(basePath);
    await new Promise((resolve) => setTimeout(resolve, 0));
    complete();
    await pending;
    expect(env.PATH).toBe("/resolved/bin");
  });
});
