// Looks a pasted session up: the native `session.get` route on each connected host it can be on. A host
// that isn't connected is skipped, and read once it connects. Every lookup reads again: an archive,
// unarchive or delete elsewhere changes the answer.
import { computed, effect, signal, untracked, type Accessor } from "nsh";
import { errorMessage, type Core, type HostStore } from "../../core";
import {
  resolveSessionIdLookup,
  sessionIdHosts,
  type SessionIdHost,
  type SessionIdLookup,
  type SessionIdQuery,
  type SessionIdRead,
} from "./logic/session-id";

/**
 * The lookup for `query()` while it names a session, else null (tracked). Reads start when the query or a
 * host's connection changes; an earlier query's reads are dropped.
 */
export function createSessionIdLookup(core: Core, query: Accessor<SessionIdQuery | null>): Accessor<SessionIdLookup | null> {
  const hosts = computed<{ host: HostStore; entry: SessionIdHost }[]>(() => {
    const current = query();
    if (!current) return [];
    const saved = core.hosts().map((host) => ({ serverId: host.id, host }));
    return sessionIdHosts(current, saved).map(({ host }) => ({
      host,
      entry: { serverId: host.id, label: host.name(), online: host.connected() },
    }));
  });
  const reads = signal<ReadonlyMap<string, SessionIdRead>>(new Map());
  const keyOf = (current: SessionIdQuery, serverId: string) => JSON.stringify([current.sessionID, serverId]);
  effect(() => {
    const current = query();
    const targets = hosts().filter(({ entry }) => entry.online);
    if (!current || targets.length === 0) return;
    const controller = new AbortController();
    untracked(() => {
      for (const { host } of targets) {
        const key = keyOf(current, host.id);
        reads.update((map) => new Map(map).set(key, { status: "pending" }));
        // The store's lookup (opencode/index.ts `findSession`): null when the host has none, or a deletion its
        // stream reported, before the read or during it.
        void host.findSession(current.sessionID, controller.signal).then(
          (session): SessionIdRead => (session ? { status: "found", session } : { status: "missing" }),
          (error: unknown): SessionIdRead => ({ status: "failed", message: errorMessage(error) || "Couldn't read the session" }),
        ).then((read) => {
          if (!controller.signal.aborted) reads.update((map) => new Map(map).set(key, read));
        });
      }
    });
    return () => controller.abort();
  });
  return computed(() => {
    const current = query();
    if (!current) return null;
    const entries = hosts();
    const map = reads();
    return resolveSessionIdLookup(
      current,
      entries.map(({ entry }) => entry),
      entries.map(({ entry }) => map.get(keyOf(current, entry.serverId)) ?? { status: "pending" }),
    );
  });
}