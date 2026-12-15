// A small argv-only Git runner for the daemon's git RPCs. No shell, no config changes:
// every command is an argv array with the repository folder as cwd and
// GIT_TERMINAL_PROMPT=0 so a missing credential fails instead of waiting for input.
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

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

const active = new Set<ReturnType<typeof Bun.spawn>>();

/** Runs git in `cwd` with `args`, capturing stdout and stderr up to the output cap. */
export async function runGit(
  cwd: string,
  args: readonly string[],
  options: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<GitResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(["git", ...args], {
      cwd,
      env: { ...gitEnv(), ...options.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: options.timeoutMs ?? READ_TIMEOUT_MS,
    });
  } catch (error) {
    return {
      code: 128,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      truncated: false,
    };
  }
  active.add(proc);
  try {
    const [stdout, stderr, code] = await Promise.all([
      readCapped(proc.stdout as ReadableStream<Uint8Array>),
      new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
      proc.exited,
    ]);
    return {
      code,
      stdout: stdout.text,
      stderr: stderr.slice(0, 64 * 1024),
      truncated: stdout.truncated,
    };
  } finally {
    active.delete(proc);
  }
}

/** Kills any git child still running (daemon shutdown). */
export function killActiveGit(): void {
  for (const proc of active) {
    try {
      proc.kill();
    } catch {
      // already exited
    }
  }
  active.clear();
}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
): Promise<{ text: string; truncated: boolean }> {
  const reader = stream.getReader();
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

/** git's own message without the "fatal: " prefix, trimmed. */
export function gitErrorText(result: GitResult, fallback: string): string {
  const text = result.stderr.trim() || result.stdout.trim();
  if (!text) return fallback;
  const line = text.split("\n").find((entry) => entry.trim().length > 0) ?? text;
  return line.replace(/^(fatal|error|warning):\s*/i, "").trim() || fallback;
}

/** The folder's repository root (symlinks resolved), or null when it is not inside a work tree. */
export async function findRepositoryRoot(directory: string): Promise<string | null> {
  if (!directory || !path.isAbsolute(directory)) return null;
  let resolved: string;
  try {
    resolved = await realpath(directory);
    if (!(await stat(resolved)).isDirectory()) return null;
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
  if (REFUSED_ROOTS.has(root) || (home !== null && root === home)) {
    return { error: "Refusing to run Git in the home or system folder." };
  }
  // Refuse a root that is an ancestor of home (e.g. /Users): git would consider every file below it.
  if (home !== null && home.startsWith(root + path.sep)) {
    return { error: "Refusing to run Git in a folder that contains the home folder." };
  }
  return { root };
}

/** A repo-relative path that cannot escape the root: no absolute path, no "..", no NUL. */
export function safeRepoPath(root: string, input: string): string | null {
  if (!input || input.includes("\0")) return null;
  if (path.isAbsolute(input) || input.startsWith("~")) return null;
  const normalized = path.posix.normalize(input.replaceAll("\\", "/"));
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
