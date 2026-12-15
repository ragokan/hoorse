import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";

export interface MarkRow {
  sessionID: string;
  pinnedAt: number | null;
  doneStay: number | null;
}

export interface MarkVersion {
  epoch: string;
  revision: number;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function marksDirectory(folder: string) {
  return resolve(folder, "../marks");
}

export function marksSource(directory: string, file: string, registration: string) {
  return {
    path: join(directory, `source-${digest(resolve(file))}`),
    prefix: digest(registration),
  };
}

export function prepareMarksSnapshot(db: Database) {
  const version = db.query<MarkVersion, []>("SELECT epoch, revision FROM state WHERE id = 1");
  const rows = db.query<MarkRow, []>("SELECT sessionID, pinnedAt, doneStay FROM marks");
  return db.transaction(() => {
    const { epoch, revision } = version.get()!;
    return { epoch, revision, rows: rows.all() };
  }).deferred;
}

/** Read committed rows for a locally verified registration. No writer opens in the daemon. */
export async function readRegisteredMarks(folder: string, file: string, registration: string) {
  const directory = marksDirectory(folder);
  const { path, prefix } = marksSource(directory, file, registration);
  const source = await readFile(path, "utf8");
  const name = source.slice(prefix.length);
  if (!source.startsWith(prefix) || !/^[0-9a-f]{64}\.sqlite$/.test(name)) return;
  using db = new Database(join(directory, name), { readonly: true });
  return prepareMarksSnapshot(db)();
}
