// Archived sessions on demand, shared by History and the Command Center (the source's
// `useSidebarTree({ archived })` loading and failure state). `ensureArchived` reads a host's archived
// list once per demand; the Core keeps it (`archivedSessions()`) and drops entries as they change.
import { signal } from "nsh";
import { errorMessage, projectSessionTree, type HostStore, type SessionInfo, type SessionNode } from "../../core";

export interface ArchivedLoadState {
  loading: boolean;
  error: string | null;
}

const states = signal<ReadonlyMap<string, ArchivedLoadState>>(new Map());
const inflight = new Map<string, Promise<void>>();

function setState(hostId: string, state: ArchivedLoadState) {
  const next = new Map(states());
  next.set(hostId, state);
  states.set(next);
}

/** A host's archive read (reactive). */
export function archivedLoadState(hostId: string): ArchivedLoadState {
  return states().get(hostId) ?? { loading: false, error: null };
}

/**
 * Reads `host`'s archived sessions unless they are loaded (or `force`). Offline hosts are skipped:
 * they cannot answer, and their last list stays.
 */
export function ensureArchived(host: HostStore, force = false): Promise<void> {
  const running = inflight.get(host.id);
  if (running) return running;
  if (!force && host.archivedSessions() !== undefined && !archivedLoadState(host.id).error) return Promise.resolve();
  if (!host.connected()) return Promise.resolve();
  setState(host.id, { loading: true, error: null });
  const load = host
    .loadArchived()
    .then(() => setState(host.id, { loading: false, error: null }))
    .catch((error: unknown) => setState(host.id, { loading: false, error: errorMessage(error) }))
    .finally(() => inflight.delete(host.id));
  inflight.set(host.id, load);
  return load;
}

/** Any of `hosts` is reading its archive (reactive). */
export function archivedLoading(hosts: readonly HostStore[]): boolean {
  return hosts.some((host) => archivedLoadState(host.id).loading);
}

/** The hosts whose archive read failed (reactive). */
export function archivedFailures(hosts: readonly HostStore[]): HostStore[] {
  return hosts.filter((host) => archivedLoadState(host.id).error !== null);
}

/** A host's catalog with its loaded archive merged in (archived ones marked by time.archived). */
export function catalogWithArchived(host: HostStore): SessionInfo[] {
  const sessions = host.sessions() as SessionInfo[];
  const archived = host.archivedSessions();
  if (!archived?.length) return sessions;
  const known = new Set(sessions.map((session) => session.id));
  return [...sessions, ...archived.filter((session) => !known.has(session.id))];
}

/** The archived session tree over every host (`projectSessionTree(..., { archived: true })`). */
export function archivedSessionTree(hosts: readonly HostStore[]): SessionNode[] {
  return projectSessionTree(
    hosts.map((host) => ({
      serverId: host.id,
      catalog: catalogWithArchived(host),
      edges: host.edges().edges,
      currentOperationIDs: host.edges().currentOperationIDs,
    })),
    { archived: true },
  );
}
