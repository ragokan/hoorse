// The Sessions board's data on this device (PLAN-v2 §1.4): every connected host's root sessions as the model reads them,
// and the one `board.items` read of their links' states from the reader host. The read runs once when the view shows,
// every BOARD.pollMs while it shows (the app active, the host connected), on Refresh and when the refs change. Only the
// last answer is kept, in memory.
import { computed, effect, signal, untracked, type Accessor } from "nsh";
import { BOARD, boardOwnerAllowed, type BoardItemsResponse } from "@hoorse/protocol/board";
import { readWork } from "@hoorse/protocol/work";
import { appDataActive, pollWhileAppDataActive } from "../../../app";
import { sessionIsRunning, sessionTitle, type Core, type HostStore } from "../../../core";
import { boardApi, boardFailure, type BoardFailure } from "../api";
import { boardFolders } from "../folders";
import { boardRefreshes, rereadWhileStale, sourcesReading } from "../store";
import { boardItemRefs, type OwnerAllowed, type SessionInput } from "./model";

const HAS_HASH = /#\d/;

/** One host's root, non-archived sessions as the model reads them (tracked). */
function hostInputs(host: HostStore): SessionInput[] {
  const roots = host.sessions().filter((session) => !session.parentID && !session.time.archived);
  // A bare #123 resolves through the folder's repositories: ask about the folders of titles that have one.
  const asked = [...new Set(roots.filter((session) => HAS_HASH.test(session.title ?? "")).map((session) => session.location.directory))];
  const repos = asked.length > 0 ? boardFolders(host, asked) : {};
  return roots.map((session) => {
    const record = readWork(session);
    const input: SessionInput = {
      hostId: host.id,
      sessionId: session.id,
      title: sessionTitle(session),
      folder: session.location.directory,
      updated: session.time.updated,
      running: sessionIsRunning(host.sessionStatus(session.id)),
      asking: host.sessionPermissions(session.id).length > 0 || host.sessionForms(session.id).length > 0,
      needs: record?.needs ?? [],
      links: record?.links ?? [],
    };
    const folderRepos = repos[session.location.directory];
    if (folderRepos) input.repos = folderRepos;
    return input;
  });
}

/** Every connected host's sessions (tracked). */
export function sessionInputs(core: Core): SessionInput[] {
  return core.hosts().flatMap((host) => (host.connected() ? hostInputs(host) : []));
}

export interface ItemsReading {
  hostId: string;
  /** The refs this answer was asked for, joined. */
  key: string;
  value: BoardItemsResponse | null;
  failure: BoardFailure | null;
  /** Epoch ms of the last finished read. */
  at: number;
  loading: boolean;
}

export interface SessionsBoardData {
  inputs: Accessor<SessionInput[]>;
  refs: Accessor<string[]>;
  /** The reader host's owners rule (§1.19): links of other owners are hidden. Any owner while none are set. */
  allowed: Accessor<OwnerAllowed>;
  reading: Accessor<ItemsReading | null>;
  /** Reads `board.items` now (joins a read in flight for the same refs). */
  read: () => void;
}

/** The view's data: call in the view's body; the polling ends with it. `shows`: the page shows. */
export function useSessionsBoard(core: Core, hostId: () => string, shows: () => boolean): SessionsBoardData {
  const inputs = computed(() => sessionInputs(core));
  const allowed = computed((): OwnerAllowed => {
    const owners = sourcesReading(hostId())?.value?.owners;
    return (repo) => boardOwnerAllowed(owners, repo);
  });
  const refs = computed(() => boardItemRefs(inputs(), allowed()), { equals: (a, b) => a.join(",") === b.join(",") });
  const reading = signal<ItemsReading | null>(null);
  let inflight: { key: string; promise: Promise<void> } | null = null;

  const read = () => {
    const id = untracked(hostId);
    const host = core.host(id);
    if (!host?.connected()) return;
    const list = untracked(refs);
    const key = list.join(",");
    if (inflight?.key === key) return;
    const previous = untracked(reading);
    const kept = previous?.hostId === id ? previous : null;
    reading.set({ hostId: id, key: kept?.key ?? key, value: kept?.value ?? null, failure: kept?.failure ?? null, at: kept?.at ?? 0, loading: true });
    const promise = boardApi(host)
      .items({ refs: list })
      .then(
        (value) => reading.set({ hostId: id, key, value, failure: null, at: Date.now(), loading: false }),
        (error: unknown) => {
          const latest = untracked(reading);
          reading.set({ hostId: id, key, value: latest?.hostId === id ? latest.value : null, failure: boardFailure(error), at: Date.now(), loading: false });
        },
      )
      .finally(() => {
        if (inflight?.promise === promise) inflight = null;
      });
    inflight = { key, promise };
  };

  const active = () => shows() && appDataActive() && (core.host(hostId())?.connected() ?? false);
  pollWhileAppDataActive(read, BOARD.pollMs, { when: () => shows() && (core.host(hostId())?.connected() ?? false) });
  // New refs (a session linked an item, a new session) read at once while the view shows.
  effect(() => {
    const key = refs().join(",");
    const current = untracked(reading);
    if (!current || current.key === key || !untracked(active)) return;
    untracked(read);
  });
  // Refresh in the header.
  let refreshes = untracked(boardRefreshes);
  effect(() => {
    const next = boardRefreshes();
    if (next === refreshes) return;
    refreshes = next;
    if (untracked(active)) untracked(read);
  });
  rereadWhileStale(() => reading()?.value, read, active);

  return { inputs, refs, allowed, reading: () => (reading()?.hostId === hostId() ? reading() : null), read };
}