/** How a child process ended. `gh` and `git` each map this to their own failure shape. */
export type Spawned =
  | { kind: "exited"; stdout: string; stderr: string; code: number }
  | { kind: "missing" }
  | { kind: "cancelled" }
  | { kind: "timeout" }
  | { kind: "error"; message: string };

function isMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || (error instanceof Error && /ENOENT/.test(error.message));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run `command` to the end, the caller's abort or the timeout. Never throws, even when the binary is missing. */
export async function spawnCapture(
  command: string[],
  opts: {
    cwd?: string;
    env: Record<string, string | undefined>;
    stdin: "ignore" | Uint8Array;
    signal?: AbortSignal;
    timeoutMs: number;
  },
): Promise<Spawned> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(command, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdin: opts.stdin,
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    return isMissing(error) ? { kind: "missing" } : { kind: "error", message: errorMessage(error) };
  }
  const controller = new AbortController();
  const stop = () => {
    try {
      proc.kill();
    } catch {
      // Already gone.
    }
  };
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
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
    if (settled === "stopped") return { kind: opts.signal?.aborted ? "cancelled" : "timeout" };
    const [stdout, stderr, code] = settled;
    return { kind: "exited", stdout, stderr, code: code ?? 1 };
  } catch (error) {
    if (isMissing(error)) return { kind: "missing" };
    if (controller.signal.aborted && !opts.signal?.aborted) return { kind: "timeout" };
    return { kind: "error", message: errorMessage(error) };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onCallerAbort);
  }
}
