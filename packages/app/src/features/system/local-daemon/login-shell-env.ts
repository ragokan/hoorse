// Shell environment resolution adapted from VS Code.
// Licensed under the MIT License.
//
// An app opened from Finder or the Dock inherits a minimal environment. The user's login shell is run once
// for its full one, so the CLI the app starts the daemon with sees the same tools and variables (PATH,
// HOORSE_HOME) as a terminal session. The shell prints `env -0` between two markers (an NSH app has no Node
// to run), and the environment is the one the native layer keeps (local-daemon-native.ts `processEnv`), not
// `process.env`, which holds only the granted names in NSH.
import { basename } from "path";
import { execFileError, type ExecFile } from "./exec";
import type { ProcessEnv } from "./daemon-identity";

// A healthy login shell answers in a fraction of a second. One that is stuck (a dotfile waiting on a macOS
// privacy prompt, the network or a keychain) gets this long, split over the two attempts; the launch goes on
// with `fallbackPath`.
const DEFAULT_TIMEOUT_MS = 10_000;

export interface LoginShellEnvDependencies {
  env: ProcessEnv;
  execFile: ExecFile;
  /** `os.userInfo().shell`: the account's shell, or null. */
  userShell?: () => string | null;
  now?: () => number;
}

interface Attempt {
  argv0?: string;
  flags: string[];
}

/**
 * The PATH when the login shell gave none: the inherited one, with the directories a Mac's tools live in put in
 * front of it when it lacks them. A Finder-launched app inherits only the system directories, and a daemon
 * started with those alone cannot find `gh`, `bun` or a Homebrew `git`.
 */
function fallbackPath(env: ProcessEnv): string {
  const inherited = env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin";
  const present = new Set(inherited.split(":"));
  const usual = [
    ...(env.HOME ? [`${env.HOME}/.local/bin`, `${env.HOME}/.bun/bin`] : []),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
  ];
  return [...usual.filter((directory) => !present.has(directory)), inherited].join(":");
}

function loginShell(deps: LoginShellEnvDependencies): string {
  if (deps.env.SHELL) return deps.env.SHELL;
  try {
    const shell = deps.userShell?.();
    if (shell && shell !== "/bin/false") return shell;
  } catch {
    // No account record: the default below.
  }
  return "/bin/zsh";
}

/** Interactive first (`.zshrc`), then not, in case an interactive dotfile breaks or hangs the shell. */
function attemptsFor(shell: string): Attempt[] {
  const name = basename(shell);
  if (name === "tcsh" || name === "csh") return [{ flags: ["-ic"] }, { argv0: `-${name}`, flags: ["-c"] }];
  return [{ flags: ["-i", "-l", "-c"] }, { flags: ["-l", "-c"] }];
}

/** `env -0`'s entries: `NAME=value`, each ended by a NUL. Null when there are none or one isn't an entry. */
function parseEnvEntries(output: string): Record<string, string> | null {
  const env: Record<string, string> = {};
  const entries = output.split("\0").filter((entry) => entry !== "");
  for (const entry of entries) {
    const at = entry.indexOf("=");
    if (at <= 0) return null;
    env[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return entries.length > 0 ? env : null;
}

/** One run of the login shell. A run that failed gives nothing, even if it printed an environment. */
async function envFromShell(
  deps: LoginShellEnvDependencies,
  shell: string,
  attempt: Attempt,
  timeoutMs: number,
): Promise<Record<string, string>> {
  const mark = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(deps.env)) if (value !== undefined) env[key] = value;
  delete env.HOORSE_NODE_ENV;
  const args = [...attempt.flags, `printf '%s' '${mark}'; /usr/bin/env -0; printf '%s' '${mark}'`];
  const options = { env, argv0: attempt.argv0 ?? null, timeoutMs, killSignal: "SIGKILL" as const };
  const result = await deps.execFile(shell, args, options);
  if (result.timedOut) throw new Error(`no answer in ${timeoutMs} ms`);
  const failure = execFileError(shell, args, result);
  if (failure) throw failure;
  const printed = new RegExp(`${mark}([\\s\\S]*)${mark}`).exec(result.stdout)?.[1];
  const parsed = printed ? parseEnvEntries(printed) : null;
  if (!parsed) throw new Error("no environment in the shell's output");
  return parsed;
}

/** Puts the login shell's environment into `deps.env`, or the fallback PATH when no attempt gives one. */
export async function inheritLoginShellEnv(deps: LoginShellEnvDependencies): Promise<void> {
  const now = deps.now ?? Date.now;
  const shell = loginShell(deps);
  const configured = Number.parseInt(deps.env.HOORSE_SHELL_ENV_TIMEOUT_MS ?? "", 10);
  const total = configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
  const startedAt = now();
  for (const [index, attempt] of attemptsFor(shell).entries()) {
    const timeoutMs = index === 0 ? Math.max(1, Math.floor(total / 2)) : total - (now() - startedAt);
    if (timeoutMs <= 0) break;
    try {
      Object.assign(deps.env, await envFromShell(deps, shell, attempt, timeoutMs));
      return;
    } catch (error) {
      console.warn(`[login-shell-env] ${shell} ${attempt.flags.join(" ")} failed: ${String(error).slice(0, 500)}`);
    }
  }
  deps.env.PATH = fallbackPath(deps.env);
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
