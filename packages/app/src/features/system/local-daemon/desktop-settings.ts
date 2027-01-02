// `desktop-settings.json` in the app's data folder, through the nshm's file calls (files.ts).
// Only `daemon.runWhileOpen` is read and written. Every other key stays where it is, and a level that
// isn't an object reads as an empty one: a person may edit the file.
import { isRecord } from "@hoorse/protocol/guards";
import { join } from "path";
import { tempPathFor, type DaemonFiles } from "./files";

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

export function createRunWhileOpenSetting({
  userDataPath,
  files,
  fallback,
}: {
  userDataPath: string;
  files: DaemonFiles;
  /** The beta runs its own daemon unless the user turns it off. */
  fallback: boolean;
}) {
  const filePath = join(userDataPath, "desktop-settings.json");
  let pending: Promise<unknown> = Promise.resolve();

  /** One read or write at a time, so the first launch's default file never overwrites a switch. */
  function queued<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation, operation);
    pending = result;
    return result;
  }

  async function write(document: Record<string, unknown>, runWhileOpen: boolean): Promise<void> {
    const settings = record(document.settings);
    const daemon = { ...record(settings.daemon), runWhileOpen };
    const next = { ...document, version: 1, settings: { ...settings, daemon } };
    await files.makeDir(userDataPath);
    const tempPath = tempPathFor(filePath);
    await files.writeTextFile(tempPath, `${JSON.stringify(next, null, 2)}\n`);
    await files.rename(tempPath, filePath);
  }

  /** Writes the default file when there is none; rejects a file that is not JSON. */
  async function read(): Promise<{ document: Record<string, unknown>; runWhileOpen: boolean }> {
    const text = await files.readTextFile(filePath);
    if (text === null) await write({}, fallback);
    const document = record(JSON.parse(text ?? "{}"));
    const saved = record(record(document.settings).daemon).runWhileOpen;
    return { document, runWhileOpen: typeof saved === "boolean" ? saved : fallback };
  }

  return {
    get: () => queued(async () => (await read()).runWhileOpen),
    /** Saves the value; true when it differs from the one that was there. */
    set: (runWhileOpen: boolean) =>
      queued(async () => {
        const current = await read();
        await write(current.document, runWhileOpen);
        return current.runWhileOpen !== runWhileOpen;
      }),
  };
}
