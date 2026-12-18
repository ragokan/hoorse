import { isRecord } from "../shared/record.js";
import { isTemporaryPath, temporaryRoots } from "./temp.js";

function record(value: unknown) {
  return isRecord(value) ? value : undefined;
}

/** Keeps an answer for a while; see `ttlMemo`. */
export type Remember = <T>(key: string, load: () => Promise<T>) => Promise<T>;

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
