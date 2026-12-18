import type { Plugin } from "@opencode/plugin";
import { workCache, type WorkCache } from "../work/cache";
import { ghStatus, type GhFailure } from "../work/gh";
import { folderRepos, type FolderRepos } from "../work/search";
import { fileTokenStatus, knownGhStatus } from "./gql";
import { createReader, KEPT_SLOTS, type BoardReader } from "./reader";
import { BOARD, type GhStatus } from "./shared";

/** What the Board's readers and writers stand on; tests replace any of it. */
export interface BoardDeps {
  ghStatus: (signal?: AbortSignal) => Promise<GhStatus>;
  now: () => number;
  reader: BoardReader;
  cache: WorkCache;
  folderRepos: FolderRepos;
}

export interface BoardDepsOptions {
  ghStatus?: (signal?: AbortSignal) => Promise<GhStatus>;
  now?: () => number;
  cache?: WorkCache;
  folderRepos?: FolderRepos;
}

const failuresKey = Symbol.for("opencode-improved.board.failures.v1");
const globals = globalThis as typeof globalThis & { [failuresKey]?: Map<string, GhFailure> };

/**
 * The deps the plugin runs the Board on: the RPCs of every Location, and the background refresh, are built
 * by this, so they share one cache and the reason a read failed. `storage` is the plugin's.
 */
export function createBoardDeps(
  ctx: Pick<Plugin.Context, "storage">,
  options: BoardDepsOptions = {},
): BoardDeps {
  const cache = options.cache ?? workCache();
  // Every Location registers this area; the reason a read failed is remembered for all of them.
  const failures = (globals[failuresKey] ??= new Map());
  return {
    // Known once it has answered, and across a restart: a read doesn't wait on `gh auth status` (0.7 s).
    // With the settings file's token in use there is no gh to ask.
    ghStatus: options.ghStatus ?? fileTokenStatus(knownGhStatus(ghStatus, ctx.storage)),
    now: options.now ?? Date.now,
    // A view polling once a minute gets the last reading at once and a new one behind it.
    // The last reading of the project and of My work outlives a restart, in plugin storage.
    reader: createReader(cache, failures, {
      now: options.now,
      reuseMs: BOARD.pollMs,
      keep: { storage: ctx.storage, slots: KEPT_SLOTS },
    }),
    cache,
    folderRepos: options.folderRepos ?? folderRepos(),
  };
}
