// Where the chat pages and replicas live (tail-store.ts, replica-store.ts):
//
// - every host with a data folder (the Mac, iOS, Android and the web): one file per entry under the app's data
//   directory (`fs/promises`, a folder only its owner enters), read only when its chat opens, with 16 MB per host. NSH grants native
//   files on iOS and Android too (access.rs `native_files`), so phones keep their pages
//   off NSH Storage, which holds 5 MB for the whole app and shares it with settings, hosts and drafts; the web's folder is
//   the browser's origin-private file system, and its calls run one at a time (`fileTails` `oneAtATime`);
// - headless runs and a platform without a data folder: NSH Storage with a phone's budget.
//
// Storage also backs the files when they refuse a call (no grant, or no files on the platform): the
// rest of the session keeps its pages in Storage with a phone's budget, so the 5 MB is never filled by
// pages it cannot hold. The pages Storage kept before move to the files on first use.
import fs from "fs/promises";
import { platform, Storage } from "nsh";
import process from "process";
import { REPLICA_CHARS } from "./replica-store";
import { TAIL_CHARS, type Budget, type TailStorage } from "./tail-store";

/** A phone's budget per host in NSH Storage (5 MB per app, shared with settings, hosts and drafts); one page is at most this too. */
export const PHONE_TAIL_CHARS = 1024 * 1024;
/** Replicas share the same 5 MB with every host's pages, settings and drafts. */
export const STORAGE_REPLICA_CHARS = 256 * 1024;

/**
 * What a device keeps of all its hosts together, pages, replicas and kept values: 100 MiB of characters (about
 * bytes, the values being JSON). A host's share is this over the number of hosts, split as below; each part is
 * also held to its own usual cap, so one host alone keeps no more than before.
 */
export const CACHE_BUDGET_CHARS = 100 * 1024 * 1024;
export const PAGES_SHARE = 0.7;
export const REPLICA_SHARE = 0.15;
export const KEPT_SHARE = 0.15;

/** One host's `part` of the device budget while `hosts` share it (called at each save, so a host added shrinks the rest). */
export function hostShare(usual: Budget, part: number, hosts: () => number): () => number {
  return () => Math.min(typeof usual === "function" ? usual() : usual, Math.floor((CACHE_BUDGET_CHARS * part) / Math.max(1, hosts())));
}

/** A device's page store and the budgets it applies now: they change when the files give way to Storage. */
export interface DeviceTails {
  storage: TailStorage;
  chars(): number;
  replicaChars(): number;
}

/** An in-memory store (tests, fixtures). */
export function memoryTailStorage(): TailStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: async (key) => values.get(key) ?? null,
    getAllKeys: async () => [...values.keys()],
    setMany: async (entries) => {
      for (const [key, value] of Object.entries(entries)) values.set(key, value);
    },
    removeMany: async (keys) => {
      for (const key of keys) values.delete(key);
    },
  };
}

/** NSH Storage: every key carries the tail store's own prefix. */
export function storageTailStorage(): TailStorage {
  return {
    getItem: (key) => Storage.getItem(key),
    getAllKeys: () => Storage.keys(),
    setMany: async (entries) => {
      for (const [key, value] of Object.entries(entries)) await Storage.setItem(key, value);
    },
    removeMany: async (keys) => {
      for (const key of keys) await Storage.removeItem(key);
    },
  };
}

const missing = (error: unknown) => (error as { code?: string } | null)?.code === "ENOENT";
const refused = (error: unknown) =>
  ["ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "ERR_ACCESS_DENIED"].includes((error as { code?: string } | null)?.code ?? "");
// The keys the tail and replica stores write (their prefixes), the only ones the migration moves.
const CACHE_KEY = /^opencode-(tails|replica|kept):/;

/** The `fs/promises` calls a file store makes. */
export type TailFiles = Pick<typeof fs, "mkdir" | "readFile" | "writeFile" | "readdir" | "unlink">;

/**
 * One file per key in `dir`, with NSH Storage as the fallback (see the header). Every call runs on the
 * files until one is refused; then on Storage for the rest of the session, with Storage's budgets.
 * `oneAtATime` runs the file calls one after another: NSH's web runtime holds its whole 64 MiB file budget while
 * a read runs (nsh-core runtime/fs.rs `read`), so a launch's replica, kept-value and index reads made together fail.
 */
export function fileTails(options: { dir: string; storage: TailStorage; files?: TailFiles; oneAtATime?: boolean }): DeviceTails {
  const { dir, storage } = options;
  const files = options.files ?? fs;
  let onStorage = false;
  let last: Promise<unknown> = Promise.resolve();
  let moved: Promise<void> | undefined;
  let made: Promise<unknown> | undefined;
  const ready = () =>
    (made ??= files.mkdir(dir, { recursive: true, mode: 0o700 }).catch((error: unknown) => {
      made = undefined;
      throw error;
    }));
  const file = (key: string) => `${dir}/${encodeURIComponent(key)}`;
  const onFiles: TailStorage = {
    async getItem(key) {
      try {
        return await files.readFile(file(key), "utf8");
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async getAllKeys() {
      try {
        return (await files.readdir(dir)).map((name) => decodeURIComponent(String(name)));
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
    async setMany(entries) {
      await ready();
      for (const [key, value] of Object.entries(entries)) await files.writeFile(file(key), value);
    },
    async removeMany(keys) {
      for (const key of keys) {
        try {
          await files.unlink(file(key));
        } catch (error) {
          if (!missing(error)) throw error;
        }
      }
    },
  };
  // Storage's pages move to the files, key by key. A key that does not move stays in Storage (the next
  // launch tries again), and a refused call rethrows so the session falls back.
  async function move() {
    const keys = await storage.getAllKeys().catch(() => [] as readonly string[]);
    for (const key of keys.filter((name) => CACHE_KEY.test(name))) {
      try {
        const value = await storage.getItem(key);
        if (value !== null) await onFiles.setMany({ [key]: value });
        await storage.removeMany([key]);
      } catch (error) {
        if (refused(error)) throw error;
      }
    }
  }
  function run<Value>(call: (backend: TailStorage) => Promise<Value>): Promise<Value> {
    if (!options.oneAtATime) return attempt(call);
    const next = last.then(() => attempt(call));
    last = next.catch(() => undefined);
    return next;
  }
  async function attempt<Value>(call: (backend: TailStorage) => Promise<Value>): Promise<Value> {
    if (onStorage) return call(storage);
    try {
      moved ??= move();
      await moved;
      return await call(onFiles);
    } catch (error) {
      if (!refused(error)) throw error;
      onStorage = true;
      moved = undefined;
      return call(storage);
    }
  }
  return {
    storage: {
      getItem: (key) => run((backend) => backend.getItem(key)),
      getAllKeys: () => run((backend) => backend.getAllKeys()),
      setMany: (entries) => run((backend) => backend.setMany(entries)),
      removeMany: (keys) => run((backend) => backend.removeMany(keys)),
    },
    chars: () => (onStorage ? PHONE_TAIL_CHARS : TAIL_CHARS),
    replicaChars: () => (onStorage ? STORAGE_REPLICA_CHARS : REPLICA_CHARS),
  };
}

/**
 * This device's store and its budgets, or null where pages can't be kept: a host with a data folder
 * (`process.dataDir`) keeps them in files; with none, the web and the phones keep them in NSH Storage
 * with a phone's budget, and headless desktop runs keep none, quietly.
 */
export function deviceTailStorage(dataDir: string | null = process.dataDir, os: string = platform.os): DeviceTails | null {
  if (dataDir) return fileTails({ dir: "${dataDir}/opencode-tails", storage: storageTailStorage(), oneAtATime: os === "web" });
  if (os !== "web" && os !== "ios" && os !== "android") return null;
  return {
    storage: storageTailStorage(),
    chars: () => PHONE_TAIL_CHARS,
    replicaChars: () => STORAGE_REPLICA_CHARS,
  };
}
