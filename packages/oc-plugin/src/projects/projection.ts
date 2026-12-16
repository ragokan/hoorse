import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { mapBounded } from "../delegation/bounded.js";
import { boundedProbe } from "../shared/bounded-probe.js";
import { isRecord } from "../shared/record.js";

function record(value: unknown) {
  return isRecord(value) ? value : undefined;
}

type ReadWorktrees = (projectID: string, signal: AbortSignal) => Promise<unknown>;

export function createProjectFolderProbe({
  stat: inspect = stat,
  timeoutMs = 2_000,
  concurrency = 6,
}: {
  stat?: (directory: string) => Promise<{ isDirectory(): boolean }>;
  timeoutMs?: number;
  concurrency?: number;
} = {}) {
  // A saturated or slow probe keeps the folder: only a definite ENOENT/ENOTDIR hides it.
  const probe = boundedProbe({ concurrency, timeoutMs, fallback: true });
  return async (directory: unknown, remainingMs = timeoutMs): Promise<boolean> => {
    if (typeof directory !== "string" || !isAbsolute(directory)) return true;
    return probe(
      async () => {
        let info;
        try {
          info = await inspect(directory);
        } catch (error) {
          return !(
            error instanceof Error &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "ENOTDIR")
          );
        }
        return info.isDirectory();
      },
      Math.min(timeoutMs, remainingMs),
    );
  };
}
const exists = createProjectFolderProbe();

async function projectFolders(
  value: unknown,
  readWorktrees: ReadWorktrees,
  signal?: AbortSignal,
): Promise<{ visible: boolean; value: unknown }> {
  const row = record(value);
  if (!row || row.id === "global" || typeof row.id !== "string" || !Array.isArray(row.sandboxes))
    return { visible: true, value };
  const deadline = performance.now() + 2_000;
  const inspect = (directory: unknown) => {
    const remaining = deadline - performance.now();
    return remaining > 0 ? exists(directory, remaining) : Promise.resolve(true);
  };
  let surviving = await inspect(row.canonical);
  const sandboxes = [];
  for (const directory of row.sandboxes) {
    if (await inspect(directory)) {
      surviving = true;
      sandboxes.push(directory);
    }
  }
  const projected = sandboxes.length === row.sandboxes.length ? value : { ...row, sandboxes };
  if (surviving) return { visible: true, value: projected };
  if (!row.vcs) return { visible: false, value: projected };
  try {
    const timeout = AbortSignal.timeout(2_000);
    const worktrees = await readWorktrees(
      row.id,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
    if (!Array.isArray(worktrees)) return { visible: true, value: projected };
    for (const worktree of worktrees) {
      if (await inspect(record(worktree)?.directory)) return { visible: true, value: projected };
    }
    return { visible: false, value: projected };
  } catch {
    signal?.throwIfAborted();
    return { visible: true, value: projected };
  }
}

/** Prune missing project folders and sandboxes; retain what this host cannot check. */
export async function projectRows<T>(
  rows: readonly T[],
  readWorktrees: ReadWorktrees,
  signal?: AbortSignal,
): Promise<readonly T[]> {
  const projected = await mapBounded(
    rows,
    6,
    (row) => projectFolders(row, readWorktrees, signal),
    signal,
  );
  signal?.throwIfAborted();
  return projected.every((item, index) => item.visible && item.value === rows[index])
    ? rows
    : projected.filter((item) => item.visible).map((item) => item.value as T);
}
