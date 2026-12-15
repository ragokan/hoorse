import { projectRows } from "opencode-improved/project-projection";
import type { OpenCodeConnection, OpenCodeEndpoint } from "./connection.js";
import { nativeResponse } from "./response.js";

export { createProjectFolderProbe } from "opencode-improved/project-projection";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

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
      return worktrees.body.encoding === "json" ? record(worktrees.body.data)?.data : undefined;
    },
    signal,
  );
}
