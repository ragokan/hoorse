import { projectRows } from "hoorse-oc-plugin/project-projection";
import type { OpenCodeConnection, OpenCodeEndpoint } from "./connection.js";
import { nativeResponse } from "./response.js";
import { isRecord } from "@hoorse/protocol/guards";

export { createProjectFolderProbe } from "hoorse-oc-plugin/project-projection";

/** Keep unknown native shapes and unreadable worktree inventories rather than hiding user data. */
export function projectListProjection(
  rows: readonly unknown[],
  connection: OpenCodeConnection,
  endpoint: OpenCodeEndpoint,
  signal?: AbortSignal,
): Promise<readonly unknown[]> {
  return projectRows(
    rows,
    async (projectID, readSignal) => {
      const response = await connection.fetch(
        endpoint,
        `/api/worktree?projectID=${encodeURIComponent(projectID)}`,
        { signal: readSignal },
      );
      if (!response.ok) return undefined;
      const worktrees = await nativeResponse(response, false);
      return worktrees.body.encoding === "json" && isRecord(worktrees.body.data)
        ? worktrees.body.data.data
        : undefined;
    },
    signal,
  );
}
