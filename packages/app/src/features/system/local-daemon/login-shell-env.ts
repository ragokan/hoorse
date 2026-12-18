// Shell environment resolution adapted from VS Code.
// Licensed under the MIT License.
//
// What differs, and why:
// - The command. The shell runs `/usr/bin/env -0` between the markers and the NUL-separated entries are read
//   (`env-parse` is the reason when they can't be); an NSH app has no Node to run. nu runs it through
//   `/bin/sh`, which inherits nu's environment; xonsh prints `os.environ` the same way from Python.
// - The environment is the one the native layer keeps (local-daemon-native.ts `processEnv`, from the
//   nshm's `hostEnv()`), not `process.env`: NSH's `process.env` holds only the granted names.
// - The shell runs through the nshm's `execFile` (`runShellWith`), and the log is the console.
import { basename } from "path";
import { execFileError, type ExecFile } from "./exec";
import type { ProcessEnv } from "./daemon-identity";

// A healthy login shell answers in a fraction of a second. One that is stuck (a dotfile waiting on a macOS
// privacy prompt, the network or a keychain) gets this long, split over the two attempts; the launch goes on
// with `fallbackPath`.
const DEFAULT_RESOLVE_TIMEOUT_MS = 10_000;
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
/** PATH's separator on the POSIX hosts the app runs on (user-binary.ts says why it is not imported). */
const PATH_DELIMITER = ":";
const TIMEOUT_ENV_KEY = "HOORSE_SHELL_ENV_TIMEOUT_MS";
const STDERR_LOG_LIMIT = 2000;

export interface LoginShellEnvLogger {
  info(message: string, fields: Record<string, unknown>): void;
  warn(message: string, fields: Record<string, unknown>): void;
}
type ShellEnvAttemptKind = "interactive" | "non-interactive";

export interface LoginShellEnvDependencies {
  env: ProcessEnv;
  logger?: LoginShellEnvLogger;
  now?: () => number;
  runShell: RunShell;
  /** `os.userInfo()`: the account's shell, or null. */
  userInfo?: () => { shell: string | null };
}

/** Runs the login shell: `execFile` with `killSignal: "SIGKILL"`. */
export type RunShell = (
  shell: string,
  args: string[],
  options: { argv0?: string; encoding: "utf8"; timeout: number; env: ProcessEnv },
) => Promise<ShellRunResult>;

function truncateForLog(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > STDERR_LOG_LIMIT
    ? `${trimmed.slice(0, STDERR_LOG_LIMIT)}...(truncated)`
    : trimmed;
}

function pathEnv(env: ProcessEnv | Record<string, string>): string | null {
  return env.PATH ?? env.Path ?? null;
}

/**
 * The PATH when the login shell gave none: the inherited one, with the directories a Mac's tools live in put in
 * front of it when it lacks them. A Finder-launched app inherits only the system directories, and a daemon
 * started with those alone cannot find `gh`, `bun` or a Homebrew `git`.
 */
function fallbackPath(env: ProcessEnv): string {
  const inherited = pathEnv(env) ?? SYSTEM_PATH;
  const present = new Set(inherited.split(PATH_DELIMITER));
  const usual = [
    ...(env.HOME ? [`${env.HOME}/.local/bin`, `${env.HOME}/.bun/bin`] : []),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
  ];
  return [...usual.filter((directory) => !present.has(directory)), inherited].join(PATH_DELIMITER);
}

interface ShellEnvErrorDetails {
  reason: string;
  attemptKind?: ShellEnvAttemptKind;
  argv0?: string;
  shell?: string;
  shellArgs?: string[];
  status?: number | null;
  signal?: string | null;
  stdoutLength?: number;
  markerFound?: boolean;
  stderr?: string;
}

class ShellEnvError extends Error {
  constructor(
    message: string,
    readonly details: ShellEnvErrorDetails,
    options?: { cause?: unknown },
  ) {
    super(message);
    this.name = "ShellEnvError";
    if (options && "cause" in options) (this as { cause?: unknown }).cause = options.cause;
  }
}

/**
 * How one login shell run ended. The cases are the ones `execFile` distinguishes; a non-zero exit
 * is not a failure to run, so it is not an error here.
 */
export type ShellRunOutcome =
  | { kind: "exited"; exitCode: number }
  | { kind: "signaled"; signal: string }
  | { kind: "timed-out"; signal: string | null; error: Error }
  | { kind: "spawn-failed"; error: Error };

export interface ShellRunResult {
  stdout: string;
  stderr: string;
  outcome: ShellRunOutcome;
}

interface ShellEnvAttempt {
  kind: ShellEnvAttemptKind;
  argv0?: string;
  shellArgs: string[];
}

interface ShellEnvCommand {
  command: string;
  attempts: ShellEnvAttempt[];
}

interface ResolvedShellEnv {
  env: Record<string, string>;
  attemptKind: ShellEnvAttemptKind;
}

interface AttemptTimeoutInput {
  totalTimeoutMs: number;
  attemptsStartedAt: number;
  now: () => number;
  attempts: ShellEnvAttempt[];
  index: number;
}

type Deps = Required<LoginShellEnvDependencies>;

interface ShellEnvForAttemptInput {
  deps: Deps;
  shellEnv: ProcessEnv;
  shell: string;
  command: string;
  regex: RegExp;
  attempt: ShellEnvAttempt;
  timeoutMs: number;
}

interface ShellAttemptErrorDetailsInput {
  error: unknown;
  shell: string;
  attempt: ShellEnvAttempt;
}

interface LogShellAttemptFailureInput {
  deps: Deps;
  error: unknown;
  details: ShellEnvErrorDetails;
  durationMs: number;
  timeoutMs: number;
  willRetry: boolean;
}

interface ResolveShellEnvInput {
  deps: Deps;
  timeoutMs: number;
}

function timeoutMsFromEnv(env: ProcessEnv): number {
  const rawTimeoutMs = env[TIMEOUT_ENV_KEY];
  if (!rawTimeoutMs) return DEFAULT_RESOLVE_TIMEOUT_MS;

  const timeoutMs = Number.parseInt(rawTimeoutMs, 10);
  return Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_RESOLVE_TIMEOUT_MS;
}

function timeoutMsForAttempt({
  totalTimeoutMs,
  attemptsStartedAt,
  now,
  attempts,
  index,
}: AttemptTimeoutInput): number | null {
  if (attempts.length === 1) return totalTimeoutMs;
  if (index === 0) return Math.max(1, Math.floor(totalTimeoutMs / 2));

  const remainingMs = totalTimeoutMs - (now() - attemptsStartedAt);
  return remainingMs > 0 ? remainingMs : null;
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const code = (error as { code?: unknown }).code;
  return code === undefined || code === null ? null : String(code);
}

function getSystemShell(deps: Pick<Deps, "env" | "userInfo">): string {
  const shell = deps.env.SHELL;
  if (shell) return shell;

  try {
    const info = deps.userInfo();
    if (info.shell && info.shell !== "/bin/false") return info.shell;
    // No account shell: fall back to the default below.
  } catch {}

  return "/bin/zsh";
}

/** Prints the environment, NUL-separated, between two markers (sh, zsh, bash, fish, tcsh and csh alike). */
function printEnv(mark: string): string {
  return `printf '%s' '${mark}'; /usr/bin/env -0; printf '%s' '${mark}'`;
}

function shellEnvCommand({ shell, mark }: { shell: string; mark: string }): ShellEnvCommand {
  const name = basename(shell);

  if (name === "nu") {
    return {
      command: `^/bin/sh -c "${printEnv(mark)}"`,
      attempts: [
        { kind: "interactive", shellArgs: ["-i", "-l", "-c"] },
        { kind: "non-interactive", shellArgs: ["-l", "-c"] },
      ],
    };
  }

  if (name === "xonsh") {
    return {
      command: `import os, sys; sys.stdout.write("${mark}" + "".join(k + "=" + v + "\\0" for k, v in os.environ.items()) + "${mark}")`,
      attempts: [
        { kind: "interactive", shellArgs: ["-i", "-l", "-c"] },
        { kind: "non-interactive", shellArgs: ["-l", "-c"] },
      ],
    };
  }

  if (name === "tcsh" || name === "csh") {
    return {
      command: printEnv(mark),
      attempts: [
        { kind: "interactive", shellArgs: ["-ic"] },
        { kind: "non-interactive", argv0: `-${name}`, shellArgs: ["-c"] },
      ],
    };
  }

  return {
    command: printEnv(mark),
    attempts: [
      { kind: "interactive", shellArgs: ["-i", "-l", "-c"] },
      { kind: "non-interactive", shellArgs: ["-l", "-c"] },
    ],
  };
}

/** `env -0`'s entries: `NAME=value`, each ended by a NUL. Null when one isn't an entry. */
function parseEnvEntries(output: string): Record<string, string> | null {
  const env: Record<string, string> = {};
  const entries = output.split("\0").filter((entry) => entry !== "");
  if (entries.length === 0) return null;
  for (const entry of entries) {
    const at = entry.indexOf("=");
    if (at <= 0) return null;
    env[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return env;
}

async function shellEnvForAttempt({
  deps,
  shellEnv,
  shell,
  command,
  regex,
  attempt,
  timeoutMs,
}: ShellEnvForAttemptInput): Promise<Record<string, string>> {
  const result = await deps.runShell(shell, [...attempt.shellArgs, command], {
    argv0: attempt.argv0,
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...shellEnv },
  });

  const { outcome } = result;
  const details = {
    attemptKind: attempt.kind,
    argv0: attempt.argv0,
    shell,
    shellArgs: attempt.shellArgs,
    status: outcome.kind === "exited" ? outcome.exitCode : null,
    signal: outcome.kind === "signaled" || outcome.kind === "timed-out" ? outcome.signal : null,
    stdoutLength: result.stdout.length,
    markerFound: regex.test(result.stdout),
    stderr: result.stderr,
  };
  switch (outcome.kind) {
    case "timed-out":
      throw new ShellEnvError(
        "login shell did not complete",
        { ...details, reason: "timeout" },
        { cause: outcome.error },
      );
    case "spawn-failed":
      throw new ShellEnvError(
        "login shell did not complete",
        { ...details, reason: "spawn-error" },
        { cause: outcome.error },
      );
    case "signaled":
      throw new ShellEnvError("login shell did not complete", { ...details, reason: "signal" });
    case "exited":
      if (outcome.exitCode !== 0) {
        throw new ShellEnvError("login shell exited non-zero", {
          ...details,
          reason: "non-zero-exit",
        });
      }
      break;
  }
  if (!result.stdout) {
    throw new ShellEnvError("login shell produced no stdout", {
      ...details,
      reason: "no-stdout",
      markerFound: false,
    });
  }

  const match = regex.exec(result.stdout);
  if (!match?.[1]) {
    throw new ShellEnvError("login shell output did not contain environment marker", {
      ...details,
      reason: "marker-missing",
      markerFound: false,
    });
  }

  const env = parseEnvEntries(match[1]);
  if (!env) {
    throw new ShellEnvError("failed to parse login shell environment", {
      ...details,
      reason: "env-parse",
      markerFound: true,
    });
  }
  return env;
}

function shellAttemptErrorDetails({
  error,
  shell,
  attempt,
}: ShellAttemptErrorDetailsInput): ShellEnvErrorDetails {
  return error instanceof ShellEnvError
    ? error.details
    : {
        reason: "throw",
        attemptKind: attempt.kind,
        argv0: attempt.argv0,
        shell,
        shellArgs: attempt.shellArgs,
      };
}

function causeOf(error: unknown): unknown {
  return error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
}

function logShellAttemptFailure({
  deps,
  error,
  details,
  durationMs,
  timeoutMs,
  willRetry,
}: LogShellAttemptFailureInput): void {
  const cause = causeOf(error);
  deps.logger.warn(
    willRetry ? "[login-shell-env] attempt failed; retrying" : "[login-shell-env] attempt failed",
    {
      ...details,
      durationMs,
      timeoutMs,
      error: error instanceof Error ? error.message : String(error),
      errorCode: error instanceof ShellEnvError ? errorCode(cause) : errorCode(error),
      stderr: truncateForLog(details.stderr),
    },
  );
}

async function resolveShellEnv({ deps, timeoutMs }: ResolveShellEnvInput): Promise<ResolvedShellEnv> {
  const mark = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const regex = new RegExp(mark + "([\\s\\S]*)" + mark);

  const shell = getSystemShell(deps);
  const { command, attempts } = shellEnvCommand({ shell, mark });

  const shellEnv = { ...deps.env };
  delete shellEnv.HOORSE_NODE_ENV;

  deps.logger.info("[login-shell-env] start", {
    shell,
    shellArgs: attempts[0]?.shellArgs ?? [],
    attempts: attempts.map((attempt) => ({
      attemptKind: attempt.kind,
      argv0: attempt.argv0,
      shellArgs: attempt.shellArgs,
    })),
    timeoutMs,
    beforePath: pathEnv(deps.env),
  });

  let lastError: unknown;
  const attemptsStartedAt = deps.now();

  for (const [index, attempt] of attempts.entries()) {
    const attemptTimeoutMs = timeoutMsForAttempt({
      totalTimeoutMs: timeoutMs,
      attemptsStartedAt,
      now: deps.now,
      attempts,
      index,
    });
    if (attemptTimeoutMs === null) break;

    const attemptStartedAt = deps.now();

    try {
      const env = await shellEnvForAttempt({
        deps,
        shellEnv,
        shell,
        command,
        regex,
        attempt,
        timeoutMs: attemptTimeoutMs,
      });
      const durationMs = deps.now() - attemptStartedAt;

      deps.logger.info("[login-shell-env] attempt applied", {
        attemptKind: attempt.kind,
        argv0: attempt.argv0,
        shell,
        shellArgs: attempt.shellArgs,
        reason: "success",
        durationMs,
        timeoutMs: attemptTimeoutMs,
      });

      return { env, attemptKind: attempt.kind };
    } catch (error) {
      const details = shellAttemptErrorDetails({ error, shell, attempt });
      const durationMs = deps.now() - attemptStartedAt;
      const willRetry =
        index < attempts.length - 1 &&
        timeoutMsForAttempt({
          totalTimeoutMs: timeoutMs,
          attemptsStartedAt,
          now: deps.now,
          attempts,
          index: index + 1,
        }) !== null;
      lastError = error;
      logShellAttemptFailure({
        deps,
        error,
        details,
        durationMs,
        timeoutMs: attemptTimeoutMs,
        willRetry,
      });
    }
  }

  throw lastError;
}

const consoleLogger: LoginShellEnvLogger = {
  info: (message, fields) => console.info(message, JSON.stringify(fields)),
  warn: (message, fields) => console.warn(message, JSON.stringify(fields)),
};

/**
 * On macOS, an app launched from Finder or the Dock inherits a minimal environment. Spawn the
  * user's login shell and capture its full environment, so the CLI the app starts the daemon with
  * sees the same tools and variables (PATH, HOORSE_HOME) as a normal terminal session.
  */
export async function inheritLoginShellEnv(input: LoginShellEnvDependencies): Promise<void> {
  const deps: Deps = {
    env: input.env,
    logger: input.logger ?? consoleLogger,
    now: input.now ?? Date.now,
    runShell: input.runShell,
    userInfo: input.userInfo ?? (() => ({ shell: null })),
  };
  const beforePath = pathEnv(deps.env);
  const startedAt = deps.now();
  const timeoutMs = timeoutMsFromEnv(deps.env);

  try {
    const { env, attemptKind } = await resolveShellEnv({ deps, timeoutMs });
    Object.assign(deps.env, env);
    deps.logger.info("[login-shell-env] applied", {
      attemptKind,
      durationMs: deps.now() - startedAt,
      timeoutMs,
      beforePath,
      afterPath: pathEnv(deps.env),
      pathChanged: beforePath !== pathEnv(deps.env),
      shell: deps.env.SHELL ?? null,
    });
  } catch (error) {
    const details: ShellEnvErrorDetails =
      error instanceof ShellEnvError
        ? error.details
        : { reason: "throw", shell: deps.env.SHELL ?? undefined };
    const cause = causeOf(error);
    deps.env.PATH = fallbackPath(deps.env);
    deps.logger.warn("[login-shell-env] failed; using the fallback PATH", {
      ...details,
      durationMs: deps.now() - startedAt,
      timeoutMs,
      error: error instanceof Error ? error.message : String(error),
      errorCode: errorCode(cause),
      stderr: truncateForLog(details.stderr),
      beforePath,
      afterPath: pathEnv(deps.env),
      pathChanged: beforePath !== pathEnv(deps.env),
    });
  }
}

/** How the run ended, as `execFile`'s error tells it (login-shell-env.ts `shellRunOutcome`). */
function shellRunOutcome(error: ReturnType<typeof execFileError>): ShellRunOutcome {
  if (!error) return { kind: "exited", exitCode: 0 };
  // execFile reports a non-zero exit as an error whose code is the exit status.
  if (typeof error.code === "number") return { kind: "exited", exitCode: error.code };
  // On timeout execFile kills the child and sets no code of its own.
  if (error.killed === true && error.code == null) {
    return {
      kind: "timed-out",
      signal: error.signal ?? null,
      error: Object.assign(error, { code: "ETIMEDOUT" }),
    };
  }
  if (error.signal) return { kind: "signaled", signal: error.signal };
  return { kind: "spawn-failed", error };
}

/** The login shell through the nshm's `execFile` (`killSignal: "SIGKILL"`). */
export function runShellWith(execFile: ExecFile): RunShell {
  return async (shell, args, options) => {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.env)) if (value !== undefined) env[key] = value;
    const result = await execFile(shell, args, {
      env,
      argv0: options.argv0 ?? null,
      timeoutMs: options.timeout,
      killSignal: "SIGKILL",
    });
    return { stdout: result.stdout, stderr: result.stderr, outcome: shellRunOutcome(execFileError(shell, args, result)) };
  };
}

let loginShellEnvReady: Promise<void> | undefined;
/** Once per launch: the first call's environment gets the login shell's. */
export function ensureLoginShellEnv(input: LoginShellEnvDependencies): Promise<void> {
  return (loginShellEnvReady ??= inheritLoginShellEnv(input));
}

/** Tests: the next `ensureLoginShellEnv` resolves again. */
export function resetLoginShellEnv(): void {
  loginShellEnvReady = undefined;
}
