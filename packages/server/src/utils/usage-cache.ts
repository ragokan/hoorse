import { Database } from "bun:sqlite";

export const USAGE_MAX_AGE_MS = 5 * 60_000;
export const USAGE_REFRESH_AFTER_MS = 60_000;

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
   * when `keep` says no, the value is answered but not stored.
   */
  async read<T>(
    key: string,
    fetch: () => Promise<T | null>,
    { refresh, keep = () => true }: { refresh?: boolean; keep?: (value: T) => boolean } = {},
  ): Promise<Reading<T>> {
    const row = this.db
      .query("SELECT value, at FROM usage_cache WHERE key = ?")
      .get(key) as Row | null;
    const stored = row && (JSON.parse(row.value) as T);
    const maxAge = refresh ? USAGE_REFRESH_AFTER_MS : USAGE_MAX_AGE_MS;
    // Compared both ways: a clock set back leaves a stored time ahead of now.
    if (row && Math.abs(this.now() - row.at) < maxAge) return { value: stored as T, stale: false };
    let pending = this.inFlight.get(key) as Promise<Reading<T>> | undefined;
    if (!pending) {
      pending = (async () => {
        try {
          const value = await fetch();
          if (value === null) this.forget(key);
          else if (keep(value))
            this.db.run("REPLACE INTO usage_cache VALUES (?, ?, ?)", [
              key,
              JSON.stringify(value),
              this.now(),
            ]);
          return value && { value, stale: false };
        } catch (error) {
          if (stored) return { value: stored, stale: true };
          throw error;
        }
      })().finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, pending);
    }
    return pending;
  }
}
