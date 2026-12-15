// Where the shared cache lives (docs/caching.md). Kept free of Bun-only imports: the OpenCode test
// harness reads it too.

import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** `HOORSE_CACHE_DIR`, or `~/.cache/hoorse`. */
export function cacheRoot(env: NodeJS.ProcessEnv = process.env) {
  return env.HOORSE_CACHE_DIR ? resolve(env.HOORSE_CACHE_DIR) : join(homedir(), ".cache/hoorse");
}

/** The gate's lock, run records and trees. Builds and tools live in the shared cache. */
export const CI_CACHE = join(homedir(), ".cache/hoorse-ci");
