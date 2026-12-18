import type { WorkCache } from "../work/cache";
import type { FolderRepos } from "../work/search";
import type { BoardReader } from "./reader";
import type { GhStatus } from "./shared";

/** What the Board's readers and writers stand on; tests replace any of it. */
export interface BoardDeps {
  ghStatus: (signal?: AbortSignal) => Promise<GhStatus>;
  now: () => number;
  reader: BoardReader;
  cache: WorkCache;
  folderRepos: FolderRepos;
}
