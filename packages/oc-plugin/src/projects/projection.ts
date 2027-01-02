import { isRecord } from "../shared/record.js";
import { isTemporaryPath, temporaryRoots } from "./temp.js";

/**
 * Marks the rows whose folder is throwaway (`isTemporaryPath`) `temporary: true`: they stay listed, and
 * the app's project lists leave them out. The daemon runs it over native `/api/project`. Rows with no
 * throwaway folder come back as they were (the same array when none changed).
 */
export async function markTemporaryProjects<T>(rows: readonly T[]): Promise<readonly T[]> {
  const roots = await temporaryRoots();
  let changed = false;
  const marked = rows.map((row) => {
    const project = isRecord(row) ? row : undefined;
    if (!project || project.temporary === true || !isTemporaryPath(project.canonical, roots))
      return row;
    changed = true;
    return { ...project, temporary: true };
  });
  return changed ? marked : rows;
}
