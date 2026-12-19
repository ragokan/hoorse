import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { prepareMarksSnapshot, type MarkRow, type MarkVersion } from "./marks-local";

export type MarkAction =
  | { op: "pin.set"; pinned: boolean }
  | { op: "pin.move"; pinnedAt: number }
  | { op: "done.set"; stay: number };

interface Cleanup {
  op: "clear";
  pin: boolean;
  atRevision: number;
}

type StoredMark = MarkRow & { revision: number };

export interface MarkChange extends MarkVersion {
  change: MarkRow;
}

export function openMarksStore(file: string) {
  const db = new Database(file);
  try {
    db.exec(`
      PRAGMA busy_timeout = 750;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS marks (
        sessionID TEXT PRIMARY KEY, pinnedAt REAL, doneStay REAL, revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS state (
        id INTEGER PRIMARY KEY CHECK (id = 1), epoch TEXT NOT NULL,
        revision INTEGER NOT NULL, lastSessionID TEXT
      );
    `);
    db.run("INSERT OR IGNORE INTO state (id, epoch, revision) VALUES (1, ?, 0)", [randomUUID()]);
    const epoch = db
      .query<{ epoch: string }, []>("SELECT epoch FROM state WHERE id = 1")
      .get()!.epoch;
    const row = db.query<StoredMark, [string]>("SELECT * FROM marks WHERE sessionID = ?");
    const pins = db.query<{ count: number; top: number | null }, []>(
      "SELECT count(*) AS count, max(pinnedAt) AS top FROM marks WHERE pinnedAt IS NOT NULL",
    );
    const version = db.query<{ revision: number }, []>("SELECT revision FROM state WHERE id = 1");
    const advance = db.query<{ revision: number }, [string]>(
      "UPDATE state SET revision = revision + 1, lastSessionID = ? WHERE id = 1 RETURNING revision",
    );
    const latest = db.query<MarkRow & { revision: number }, [number]>(`
      SELECT lastSessionID AS sessionID, state.revision, pinnedAt, doneStay
      FROM state LEFT JOIN marks ON marks.sessionID = state.lastSessionID
      WHERE state.revision > ?
    `);
    const save = db.query("INSERT OR REPLACE INTO marks VALUES (?, ?, ?, ?)");
    const drop = db.query("DELETE FROM marks WHERE sessionID = ?");
    const revision = () => version.get()!.revision;

    function newPinRank() {
      const { count, top } = pins.get()!;
      return count >= 20 ? null : Math.max(Date.now(), (top ?? 0) + 1);
    }

    // SQLite serializes writers across processes. The cap read, rank write and revision are one
    // commit; a failed write must not publish a revision or consume the final slot.
    const apply = db.transaction(
      (sessionID: string, action: MarkAction | Cleanup): MarkChange | null | undefined => {
        const previous = row.get(sessionID);
        const wasPinned = previous?.pinnedAt ?? null;
        const wasDone = previous?.doneStay ?? null;
        let pinnedAt = wasPinned;
        let doneStay = wasDone;
        switch (action.op) {
          case "pin.set":
            if (!action.pinned) {
              pinnedAt = null;
              break;
            }
            pinnedAt ??= newPinRank();
            // Return a cap refusal to the caller: Bun can wrap errors from this transaction.
            if (pinnedAt === null) return null;
            break;
          case "pin.move":
            if (pinnedAt !== null) pinnedAt = action.pinnedAt;
            break;
          case "done.set":
            doneStay = action.stay;
            break;
          case "clear":
            if (previous?.revision !== action.atRevision) return undefined;
            if (action.pin) pinnedAt = null;
            doneStay = null;
            break;
        }
        if (pinnedAt === wasPinned && doneStay === wasDone) return undefined;
        const next = advance.get(sessionID)!.revision;
        if (pinnedAt === null && doneStay === null) drop.run(sessionID);
        else save.run(sessionID, pinnedAt, doneStay, next);
        return { epoch, revision: next, change: { sessionID, pinnedAt, doneStay } };
      },
    );

    return {
      epoch,
      revision,
      changeSince(previous: number): MarkChange | undefined {
        const current = latest.get(previous);
        if (!current) return undefined;
        const { revision: next, ...change } = current;
        return { epoch, revision: next, change };
      },
      row: (sessionID: string) => row.get(sessionID),
      snapshot: prepareMarksSnapshot(db),
      apply: apply.immediate,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
