import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { mapBounded } from "../delegation/bounded.js";
import { boundedProbe } from "../shared/bounded-probe.js";
import { isRecord } from "../shared/record.js";
import { isTemporaryPath, temporaryRoots } from "./temp.js";

function record(value: unknown) {
  return isRecord(value) ? value : undefined;
}

type ReadWorktrees = (projectID: string, signal: AbortSignal) => Promise<unknown>;
/** Keeps an answer for a while; see `ttlMemo`. */
export type Remember = <T>(key: string, load: () => Promise<T>) => Promise<T>;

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
  remember?: Remember,
): Promise<{ visible: boolean; value: unknown }> {
  const row = record(value);
  if (!row || row.id === "global" || typeof row.id !== "string" || !Array.isArray(row.sandboxes))
    return { visible: true, value };
  const deadline = performance.now() + 2_000;
  const inspect = (directory: unknown) => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return Promise.resolve(true);
    const check = () => exists(directory, remaining);
    return remember && typeof directory === "string"
      ? remember(`dir:${directory}`, check)
      : check();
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
    const read = () =>
      readWorktrees(row.id as string, signal ? AbortSignal.any([signal, timeout]) : timeout);
    const worktrees = await (remember ? remember(`worktrees:${row.id}`, read) : read());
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

/**
 * Marks the rows whose folder is throwaway (`isTemporaryPath`) `temporary: true`: they stay listed, and
 * the app's project lists leave them out. The plugin's list and the daemon's native `/api/project`
 * fallback both go through here, so a slow plugin never lets a temp folder into a picker. Rows
 * with no throwaway folder come back as they were (the same array when none changed).
 */
export async function markTemporaryProjects<T>(
  rows: readonly T[],
  remember?: Remember,
): Promise<readonly T[]> {
  const roots = await (remember
    ? remember("temporary-roots", () => temporaryRoots())
    : temporaryRoots());
  let changed = false;
  const marked = rows.map((row) => {
    const project = record(row);
    if (!project || project.temporary === true || !isTemporaryPath(project.canonical, roots))
      return row;
    changed = true;
    return { ...project, temporary: true } as T;
  });
  return changed ? marked : rows;
}

/**
 * Prune missing project folders and sandboxes; retain what this host cannot check. With
 * `remember`, a folder check and a worktree read are not repeated until it forgets them.
 */
export async function projectRows<T>(
  rows: readonly T[],
  readWorktrees: ReadWorktrees,
  signal?: AbortSignal,
  remember?: Remember,
): Promise<readonly T[]> {
  const projected = await mapBounded(
    rows,
    6,
    (row) => projectFolders(row, readWorktrees, signal, remember),
    signal,
  );
  signal?.throwIfAborted();
  return projected.every((item, index) => item.visible && item.value === rows[index])
    ? rows
    : projected.filter((item) => item.visible).map((item) => item.value as T);
}
