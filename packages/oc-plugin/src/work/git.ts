import { spawnCapture } from "./spawn.js";

const TIMEOUT_MS = 10_000;

export type GitResult = { ok: true; stdout: string } | { ok: false; message: string };

// On APFS the threads git starts to stat its index wait on each other in the kernel: with a warm
// cache, as on every poll, they take up to ten times the CPU and no less time.
const PRELOAD = process.platform === "darwin" ? ["-c", "core.preloadIndex=false"] : [];

/** Run git in `cwd` without prompts or optional locks. Never throws when git is missing. */
export async function runGit(
  args: string[],
  opts: { cwd: string; signal?: AbortSignal; timeoutMs?: number },
): Promise<GitResult> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  // `core.fsmonitor` is a command from the repository's own config, run on every index read.
  const result = await spawnCapture(["git", "-c", "core.fsmonitor=false", ...PRELOAD, ...args], {
    cwd: opts.cwd,
    env: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" },
    stdin: "ignore",
    signal: opts.signal,
    timeoutMs,
  });
  switch (result.kind) {
    case "missing":
      return { ok: false, message: "git isn't installed on this host" };
    case "cancelled":
      return { ok: false, message: "git was cancelled" };
    case "timeout":
      return { ok: false, message: `git timed out after ${timeoutMs}ms` };
    case "error":
      return { ok: false, message: result.message };
  }
  if (result.code === 0) return { ok: true, stdout: result.stdout };
  return { ok: false, message: result.stderr.trim() || `git exited with code ${result.code}` };
}

/** The remote OpenCode compares with: origin, else the only remote, else upstream, else the first. */
export function pickRemote(names: readonly string[]): string | undefined {
  if (names.includes("origin")) return "origin";
  if (names.length === 1) return names[0];
  if (names.includes("upstream")) return "upstream";
  return names[0];
}

const GITHUB_HOST = /^(?:www\.)?github\.com$/i;

/** `owner/repo` from a GitHub https or ssh remote URL, else null. */
export function parseGithubRemote(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  let path: string | undefined;
  const scp = /^(?:[^@\s/]+@)?(?:www\.)?github\.com:(.+)$/i.exec(value);
  if (scp && !value.includes("://")) {
    path = scp[1];
  } else if (value.includes("://")) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return null;
    if (!GITHUB_HOST.test(url.hostname) || url.port) return null;
    path = url.pathname;
  } else {
    return null;
  }
  const parts = (path ?? "").split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const owner = parts[0];
  let repo = parts[1];
  if (repo.endsWith(".git")) repo = repo.slice(0, -4);
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  if (!/[A-Za-z0-9]/.test(owner) || !/[A-Za-z0-9]/.test(repo)) return null;
  if (owner === ".." || repo === "..") return null;
  return `${owner}/${repo}`;
}

/** `owner/repo` from the origin remote (else the only remote), or null. */
export async function githubRemote(cwd: string, signal?: AbortSignal): Promise<string | null> {
  let url: string | undefined;
  const origin = await runGit(["remote", "get-url", "origin"], { cwd, signal });
  if (origin.ok) url = origin.stdout.trim();
  if (!url) {
    const remotes = await runGit(["remote"], { cwd, signal });
    if (!remotes.ok) return null;
    const names = remotes.stdout
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean);
    if (names.length !== 1) return null;
    const only = await runGit(["remote", "get-url", names[0]], { cwd, signal });
    if (!only.ok) return null;
    url = only.stdout.trim();
  }
  return url ? parseGithubRemote(url) : null;
}
