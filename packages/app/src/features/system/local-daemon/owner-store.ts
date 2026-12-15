// The file calls are the nshm's (files.ts), so the record is written 0600. ArkType builds no schema at run time
// here (only the precompiled protocol validators), so OwnerRecordSchema is checked by hand with the same rules:
// `DaemonLockObservationSchema.pick("pid", "startedAt")` (pid a positive safe integer) or null, and
// undeclared keys removed (arktype.config's `onUndeclaredKey: "delete"`).
import { join } from "path";
import { tempPathFor, type DaemonFiles } from "./files";

/**
 * The daemon this app started, persisted so a launch after a crash adopts it. `daemon` is null
 * while the start runs: then any daemon whose lock was stamped inside the start window is this
 * app's. Its startedAt names the launch, which the daemons a restart starts in its place keep.
 */
const OWNER_FILENAME = "local-daemon-owner.json";

export interface OwnerRecord {
  home: string;
  spawnedAt: string;
  daemon: { pid: number; startedAt: string } | null;
}

export interface OwnerStore {
  read(): Promise<OwnerRecord | null>;
  write(record: OwnerRecord | null): Promise<void>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** `OwnerRecordSchema(value)`: the record with its declared keys, or null. */
export function parseOwnerRecord(value: unknown): OwnerRecord | null {
  if (!isObject(value)) return null;
  const { home, spawnedAt, daemon } = value;
  if (typeof home !== "string" || typeof spawnedAt !== "string") return null;
  if (daemon === null) return { home, spawnedAt, daemon: null };
  if (!isObject(daemon) || !isPositiveSafeInteger(daemon.pid) || typeof daemon.startedAt !== "string") return null;
  return { home, spawnedAt, daemon: { pid: daemon.pid, startedAt: daemon.startedAt } };
}

export function createOwnerStore(userDataPath: string, files: DaemonFiles): OwnerStore {
  const filePath = join(userDataPath, OWNER_FILENAME);
  return {
    async read(): Promise<OwnerRecord | null> {
      try {
        const raw = await files.readTextFile(filePath);
        if (raw === null) return null;
        return parseOwnerRecord(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    async write(record: OwnerRecord | null): Promise<void> {
      if (!record) {
        await files.removeFile(filePath);
        return;
      }
      await files.makeDir(userDataPath);
      const tempPath = tempPathFor(filePath);
      await files.writeTextFile(tempPath, `${JSON.stringify(record, null, 2)}\n`, 0o600);
      await files.rename(tempPath, filePath);
    },
  };
}
