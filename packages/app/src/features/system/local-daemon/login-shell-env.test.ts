// The "login shell env retry behavior" and pending-shell tests, over a recorded `runShell`. The command
// prints `env -0` between its markers
// (login-shell-env.ts says why), so the answers here are NUL-separated entries, not JSON.
//
// Real-zsh cases (`describeIfZsh`) run here over
// what the nshm's `execFile` answers for each: headless tests never run real processes. Not ported:
// "applies PATH from the user's login shell" and "loads the user's zshrc", which only the real shell can
// answer: native/hoorse-local-daemon's `cargo test` runs this command under the real /bin/zsh with a HOME
// of its own (system.rs `the_login_shell_prints_its_environment_between_the_markers`: .zprofile's PATH
// both ways, .zshrc only with `-i`).
//   nsh test -j 1 src/features/system/local-daemon/login-shell-env.test.ts
import { describe, expect, test } from "nsh/test";
import type { ExecResult } from "./exec";
import type { ProcessEnv } from "./daemon-identity";
import {
  inheritLoginShellEnv,
  runShellWith,
  type LoginShellEnvLogger,
  type RunShell,
  type ShellRunOutcome,
  type ShellRunResult,
} from "./login-shell-env";

const zsh = "/bin/zsh";
const basePath = "/usr/bin:/bin:/usr/sbin:/sbin";
const fakeHome = "/tmp/hoorse-login-shell-env-fake-home";
/** basePath after a failed login shell: the usual tool directories in front (login-shell-env.ts `fallbackPath`). */
const fallbackPath = `${fakeHome}/.local/bin:${fakeHome}/.bun/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:${basePath}`;

interface TestClock {
  advance: (ms: number) => void;
  now: () => number;
}

interface RecordedLog {
  message: string;
  fields: Record<string, unknown>;
}

interface RecordedSpawn {
  argv0: string | undefined;
  shell: string;
  args: string[];
  timeoutMs: number | undefined;
}

class RecordingLoginShellLogger implements LoginShellEnvLogger {
  readonly infos: RecordedLog[] = [];
  readonly warnings: RecordedLog[] = [];

  info(message: string, fields: Record<string, unknown>): void {
    this.infos.push({ message, fields });
  }

  warn(message: string, fields: Record<string, unknown>): void {
    this.warnings.push({ message, fields });
  }
}

function createEnv(home: string): ProcessEnv {
  return {
    HOME: home,
    USER: "hoorse-test",
    LOGNAME: "hoorse-test",
    SHELL: zsh,
    PATH: basePath,
  };
}

function createTestClock(): TestClock {
  let currentMs = 1_000;
  return {
    advance: (ms: number) => {
      currentMs += ms;
    },
    now: () => currentMs,
  };
}

const exitedZero: ShellRunOutcome = { kind: "exited", exitCode: 0 };

function shellResult(stdout: string, outcome: ShellRunOutcome = exitedZero): ShellRunResult {
  return { stdout, stderr: "", outcome };
}

/** What `env -0` prints for `env`. */
function envEntries(env: ProcessEnv): string {
  return Object.entries(env)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}\0`)
    .join("");
}

function successResult(shellCommand: string, env: ProcessEnv): ShellRunResult {
  const marker = markerFromShellCommand(shellCommand);
  return shellResult(`${marker}${envEntries(env)}${marker}`);
}

function shellArgsFromRecordedCall(call: RecordedSpawn | undefined): string[] {
  if (!call) return [];
  return call.args.slice(0, -1);
}

/** A `runShell` that records each call and answers with `respond(call, attempt)`. */
function recordingShell(respond: (call: RecordedSpawn, attempt: number) => ShellRunResult) {
  const calls: RecordedSpawn[] = [];
  const runShell: RunShell = async (shell, args, options) => {
    const call: RecordedSpawn = {
      argv0: options?.argv0,
      shell: String(shell),
      args: Array.isArray(args) ? args.map(String) : [],
      timeoutMs: options?.timeout,
    };
    calls.push(call);
    return respond(call, calls.length);
  };
  return { calls, runShell };
}

function commandOf(call: RecordedSpawn): string {
  return String(call.args.at(-1));
}

function markerFromShellCommand(shellCommand: string): string {
  const match = /printf '%s' '([0-9a-f]{12})'; \/usr\/bin\/env -0; printf '%s' '\1'/.exec(shellCommand);
  if (!match?.[1]) throw new Error(`missing env marker in shell command: ${shellCommand}`);
  return match[1];
}

function expectNoRawStdout(fields: Record<string, unknown>): void {
  expect("stdout" in fields).toBe(false);
}

describe("login shell env retry behavior", () => {
  test("applies the interactive env without retrying", async () => {
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    const clock = createTestClock();
    const interactivePath = "/interactive/bin:/usr/bin:/bin";
    const { calls, runShell } = recordingShell((call) => {
      clock.advance(5);
      return successResult(commandOf(call), { ...env, PATH: interactivePath });
    });

    await inheritLoginShellEnv({ env, logger, now: clock.now, runShell });

    expect(env.PATH).toBe(interactivePath);
    expect(calls).toHaveLength(1);
    expect(shellArgsFromRecordedCall(calls[0])).toEqual(["-i", "-l", "-c"]);
    expect(calls[0]?.timeoutMs).toBe(5_000);
    expect(logger.infos.map((entry) => entry.message)).toEqual([
      "[login-shell-env] start",
      "[login-shell-env] attempt applied",
      "[login-shell-env] applied",
    ]);
    expect(logger.infos[1]?.fields).toMatchObject({
      attemptKind: "interactive",
      shellArgs: ["-i", "-l", "-c"],
      reason: "success",
      timeoutMs: 5_000,
    });
    expect(logger.infos[2]?.fields).toMatchObject({
      attemptKind: "interactive",
      durationMs: 5,
      timeoutMs: 10_000,
      beforePath: basePath,
      afterPath: interactivePath,
      pathChanged: true,
    });
    expect(logger.warnings).toEqual([]);
  });

  test("retries non-interactively after an interactive timeout", async () => {
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    const clock = createTestClock();
    const nonInteractivePath = "/login/bin:/usr/bin:/bin";
    const timeoutError = Object.assign(new Error("runShell ETIMEDOUT"), {
      code: "ETIMEDOUT",
    });
    let timedOutStdout = "";
    const { calls, runShell } = recordingShell((call, attempt) => {
      if (attempt === 1) {
        const marker = markerFromShellCommand(commandOf(call));
        timedOutStdout = `${marker}${envEntries({ ...env, PATH: "/timed-out/bin" })}${marker}`;
        clock.advance(5_000);
        return shellResult(timedOutStdout, {
          kind: "timed-out",
          signal: "SIGTERM",
          error: timeoutError,
        });
      }

      clock.advance(3);
      return successResult(commandOf(call), { ...env, PATH: nonInteractivePath });
    });

    await inheritLoginShellEnv({ env, logger, now: clock.now, runShell });

    expect(env.PATH).toBe(nonInteractivePath);
    expect(calls).toHaveLength(2);
    expect(shellArgsFromRecordedCall(calls[0])).toEqual(["-i", "-l", "-c"]);
    expect(shellArgsFromRecordedCall(calls[1])).toEqual(["-l", "-c"]);
    expect(calls[0]?.timeoutMs).toBe(5_000);
    expect(calls[1]?.timeoutMs).toBe(5_000);
    expect(logger.warnings).toHaveLength(1);
    expect(logger.warnings[0]?.message).toBe("[login-shell-env] attempt failed; retrying");
    expect(logger.warnings[0]?.fields).toMatchObject({
      reason: "timeout",
      attemptKind: "interactive",
      shellArgs: ["-i", "-l", "-c"],
      status: null,
      signal: "SIGTERM",
      stdoutLength: timedOutStdout.length,
      markerFound: true,
      errorCode: "ETIMEDOUT",
      durationMs: 5_000,
      timeoutMs: 5_000,
    });
    expect(logger.infos[1]?.fields).toMatchObject({
      attemptKind: "non-interactive",
      shellArgs: ["-l", "-c"],
      reason: "success",
      durationMs: 3,
      timeoutMs: 5_000,
    });
    expect(logger.infos[2]?.fields).toMatchObject({
      attemptKind: "non-interactive",
      durationMs: 5_003,
      timeoutMs: 10_000,
      beforePath: basePath,
      afterPath: nonInteractivePath,
      pathChanged: true,
    });
    expectNoRawStdout(logger.warnings[0]?.fields ?? {});
  });

  test("retries non-interactively when the interactive marker is missing", async () => {
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    const clock = createTestClock();
    const nonInteractivePath = "/profile/bin:/usr/bin:/bin";
    const missingMarkerStdout = "switched shells before command\n";
    const { calls, runShell } = recordingShell((call, attempt) => {
      if (attempt === 1) {
        clock.advance(25);
        return shellResult(missingMarkerStdout);
      }

      clock.advance(2);
      return successResult(commandOf(call), { ...env, PATH: nonInteractivePath });
    });

    await inheritLoginShellEnv({ env, logger, now: clock.now, runShell });

    expect(env.PATH).toBe(nonInteractivePath);
    expect(calls).toHaveLength(2);
    expect(shellArgsFromRecordedCall(calls[0])).toEqual(["-i", "-l", "-c"]);
    expect(shellArgsFromRecordedCall(calls[1])).toEqual(["-l", "-c"]);
    expect(calls[0]?.timeoutMs).toBe(5_000);
    expect(calls[1]?.timeoutMs).toBe(9_975);
    expect(logger.warnings).toHaveLength(1);
    expect(logger.warnings[0]?.message).toBe("[login-shell-env] attempt failed; retrying");
    expect(logger.warnings[0]?.fields).toMatchObject({
      reason: "marker-missing",
      attemptKind: "interactive",
      shellArgs: ["-i", "-l", "-c"],
      status: 0,
      signal: null,
      stdoutLength: missingMarkerStdout.length,
      markerFound: false,
      durationMs: 25,
      timeoutMs: 5_000,
    });
    expect(logger.infos[1]?.fields).toMatchObject({
      attemptKind: "non-interactive",
      reason: "success",
      durationMs: 2,
      timeoutMs: 9_975,
    });
    expectNoRawStdout(logger.warnings[0]?.fields ?? {});
  });

  test("falls back to the usual tool directories after both attempts fail", async () => {
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    const clock = createTestClock();
    const spawnError = Object.assign(new Error("runShell ENOENT"), {
      code: "ENOENT",
    });
    const { calls, runShell } = recordingShell((_call, attempt) => {
      if (attempt === 1) {
        clock.advance(10);
        return shellResult("no marker\n");
      }

      clock.advance(5);
      return shellResult("", { kind: "spawn-failed", error: spawnError });
    });

    await inheritLoginShellEnv({ env, logger, now: clock.now, runShell });

    expect(env.PATH).toBe(fallbackPath);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.timeoutMs).toBe(5_000);
    expect(calls[1]?.timeoutMs).toBe(9_990);
    expect(logger.infos.map((entry) => entry.message)).toEqual(["[login-shell-env] start"]);
    expect(logger.warnings.map((entry) => entry.message)).toEqual([
      "[login-shell-env] attempt failed; retrying",
      "[login-shell-env] attempt failed",
      "[login-shell-env] failed; using the fallback PATH",
    ]);
    expect(logger.warnings[0]?.fields).toMatchObject({
      reason: "marker-missing",
      attemptKind: "interactive",
      shellArgs: ["-i", "-l", "-c"],
      durationMs: 10,
      timeoutMs: 5_000,
    });
    expect(logger.warnings[1]?.fields).toMatchObject({
      reason: "spawn-error",
      attemptKind: "non-interactive",
      shellArgs: ["-l", "-c"],
      durationMs: 5,
      errorCode: "ENOENT",
      timeoutMs: 9_990,
    });
    expect(logger.warnings[2]?.fields).toMatchObject({
      reason: "spawn-error",
      attemptKind: "non-interactive",
      shellArgs: ["-l", "-c"],
      errorCode: "ENOENT",
      durationMs: 15,
      timeoutMs: 10_000,
      beforePath: basePath,
      afterPath: fallbackPath,
      pathChanged: true,
    });
    expectNoRawStdout(logger.warnings[2]?.fields ?? {});
  });

  test("a login shell that never answers costs at most 10 s, not 30", async () => {
    const env = createEnv(fakeHome);
    const clock = createTestClock();
    const { calls, runShell } = recordingShell(() => {
      // A shell stuck on a privacy prompt: each attempt runs to its whole budget, then is killed.
      clock.advance(calls.at(-1)?.timeoutMs ?? 0);
      return shellResult("", { kind: "timed-out", signal: "SIGKILL", error: new Error("ETIMEDOUT") });
    });

    await inheritLoginShellEnv({ env, logger: new RecordingLoginShellLogger(), now: clock.now, runShell });

    expect(calls.map((call) => call.timeoutMs)).toEqual([5_000, 5_000]);
  });

  test("keeps tools findable when the login shell fails: a fallback PATH in front of the inherited one", async () => {
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    const { runShell } = recordingShell(() => shellResult("", { kind: "timed-out", signal: "SIGKILL", error: new Error("ETIMEDOUT") }));

    await inheritLoginShellEnv({ env, logger, runShell });

    expect(env.PATH).toBe(fallbackPath);
    expect(logger.warnings.at(-1)?.message).toBe("[login-shell-env] failed; using the fallback PATH");
    expect(logger.warnings.at(-1)?.fields).toMatchObject({ beforePath: basePath, pathChanged: true });
  });

  test("the fallback PATH adds only the directories the inherited one lacks", async () => {
    const inherited = `/opt/homebrew/bin:${fakeHome}/.bun/bin:${basePath}`;
    const env: ProcessEnv = { ...createEnv(fakeHome), PATH: inherited };
    const { runShell } = recordingShell(() => shellResult("", { kind: "spawn-failed", error: new Error("ENOENT") }));

    await inheritLoginShellEnv({ env, logger: new RecordingLoginShellLogger(), runShell });

    expect(env.PATH).toBe(`${fakeHome}/.local/bin:/opt/homebrew/sbin:/usr/local/bin:${inherited}`);
  });

  test("uses the configured shell env timeout", async () => {
    const env: ProcessEnv = {
      ...createEnv(fakeHome),
      HOORSE_SHELL_ENV_TIMEOUT_MS: "1234",
    };
    const logger = new RecordingLoginShellLogger();
    const clock = createTestClock();
    const configuredPath = "/configured/bin:/usr/bin:/bin";
    const { calls, runShell } = recordingShell((call) => {
      clock.advance(4);
      return successResult(commandOf(call), { ...env, PATH: configuredPath });
    });

    await inheritLoginShellEnv({ env, logger, now: clock.now, runShell });

    expect(env.PATH).toBe(configuredPath);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.timeoutMs).toBe(617);
    expect(logger.infos[0]?.fields).toMatchObject({
      timeoutMs: 1234,
    });
    expect(logger.infos[1]?.fields).toMatchObject({
      timeoutMs: 617,
    });
    expect(logger.infos[2]?.fields).toMatchObject({
      durationMs: 4,
      timeoutMs: 1234,
    });
  });

  test("uses argv0 for the non-interactive tcsh login retry", async () => {
    const env: ProcessEnv = {
      ...createEnv(fakeHome),
      SHELL: "/bin/tcsh",
    };
    const logger = new RecordingLoginShellLogger();
    const clock = createTestClock();
    const nonInteractivePath = "/tcsh/login/bin:/usr/bin:/bin";
    const { calls, runShell } = recordingShell((call, attempt) => {
      if (attempt === 1) {
        clock.advance(8);
        return shellResult("no marker\n");
      }

      clock.advance(2);
      return successResult(commandOf(call), { ...env, PATH: nonInteractivePath });
    });

    await inheritLoginShellEnv({ env, logger, now: clock.now, runShell });

    expect(env.PATH).toBe(nonInteractivePath);
    expect(calls).toHaveLength(2);
    expect(shellArgsFromRecordedCall(calls[0])).toEqual(["-ic"]);
    expect(calls[0]?.argv0).toBeUndefined();
    expect(shellArgsFromRecordedCall(calls[1])).toEqual(["-c"]);
    expect(calls[1]?.argv0).toBe("-tcsh");
    expect(calls[1]?.timeoutMs).toBe(9_992);
    expect(logger.warnings[0]?.fields).toMatchObject({
      attemptKind: "interactive",
      shellArgs: ["-ic"],
      reason: "marker-missing",
      timeoutMs: 5_000,
    });
    expect(logger.infos[1]?.fields).toMatchObject({
      attemptKind: "non-interactive",
      argv0: "-tcsh",
      shellArgs: ["-c"],
      reason: "success",
      timeoutMs: 9_992,
    });
  });

  test("a shell without its own command (nu, xonsh) runs the common one with -i -l -c", async () => {
    for (const shell of ["/opt/homebrew/bin/nu", "/opt/homebrew/bin/xonsh"]) {
      const env: ProcessEnv = { ...createEnv(fakeHome), SHELL: shell };
      const { calls, runShell } = recordingShell((call) => successResult(commandOf(call), { ...env, PATH: "/login/bin:/usr/bin" }));

      await inheritLoginShellEnv({ env, logger: new RecordingLoginShellLogger(), runShell });

      expect(env.PATH).toBe("/login/bin:/usr/bin");
      expect(shellArgsFromRecordedCall(calls[0])).toEqual(["-i", "-l", "-c"]);
      expect(commandOf(calls[0]!)).toMatch(/^printf '%s' '.+'; \/usr\/bin\/env -0; printf '%s' '.+'$/);
    }
  });

  test("takes the account's shell when SHELL is unset, else zsh", async () => {
    const asked: string[] = [];
    const runShell: RunShell = async (shell, args) => {
      asked.push(shell);
      return successResult(String(args.at(-1)), { PATH: "/x" });
    };
    const { SHELL: _shell, ...withoutShell } = createEnv(fakeHome);
    await inheritLoginShellEnv({ env: { ...withoutShell }, logger: new RecordingLoginShellLogger(), runShell, userInfo: () => ({ shell: "/opt/homebrew/bin/fish" }) });
    await inheritLoginShellEnv({ env: { ...withoutShell }, logger: new RecordingLoginShellLogger(), runShell, userInfo: () => ({ shell: "/bin/false" }) });
    await inheritLoginShellEnv({ env: { ...withoutShell }, logger: new RecordingLoginShellLogger(), runShell, userInfo: () => ({ shell: null }) });
    expect(asked).toEqual(["/opt/homebrew/bin/fish", "/bin/zsh", "/bin/zsh"]);
  });

  test("keeps a value with newlines and equals signs whole", async () => {
    const env = createEnv(fakeHome);
    const { runShell } = recordingShell((call) =>
      successResult(commandOf(call), { ...env, PATH: "/p", MULTI: "one\ntwo=2" }),
    );
    await inheritLoginShellEnv({ env, logger: new RecordingLoginShellLogger(), runShell });
    expect(env.MULTI).toBe("one\ntwo=2");
  });
});

test("returns while the login shell is pending and applies its env after completion", async () => {
  const env = createEnv(fakeHome);
  let complete!: (result: ShellRunResult) => void;
  let command = "";
  const pending = inheritLoginShellEnv({
    env,
    logger: new RecordingLoginShellLogger(),
    runShell: async (_shell, args) => {
      command = String(args.at(-1));
      return new Promise((resolve) => {
        complete = resolve;
      });
    },
  });
  expect(pending instanceof Promise).toBe(true);
  expect(env.PATH).toBe(basePath);
  await new Promise((resolve) => setTimeout(resolve, 0));
  complete(successResult(command, { ...env, PATH: "/resolved/bin" }));
  await pending;
  expect(env.PATH).toBe("/resolved/bin");
});

const answer = (result: Partial<ExecResult>): ExecResult => ({
  stdout: "",
  stderr: "",
  exitCode: null,
  signal: null,
  timedOut: false,
  maxBufferExceeded: false,
  spawnError: null,
  ...result,
});

describe("runShellWith (the nshm's execFile)", () => {
  const run = async (result: Partial<ExecResult>) => {
    const seen: unknown[] = [];
    const runShell = runShellWith(async (file, args, options) => {
      seen.push({ file, args, options });
      return answer(result);
    });
    const ran = await runShell(zsh, ["-l", "-c", "x"], { argv0: "-zsh", encoding: "utf8", timeout: 50, env: { A: "1", B: undefined } });
    return { ran, seen };
  };

  test("runs the shell with its environment, argv0 and deadline, killed with SIGKILL", async () => {
    const { ran, seen } = await run({ exitCode: 0, stdout: "out" });
    expect(seen).toEqual([{ file: zsh, args: ["-l", "-c", "x"], options: { env: { A: "1" }, argv0: "-zsh", timeoutMs: 50, killSignal: "SIGKILL" } }]);
    expect(ran).toEqual({ stdout: "out", stderr: "", outcome: { kind: "exited", exitCode: 0 } });
  });

  test("tells the ways a shell ends apart, as execFile's error does", async () => {
    expect((await run({ exitCode: 42 })).ran.outcome).toEqual({ kind: "exited", exitCode: 42 });
    expect((await run({ signal: "SIGKILL" })).ran.outcome).toEqual({ kind: "signaled", signal: "SIGKILL" });
    const timedOut = (await run({ timedOut: true, signal: "SIGKILL" })).ran.outcome;
    expect(timedOut.kind).toBe("timed-out");
    expect(timedOut.kind === "timed-out" && timedOut.signal).toBe("SIGKILL");
    expect(timedOut.kind === "timed-out" && (timedOut.error as { code?: unknown }).code).toBe("ETIMEDOUT");
    const spawn = (await run({ spawnError: "ENOENT" })).ran.outcome;
    expect(spawn.kind).toBe("spawn-failed");
    expect(spawn.kind === "spawn-failed" && (spawn.error as { code?: unknown }).code).toBe("ENOENT");
  });
});
/**
 * The real-zsh cases, with what the nshm's `execFile` answers for each (`runShellWith`); its
 * answers for a real deadline, signal and missing file are native/hoorse-local-daemon's system.rs tests.
 */
describe("login shell env over the nshm's answers", () => {
  const failures = ["[login-shell-env] attempt failed; retrying", "[login-shell-env] attempt failed", "[login-shell-env] failed; using the fallback PATH"];

  test("logs stdout diagnostics and falls back when shell startup fails", async () => {
    // .zshenv: `print -r -- premarker; exit 42`
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    await inheritLoginShellEnv({ env, logger, runShell: runShellWith(async () => answer({ exitCode: 42, stdout: "premarker\n" })) });

    expect(env.PATH).toBe(fallbackPath);
    expect(logger.infos.map((entry) => entry.message)).toEqual(["[login-shell-env] start"]);
    expect(logger.warnings.map((entry) => entry.message)).toEqual(failures);
    const common = { reason: "non-zero-exit", shell: zsh, status: 42, stdoutLength: "premarker\n".length, markerFound: false };
    expect(logger.warnings[0]?.fields).toMatchObject({ ...common, attemptKind: "interactive", shellArgs: ["-i", "-l", "-c"] });
    expect(logger.warnings[1]?.fields).toMatchObject({ ...common, attemptKind: "non-interactive", shellArgs: ["-l", "-c"] });
    expect(logger.warnings[2]?.fields).toMatchObject({
      ...common,
      attemptKind: "non-interactive",
      shellArgs: ["-l", "-c"],
      beforePath: basePath,
      afterPath: fallbackPath,
      pathChanged: true,
    });
    expectNoRawStdout(logger.warnings[2]?.fields ?? {});
  });

  test("falls back, not to the timed-out shell's PATH, when it printed an env marker", async () => {
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    const timeoutError = Object.assign(new Error("runShell ETIMEDOUT"), { code: "ETIMEDOUT" });
    let stdout = "";
    const runShell: RunShell = async (_shell, args) => {
      const marker = markerFromShellCommand(String(args.at(-1)));
      stdout = `${marker}${envEntries({ ...env, PATH: `${fakeHome}/timed-out` })}${marker}`;
      return shellResult(stdout, { kind: "timed-out", signal: "SIGTERM", error: timeoutError });
    };
    await inheritLoginShellEnv({ env, logger, runShell });

    expect(env.PATH).toBe(fallbackPath);
    expect(logger.infos.map((entry) => entry.message)).toEqual(["[login-shell-env] start"]);
    expect(logger.warnings.map((entry) => entry.message)).toEqual(failures);
    const common = { reason: "timeout", shell: zsh, status: null, signal: "SIGTERM", stdoutLength: stdout.length, markerFound: true, errorCode: "ETIMEDOUT" };
    expect(logger.warnings[0]?.fields).toMatchObject({ ...common, attemptKind: "interactive", shellArgs: ["-i", "-l", "-c"] });
    expect(logger.warnings[1]?.fields).toMatchObject({ ...common, attemptKind: "non-interactive", shellArgs: ["-l", "-c"] });
    expect(logger.warnings[2]?.fields).toMatchObject({ ...common, beforePath: basePath, afterPath: fallbackPath, pathChanged: true });
    expectNoRawStdout(logger.warnings[2]?.fields ?? {});
  });

  test("reports a shell killed by a signal without an exit status", async () => {
    // .zshenv: `kill -KILL $$`
    const env = createEnv(fakeHome);
    const logger = new RecordingLoginShellLogger();
    await inheritLoginShellEnv({ env, logger, runShell: runShellWith(async () => answer({ signal: "SIGKILL" })) });

    expect(env.PATH).toBe(fallbackPath);
    expect(logger.warnings.map((entry) => entry.message)).toEqual(failures);
    for (const warning of logger.warnings) {
      expect(warning.fields).toMatchObject({ reason: "signal", status: null, signal: "SIGKILL" });
    }
  });
});