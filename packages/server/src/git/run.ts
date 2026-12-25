import { getErrorMessage } from "@hoorse/protocol/error-utils";
// A small argv-only Git runner for the daemon's git RPCs. No shell, no config changes:
// every command is an argv array with the repository folder as cwd and
// GIT_TERMINAL_PROMPT=0 so a missing credential fails instead of waiting for input.
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { killProcessTree } from "../utils/process-tree.js";

/** A git command's result. Never throws for a non-zero exit; callers classify it. */
export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
  /** stdout was cut at MAX_OUTPUT_BYTES: the result is incomplete and must not be trusted as a full list. */
  truncated: boolean;
}

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const READ_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 120_000;

/** Environment for every git child: never prompt, stable messages, the caller's config untouched. */
function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.LC_ALL = "C";
  env.LANGUAGE = "C";
  return env;
}

/**
 * For the reads nobody asked for by hand (`--no-optional-locks`): on APFS the threads git starts to
 * stat its index wait on each other in the kernel, so with a warm cache they take up to ten times
 * the CPU and no less time. A cold first read is some tens of milliseconds slower.
 */
const QUIET_READ_CONFIG = process.platform === "darwin" ? ["-c", "core.preloadIndex=false"] : [];

/** Runs git in `cwd` with `args`, capturing stdout and stderr up to the output cap. */
export async function runGit(
  cwd: string,
  args: readonly string[],
  options: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<GitResult> {
  // A path is that one file, never a pattern ("app/[id].tsx" also matches app/d.tsx). Only commands
  // that take paths get the flag: hooks inherit it, and `stash push -u` misbehaves under it.
  const literal = args.includes("--") ? ["--literal-pathspecs"] : [];
  const quiet = args.includes("--no-optional-locks") ? QUIET_READ_CONFIG : [];
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    // `core.fsmonitor` is a command from the repository's own config, run on every index read.
    proc = Bun.spawn(["git", "-c", "core.fsmonitor=false", ...quiet, ...literal, ...args], {
      cwd,
      env: { ...gitEnv(), ...options.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    return {
      code: 128,
      stdout: "",
      stderr: getErrorMessage(error),
      truncated: false,
    };
  }
  // A hook or an ssh child holds git's pipes open, and outlives a git that is killed alone. At the
  // timeout the whole tree is signalled (SIGTERM, so git removes its locks) and the pipes dropped.
  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
  const expired = new AbortController();
  const timer = setTimeout(async () => {
    // A git that already exited has no tree left to find.
    if (proc.exitCode === null && proc.signalCode === null) {
      await killProcessTree(proc.pid, "SIGTERM").catch(() => {
        // Refused: the pipes are dropped either way.
      });
    }
    expired.abort();
  }, timeoutMs);
  const [stdout, stderr, code] = await Promise.all([
    readCapped(proc.stdout, expired.signal),
    readCapped(proc.stderr, expired.signal),
    proc.exited,
  ]);
  clearTimeout(timer);
  const timedOut = expired.signal.aborted && code !== 0;
  return {
    code,
    stdout: stdout.text,
    stderr: timedOut
      ? `fatal: git timed out after ${timeoutMs / 1000} s.\n${stderr.text}`
      : stderr.text.slice(0, 64 * 1024),
    truncated: stdout.truncated,
  };
}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
  abandon: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  const reader = stream.getReader();
  // Ends the pending read: what arrived so far is the result.
  const cancel = () => void reader.cancel().catch(() => {});
  abandon.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > MAX_OUTPUT_BYTES) {
        const room = MAX_OUTPUT_BYTES - total;
        if (room > 0) chunks.push(value.subarray(0, room));
        total = MAX_OUTPUT_BYTES;
        truncated = true;
        await reader.cancel().catch(() => {
          // The cap is reached: a failed cancel cannot change the captured prefix.
        });
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    abandon.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes), truncated };
}

const ERROR_TAIL_LINES = 8;
const ERROR_TAIL_CHARS = 600;

/**
 * git's refusal without its "fatal: " prefix: the first fatal or error line, which follows the
 * preamble a fetch prints ("From <remote>") and precedes the hints. Output with neither is a hook's
 * own (git adds nothing when a hook stops a commit), and says why at the end: the last lines.
 */
export function gitErrorText(result: GitResult, fallback: string): string {
  const lines = (result.stderr.trim() || result.stdout.trim())
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean);
  const marked = lines.find((line) => /^\s*(fatal|error):/i.test(line));
  const text =
    marked ??
    lines
      .filter((line) => !/^\s*hint:/i.test(line))
      .slice(-ERROR_TAIL_LINES)
      .join("\n")
      .slice(-ERROR_TAIL_CHARS);
  return text.trim().replace(/^(fatal|error|warning):\s*/i, "") || fallback;
}

/** The checked-out branch, or null when HEAD is detached. `--short` says "heads/x" when a tag is x too. */
export async function currentBranch(root: string): Promise<string | null> {
  const head = await runGit(root, ["--no-optional-locks", "symbolic-ref", "--quiet", "HEAD"]);
  return head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, "") : null;
}

/** The folder's repository root (symlinks resolved), or null when it is not inside a work tree. */
export async function findRepositoryRoot(directory: string): Promise<string | null> {
  if (!directory || !path.isAbsolute(directory)) return null;
  let resolved: string;
  try {
    resolved = await realpath(directory);
    if (!(await Bun.file(resolved).stat()).isDirectory()) return null;
  } catch {
    return null;
  }
  const top = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) return null;
  const rootText = top.stdout.trim();
  if (!rootText) return null;
  try {
    return await realpath(rootText);
  } catch {
    return null;
  }
}

const REFUSED_ROOTS = new Set(["/", "/private", "/usr", "/etc", "/var", "/tmp", "/private/tmp"]);

export type RefusedRoot = "system" | "home" | "ancestor";

/**
 * Why a repository root is refused, or null when it is kept: a system folder, the home folder itself,
 * or an ancestor of home (git would consider every file below it). The caller resolves its own home.
 */
export function refusedRootReason(root: string, home: string | null): RefusedRoot | null {
  if (REFUSED_ROOTS.has(root)) return "system";
  if (home === null) return null;
  if (root === home) return "home";
  return home.startsWith(root + path.sep) ? "ancestor" : null;
}

/**
 * Resolves a request's folder to a repository root, refusing the home folder, the disk root and
 * system folders as repositories (the Files pane's own guard: a repository rooted there would let
 * git read or write the whole machine).
 */
export async function resolveRepository(
  directory: string,
): Promise<{ root: string } | { error: string }> {
  const root = await findRepositoryRoot(directory);
  if (!root) return { error: "Not a Git repository." };
  let home: string | null = null;
  try {
    home = await realpath(homedir());
  } catch {
    home = null;
  }
  const refused = refusedRootReason(root, home);
  if (refused === "system" || refused === "home") {
    return { error: "Refusing to run Git in the home or system folder." };
  }
  if (refused === "ancestor") {
    return { error: "Refusing to run Git in a folder that contains the home folder." };
  }
  return { root };
}

/** A repo-relative path that cannot escape the root: no absolute path, no "..", no NUL. */
export function safeRepoPath(root: string, input: string): string | null {
  if (!input || input.includes("\0")) return null;
  // "~" and "\\" are ordinary characters in a name git reports ("~$report.docx"): nothing expands them.
  if (path.isAbsolute(input)) return null;
  const normalized = path.posix.normalize(input);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  )
    return null;
  const joined = path.resolve(root, normalized);
  if (joined !== root && !joined.startsWith(root + path.sep)) return null;
  return normalized;
}

export { NETWORK_TIMEOUT_MS };
