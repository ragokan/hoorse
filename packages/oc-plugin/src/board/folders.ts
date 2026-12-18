// `board.folders`: which GitHub repositories each folder holds, for Start session. The folders are read
// through the Work card's discovery (the work tree first, then nested checkouts), cached five minutes.
import { isAbsolute } from "node:path";
import { mapBounded } from "../shared/bounded";
import { until } from "../work/search";
import type { BoardDeps } from "./deps";
import { BOARD, type BoardFoldersRequest, type BoardFoldersResponse } from "./shared";

/** The call is bounded below the RPC's 20 s; a folder not scanned by then is left out and scans on. */
export const FOLDERS_BUDGET_MS = 15_000;
const POOL = 6;

export async function readFolders(
  deps: BoardDeps,
  request: BoardFoldersRequest,
  signal?: AbortSignal,
  budgetMs: number = FOLDERS_BUDGET_MS,
): Promise<BoardFoldersResponse> {
  const budget = AbortSignal.timeout(budgetMs);
  const bounded = signal ? AbortSignal.any([signal, budget]) : budget;
  const gh = await until(bounded, deps.ghStatus(bounded), "ok" as const);
  if (gh !== "ok") return { gh, repos: {} };
  const folders = [...new Set(request.folders)].filter((folder) => isAbsolute(folder));
  const repos: Record<string, string[]> = {};
  await until(
    bounded,
    mapBounded(folders.slice(0, BOARD.maxFolders), POOL, async (folder) => {
      const found = await deps.folderRepos(folder).catch(() => undefined);
      if (found && !bounded.aborted) repos[folder] = found.map((repo) => repo.toLowerCase());
    }),
    undefined,
  );
  return { gh, repos: { ...repos } };
}
