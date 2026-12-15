const TIMEOUT_MS = 10_000;

export type GitResult = { ok: true; stdout: string } | { ok: false; message: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || (error instanceof Error && /ENOENT/.test(error.message));
}

/** Run git in `cwd` without prompts or optional locks. Never throws when git is missing. */
export async function runGit(
  args: string[],
  opts: { cwd: string; signal?: AbortSignal; timeoutMs?: number },
): Promise<GitResult> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(["git", ...args], {
      cwd: opts.cwd,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
        GIT_OPTIONAL_LOCKS: "0",
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    if (isMissing(error)) return { ok: false, message: "git isn't installed on this host" };
    return { ok: false, message: errorMessage(error) };
  }
  const controller = new AbortController();
  const stop = () => {
    try {
      proc.kill();
    } catch {
      // Already gone.
    }
  };
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onCallerAbort = () => controller.abort();
  if (opts.signal?.aborted) controller.abort();
  else opts.signal?.addEventListener("abort", onCallerAbort, { once: true });
  controller.signal.addEventListener("abort", stop, { once: true });
  const stopped = new Promise<"stopped">((resolve) => {
    if (controller.signal.aborted) resolve("stopped");
    else controller.signal.addEventListener("abort", () => resolve("stopped"), { once: true });
  });
  try {
    const settled = await Promise.race([
      Promise.all([
        new Response(proc.stdout as ReadableStream).text(),
        new Response(proc.stderr as ReadableStream).text(),
        proc.exited,
      ]),
      stopped,
    ]);
    if (settled === "stopped") {
      if (opts.signal?.aborted) return { ok: false, message: "git was cancelled" };
      return { ok: false, message: `git timed out after ${timeoutMs}ms` };
    }
    const [stdout, stderr, code] = settled;
    if (code === 0) return { ok: true, stdout };
    return { ok: false, message: stderr.trim() || `git exited with code ${code ?? 1}` };
  } catch (error) {
    if (isMissing(error)) return { ok: false, message: "git isn't installed on this host" };
    if (controller.signal.aborted && !opts.signal?.aborted)
      return { ok: false, message: `git timed out after ${timeoutMs}ms` };
    return { ok: false, message: errorMessage(error) };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onCallerAbort);
  }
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
  const owner = parts[0]!;
  let repo = parts[1]!;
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
    const only = await runGit(["remote", "get-url", names[0]!], { cwd, signal });
    if (!only.ok) return null;
    url = only.stdout.trim();
  }
  return url ? parseGithubRemote(url) : null;
}
