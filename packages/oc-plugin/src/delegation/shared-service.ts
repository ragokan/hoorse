import { sharedPool } from "../../test-utils/shared-fixture.js";
import { startService, type FixtureOptions } from "./fixture-service.js";

/**
 * The delegation fixture's service, shared by a file's cases (see sharedPool): each case still
 * gets its own fake model, scripts and counts, and a Location (directory) of its own.
 *
 *     const shared = sharedServices(); // top level, once per file
 *     const service = await shared({ subagentDepth: 1 }); // in a case, for startService
 *     try { ... } finally { await shared.release(service); }
 *
 * A case that restarts, reads the logs, holds a gate or checks startup uses `shared.fresh`.
 */
export function sharedServices() {
  return sharedPool<Awaited<ReturnType<typeof startService>>, FixtureOptions>({
    start: startService,
    key: (options) => JSON.stringify(options ?? {}, (_, value) => sorted(value)),
    close: (fixture) => fixture.close(),
    reset: (fixture) => fixture.reset(),
    quiesce: (fixture) => fixture.quiesce(),
  });
}

export type { FixtureOptions };

/** Options that differ only in key order are the same options. */
function sorted(value: unknown) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}
