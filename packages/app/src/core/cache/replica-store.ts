// The cold-start replica: one bounded value per host holding the last synced session catalog, the pending
// permission/form cards, and the sidebar/folder reads (projects, hidden projects, control folder
// and folder identities), so a cold start (online or offline) shows the host's sessions, groups
// and waits-for-you cards from the previous run instead of empty states until the host answers.
// The chat pages are the tail store's (cache/tail-store.ts): with the catalog seeded, a kept
// page's `time.updated` confirms at once and the page shows. The first real sync replaces the
// seed wholesale; changing the host's saved address, identity or password clears it (core.ts).
import type { CatalogProject, FormInfo, PermissionRequest, SessionInfo } from "../types";
import type { SidebarFolderIdentity } from "../model/tree";
import { sweepStorage, type Budget, type TailStorage } from "./tail-store";

/** How much catalog a cold start keeps. */
export const REPLICA_CATALOG = 500;
/** The stored value's size cap in characters (native): one value a cold start parses whole. */
export const REPLICA_CHARS = 1536 * 1024;
/**
 * What is loaded is not checked again: raise this whenever a saved shape changes (a field of the envelope, or of a session,
 * project, folder or pending card the app reads), and what an older build saved is ignored.
 */
export const REPLICA_VERSION = 3;

const REPLICA_PREFIX = "opencode-replica:";
/**
 * The v3 key keeps the version in the name: v2 data under `opencode-replica:<host>:data` is
 * left untouched and ignored, and a downgraded app never reads v3.
 */
export function replicaDataKey(key: string): string {
  return `${REPLICA_PREFIX}${key}:v${REPLICA_VERSION}:data`;
}

/** The catalog, pending cards and sidebar reads of one host's last sync, as stored. */
export interface CachedReplica {
  catalog: readonly SessionInfo[];
  pending: Readonly<Record<string, { permissions: readonly PermissionRequest[]; forms: readonly FormInfo[] }>>;
  /** Folded project catalog when saved by a host store. */
  projects?: readonly CatalogProject[];
  /** Folder identities by directory; null is a folder the host reported missing. */
  folders?: Readonly<Record<string, SidebarFolderIdentity | null>>;
  hiddenProjectIDs?: readonly string[];
  controlFolder?: string | null;
  /** When it was saved: the "last updated" an offline launch shows (absent in an envelope an older build wrote). */
  at?: number;
  /** Who the host's answers were for (Trustme's signed-in person): a replica is only shown to that person. */
  person?: string;
}

/** One host's replica envelope over the tail storage (the tails' backend: files where the device has them, Storage otherwise). */
export interface ReplicaStore {
  load(): Promise<CachedReplica | null>;
  save(replica: CachedReplica): Promise<void>;
  clear(): Promise<void>;
}

/** What was saved, trusted as it stands (`REPLICA_VERSION`): null when over the budget, not JSON or another version's. */
function parseReplica(raw: string, chars: number): CachedReplica | null {
  if (raw.length > chars) return null;
  try {
    const { v, ...replica } = JSON.parse(raw) as CachedReplica & { v?: number };
    return v === REPLICA_VERSION ? replica : null;
  } catch {
    return null;
  }
}

function compactPending({ permissions, forms }: CachedReplica["pending"][string]): CachedReplica["pending"][string] {
  return {
    permissions: permissions.map(({ id, sessionID, action, resources, save, source, message }) =>
      ({ id, sessionID, action, resources, save, source, message })),
    forms: forms.map(({ id, sessionID, title, location, metadata, fields }) => ({
      id, sessionID, title, location,
      metadata: typeof metadata?.kind === "string" ? { kind: metadata.kind } : undefined,
      fields: fields.map((field) => {
        if (!("default" in field)) return field;
        const { default: _default, ...rest } = field;
        return rest;
      }),
    })),
  };
}

/** Bounds a replica for storage, keeping only the pending card data needed on cold start. */
export function boundReplica(replica: CachedReplica, chars = REPLICA_CHARS): string {
  const { projects, folders, hiddenProjectIDs, controlFolder, at, person } = replica;
  let catalog = replica.catalog.slice(0, REPLICA_CATALOG);
  const capped = new Set(catalog.map((info) => info.id));
  const compact = Object.entries(replica.pending)
    .filter(([id]) => capped.has(id))
    .map(([id, entry]) => [id, compactPending(entry)] as const);
  const reads: Pick<CachedReplica, "projects" | "folders" | "hiddenProjectIDs" | "controlFolder"> = { projects, folders, hiddenProjectIDs, controlFolder };
  const build = () => {
    const ids = new Set(catalog.map((info) => info.id));
    const pending = Object.fromEntries(compact.filter(([id]) => ids.has(id)));
    return JSON.stringify({ v: REPLICA_VERSION, catalog, pending, at, person, ...reads });
  };
  let text = build();
  // Shrink the catalog first, then leave out the sidebar reads that alone exceed the budget: the host answers them again.
  while (text.length > chars && catalog.length > 0) {
    catalog = catalog.slice(0, Math.floor((catalog.length * 3) / 4));
    text = build();
  }
  for (const read of ["projects", "folders", "hiddenProjectIDs", "controlFolder"] as const) {
    if (text.length <= chars) break;
    delete reads[read];
    text = build();
  }
  return text;
}

export function createReplicaStore(storage: TailStorage, key: string, chars: Budget = REPLICA_CHARS): ReplicaStore {
  const dataKey = replicaDataKey(key);
  const limit = typeof chars === "function" ? chars : () => chars;
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <Value>(run: () => Promise<Value>): Promise<Value> => {
    const pending = tail.then(run);
    tail = pending.catch(() => undefined);
    return pending;
  };
  return {
    load: () => serialize(async () => {
      const raw = await storage.getItem(dataKey);
      if (raw === null) return null;
      const replica = parseReplica(raw, limit());
      if (!replica) await storage.removeMany([dataKey]);
      return replica;
    }).catch(() => null),
    save: (replica) =>
      serialize(async () => {
        await storage.setMany({ [dataKey]: boundReplica(replica, limit()) });
      }),
    clear: () =>
      serialize(async () => {
        await storage.removeMany([dataKey]);
      }),
  };
}

/**
 * Removes the replicas of every host `saved` does not name, read after the keys so a host saved
 * meanwhile keeps its own (sweepTails' pattern).
 */
export async function sweepReplicas(storage: TailStorage, saved: () => readonly string[]): Promise<void> {
  await sweepStorage(storage, REPLICA_PREFIX, saved);
}
