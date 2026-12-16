// Small values of one host that the device keeps beside its chat pages and replica, so an offline launch has
// them: Trustme's agents, people and automations (the Dashboard) and the Work card's last `work.state`.
// One value per name under `opencode-kept:<host>:<name>`, in the same files as the pages (cache/tail-storage.ts),
// so they follow the same rules: private to the device, outside Android's backup, cleared with the host.
//
// Each value is stamped with the person it was read for (Trustme's signed-in person; no person for Hoorse). A
// value read for another person is never returned: it is removed instead.
import { sweepStorage, type TailStorage } from "./tail-store";

export const KEPT_PREFIX = "opencode-kept:";
const KEPT_VERSION = 1;
/** One value's size cap in characters: a larger one is not kept (the Dashboard's lists are far below). */
export const KEPT_CHARS = 512 * 1024;

const keptKey = (host: string, name: string) => `${KEPT_PREFIX}${host}:${name}`;

/** One host's kept values. `person` is who the host's answers are for now, when it is known. */
export interface KeptStore {
  load<Value>(name: string, person: string | undefined): Promise<Value | null>;
  save(name: string, value: unknown, person: string | undefined): Promise<void>;
  /** Removes every value of the host. */
  clear(): Promise<void>;
}

export function createKeptStore(storage: TailStorage, host: string): KeptStore {
  const prefix = keptKey(host, "");
  // One writer at a time, in order: a save and a clear never interleave.
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <Value>(run: () => Promise<Value>): Promise<Value> => {
    const pending = tail.then(run);
    tail = pending.catch(() => undefined);
    return pending;
  };
  return {
    load: (name, person) =>
      serialize(async () => {
        const key = keptKey(host, name);
        const raw = await storage.getItem(key);
        if (raw === null) return null;
        try {
          const entry = JSON.parse(raw) as { v?: unknown; person?: unknown; data?: unknown };
          const forPerson = typeof entry.person === "string" ? entry.person : undefined;
          if (entry.v === KEPT_VERSION && "data" in entry && (forPerson === undefined || person === undefined || forPerson === person))
            return entry.data as never;
        } catch {
          // Unreadable: removed below.
        }
        await storage.removeMany([key]);
        return null;
      }).catch(() => null),
    save: (name, value, person) =>
      serialize(async () => {
        const text = JSON.stringify({ v: KEPT_VERSION, ...(person !== undefined ? { person } : {}), data: value });
        if (text.length > KEPT_CHARS) {
          await storage.removeMany([keptKey(host, name)]);
          return;
        }
        await storage.setMany({ [keptKey(host, name)]: text });
      }),
    clear: () =>
      serialize(async () => {
        const keys = await storage.getAllKeys();
        const own = keys.filter((key) => key.startsWith(prefix));
        if (own.length) await storage.removeMany(own);
      }),
  };
}

/** Removes the values of every host `saved` does not name (tail-store.ts `sweepStorage`). */
export async function sweepKept(storage: TailStorage, saved: () => readonly string[]): Promise<void> {
  await sweepStorage(storage, KEPT_PREFIX, saved);
}
