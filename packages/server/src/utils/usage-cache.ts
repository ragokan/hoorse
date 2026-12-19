import { Database } from "bun:sqlite";

export const USAGE_MAX_AGE_MS = 5 * 60_000;
export const USAGE_REFRESH_AFTER_MS = 60_000;
/** How long a failure the caller names (`backOff`) is answered again without asking upstream. */
export const USAGE_UNAVAILABLE_BACKOFF_MS = 10 * 60_000;

type Reading<T> = { value: T; stale: boolean } | null;
interface Row {
  value: string;
  at: number;
}

function open(file: string) {
  const db = new Database(file, { create: true });
  db.run(
    "CREATE TABLE IF NOT EXISTS usage_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER)",
  );
  return db;
}

/** Usage readings in the daemon's own SQLite file, so every client and restart shares the last answer. */
export class UsageCache {
  private readonly db: Database;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  // The last failure of a key that asked to back off, in memory only: a restart asks upstream once.
  private readonly failures = new Map<string, { at: number; error: unknown }>();

  constructor(
    file: string,
    private readonly now = () => Date.now(),
  ) {
    try {
      this.db = open(file);
    } catch {
      // A file that is not a database costs this run its stored readings, and no more.
      this.db = open(":memory:");
    }
  }

  close() {
    this.db.close();
  }

  forget(key: string) {
    this.db.run("DELETE FROM usage_cache WHERE key = ?", [key]);
  }

  /**
   * The stored reading while it is under USAGE_MAX_AGE_MS old (USAGE_REFRESH_AFTER_MS for a
   * `refresh`), else `fetch`'s value, stored; callers during a call share it. A failed `fetch`
   * answers the last stored reading as stale, or throws with none. A null value deletes the row;
   * when `keep` says no, the value is answered but not stored. A failure `backOff.when` accepts
   * stands for `backOff.ms` (USAGE_REFRESH_AFTER_MS for a `refresh`): the reads in that time answer
   * as a failed `fetch` does, without calling it.
   */
  async read<T>(
    key: string,
    fetch: () => Promise<T | null>,
    {
      refresh,
      keep = () => true,
      backOff,
    }: {
      refresh?: boolean;
      keep?: (value: T) => boolean;
      backOff?: { ms: number; when: (error: unknown) => boolean };
    } = {},
  ): Promise<Reading<T>> {
    const row = this.db
      .query<Row, [string]>("SELECT value, at FROM usage_cache WHERE key = ?")
      .get(key);
    // This class wrote the row with JSON.stringify of a T; JSON.parse never yields undefined.
    const stored: T | undefined = row ? JSON.parse(row.value) : undefined;
    const maxAge = refresh ? USAGE_REFRESH_AFTER_MS : USAGE_MAX_AGE_MS;
    // Compared both ways: a clock set back leaves a stored time ahead of now.
    if (row && stored !== undefined && Math.abs(this.now() - row.at) < maxAge)
      return { value: stored, stale: false };
    const failure = this.failures.get(key);
    if (
      failure &&
      backOff &&
      Math.abs(this.now() - failure.at) < (refresh ? Math.min(maxAge, backOff.ms) : backOff.ms)
    ) {
      if (stored) return { value: stored, stale: true };
      throw failure.error;
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a key names one value type for every caller; a Map keyed by string cannot say so.
    let pending = this.inFlight.get(key) as Promise<Reading<T>> | undefined;
    if (!pending) {
      pending = (async () => {
        try {
          const value = await fetch();
          this.failures.delete(key);
          if (value === null) this.forget(key);
          else if (keep(value))
            this.db.run("REPLACE INTO usage_cache VALUES (?, ?, ?)", [
              key,
              JSON.stringify(value),
              this.now(),
            ]);
          return value && { value, stale: false };
        } catch (error) {
          if (backOff?.when(error)) this.failures.set(key, { at: this.now(), error });
          if (stored) return { value: stored, stale: true };
          throw error;
        }
      })().finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, pending);
    }
    return pending;
  }
}
