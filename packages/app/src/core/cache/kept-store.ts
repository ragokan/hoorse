// Small values of one host that the device keeps beside its chat pages and replica, so an offline launch has
// them: Trustme's agents, people and automations (the Dashboard) and the Work card's last `work.state`.
// One value per name under `opencode-kept:<host>:<name>`, in the same files as the pages (cache/tail-storage.ts),
// so they follow the same rules: private to the device, outside Android's backup, cleared with the host.
//
// Each value is stamped with the person it was read for (Trustme's signed-in person; no person for Hoorse). A
// value read for another person is never returned: it is removed instead.
import { budgetOf, sweepStorage, type Budget, type TailStorage } from "./tail-store";

export const KEPT_PREFIX = "opencode-kept:";
const KEPT_VERSION = 1;
/** One value's size cap in characters: a larger one is not kept (the Dashboard's lists are far below). */
export const KEPT_CHARS = 512 * 1024;
/** One host's values together: at most this many, and this many characters. The least recently saved go first. */
export const KEPT_ENTRIES = 64;
export const KEPT_TOTAL_CHARS = 4 * 1024 * 1024;

/** The saved names with when and how big: the one value a save reads to know what to evict. */
type KeptIndex = Record<string, { at: number; chars: number }>;

const keptKey = (host: string, name: string) => `${KEPT_PREFIX}${host}:${name}`;

/** One host's kept values. `person` is who the host's answers are for now, when it is known. */
export interface KeptStore {
  load<Value>(name: string, person: string | undefined): Promise<Value | null>;
  save(name: string, value: unknown, person: string | undefined): Promise<void>;
  /** Removes every value of the host. */
  clear(): Promise<void>;
}

export function createKeptStore(storage: TailStorage, host: string, chars?: Budget, now: () => number = Date.now): KeptStore {
  const prefix = keptKey(host, "");
  const indexKey = keptKey(host, ".index");
  const limit = budgetOf(chars, KEPT_TOTAL_CHARS);
  const readIndex = async (): Promise<KeptIndex> => {
    try {
      const parsed = JSON.parse((await storage.getItem(indexKey)) ?? "{}") as unknown;
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as KeptIndex) : {};
    } catch {
      return {};
    }
  };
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
        const index = await readIndex();
        if (name in index) {
          delete index[name];
          await (Object.keys(index).length ? storage.setMany({ [indexKey]: JSON.stringify(index) }) : storage.removeMany([indexKey]));
        }
        return null;
      }).catch(() => null),
    save: (name, value, person) =>
      serialize(async () => {
        const text = JSON.stringify({ v: KEPT_VERSION, ...(person !== undefined ? { person } : {}), data: value });
        const index = await readIndex();
        const evicted: string[] = [];
        if (text.length > KEPT_CHARS || text.length > limit()) {
          if (!(name in index)) return;
          delete index[name];
          evicted.push(name);
        } else {
          index[name] = { at: now(), chars: text.length };
          // Over the count or the characters: the least recently saved go, never the one just saved.
          const byAge = Object.entries(index).filter(([other]) => other !== name).sort((a, b) => a[1].at - b[1].at);
          let total = Object.values(index).reduce((sum, entry) => sum + entry.chars, 0);
          while (byAge.length && (byAge.length + 1 > KEPT_ENTRIES || total > limit())) {
            const [oldest, entry] = byAge.shift()!;
            delete index[oldest];
            total -= entry.chars;
            evicted.push(oldest);
          }
        }
        if (text.length <= KEPT_CHARS && text.length <= limit()) await storage.setMany({ [keptKey(host, name)]: text, [indexKey]: JSON.stringify(index) });
        else await storage.setMany({ [indexKey]: JSON.stringify(index) });
        if (evicted.length) await storage.removeMany(evicted.map((gone) => keptKey(host, gone)));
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
