// The file calls the owner record and the desktop settings make: Node's `fs/promises` in the source,
// the `hoorse-local-daemon` nshm here (`HoorseLocalDaemon` has these methods). NSH's `fs/promises`
// writes no permission bits, and the owner record is the user's alone (mode 0600).
export interface DaemonFiles {
  /** The file's text, or null when there is none (ENOENT); rejects otherwise. */
  readTextFile(path: string): Promise<string | null>;
  /** Writes the file, replacing one there, with `mode` when given. */
  writeTextFile(path: string, text: string, mode?: number | null): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** `rm(path, { force: true })`. */
  removeFile(path: string): Promise<void>;
  /** `mkdir(path, { recursive: true })`. */
  makeDir(path: string): Promise<void>;
}

/** The temporary file a write goes through before its rename (`<file>.tmp.<pid>.<uuid>` in the source). */
export function tempPathFor(filePath: string): string {
  return `${filePath}.tmp.${crypto.randomUUID()}`;
}

