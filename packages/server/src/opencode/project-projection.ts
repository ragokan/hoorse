import { markTemporaryProjects, projectRows } from "hoorse-oc-plugin/project-projection";
import type { OpenCodeConnection, OpenCodeEndpoint } from "./connection.js";
import { nativeResponse } from "./response.js";

export { createProjectFolderProbe } from "hoorse-oc-plugin/project-projection";

/**
 * Keep unknown native shapes and unreadable worktree inventories rather than hiding user data. Rows
 * in a throwaway folder come back `temporary: true`, the plugin's mark, so the app's fallback to
 * native `/api/project` (a slow `projects.list`) and a plugin that predates the mark both stay clean.
 */
export async function projectListProjection(
  rows: readonly unknown[],
  connection: OpenCodeConnection,
  endpoint: OpenCodeEndpoint,
  signal?: AbortSignal,
): Promise<readonly unknown[]> {
  const projected = await projectRows(
    rows,
    async (projectID, readSignal) => {
      const response = await connection.fetch(
        endpoint,
        `/api/worktree?projectID=${encodeURIComponent(projectID)}`,
        { signal: readSignal },
      );
      if (!response.ok) return undefined;
      // OpenCode 2.6 answers a bare array (the SDK's `WorktreeList`), not a `data` wrapper.
      const worktrees = await nativeResponse(response, false);
      return worktrees.body.encoding === "json" && Array.isArray(worktrees.body.data)
        ? worktrees.body.data
        : undefined;
    },
    signal,
  );
  return markTemporaryProjects(projected);
}
