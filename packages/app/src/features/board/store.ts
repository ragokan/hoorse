// The Board's readings on this device (PLAN §1.7): the reader host, the last `board.mine` and the host's sources. The
// app polls; the plugin has no Board timer. My work reads every 60 s while the Board's page shows and the app is
// active; the nav row's count reads every 5 minutes while the app is in front and the row is visible, and skips a read
// when My work read more recently. Only the last reading is kept, in memory.
import { signal, untracked, type Signal } from "nsh";
import { BOARD, type BoardMineResponse, type BoardSourcesResponse } from "@hoorse/protocol/board";
import type { Core, HostStore } from "../../core";
import { boardApi, boardFailure, type BoardFailure } from "./api";
import { localMidnight } from "./mine";
import { boardPrefs } from "./prefs";

/** The host whose gh reads the Board: the saved one while connected, else the local host, else the first connected one. */
export function boardReaderHost(core: Core): HostStore | null {
  const hosts = core.hosts().filter((host) => host.connected());
  const saved = boardPrefs().readerHostId;
  return hosts.find((host) => host.id === saved) ?? hosts.find((host) => host.isLocal()) ?? hosts[0] ?? null;
}

/** One read's state: the last answer (kept through failures) and the last failure, for one host. */
export interface BoardReading<T> {
  hostId: string;
  value: T | null;
  failure: BoardFailure | null;
  /** Epoch ms of the last finished read. */
  at: number;
  loading: boolean;
}

const mine: Signal<BoardReading<BoardMineResponse> | null> = signal<BoardReading<BoardMineResponse> | null>(null);
const sources: Signal<BoardReading<BoardSourcesResponse> | null> = signal<BoardReading<BoardSourcesResponse> | null>(null);
/** Bumped by Refresh: views that read on their own (the Project view, the item page) read again on a change. */
const refreshes = signal(0);
const inflight = new Map<string, Promise<void>>();

/** The last `board.mine` reading of `hostId` (tracked); null before the first or for another host. */
export function mineReading(hostId: string | null): BoardReading<BoardMineResponse> | null {
  const current = mine();
  return current && current.hostId === hostId ? current : null;
}

/** The host's sources (tracked); null before the first read or for another host. */
export function sourcesReading(hostId: string | null): BoardReading<BoardSourcesResponse> | null {
  const current = sources();
  return current && current.hostId === hostId ? current : null;
}

/** The project the Project view shows: the saved one, else the plugin's suggestion; null for neither (tracked). */
export function boardProject(hostId: string | null): string | null {
  const value = sourcesReading(hostId)?.value;
  return value ? (value.project ?? value.suggested) : null;
}

/** Bumped by each Refresh press (tracked). */
export function boardRefreshes(): number {
  return refreshes();
}

function read<T>(key: string, host: HostStore, set: Signal<BoardReading<T> | null>, call: () => Promise<T>): Promise<void> {
  const id = `${key}:${host.id}`;
  const running = inflight.get(id);
  if (running) return running;
  const previous = untracked(set);
  const kept = previous?.hostId === host.id ? previous : null;
  set.set({ hostId: host.id, value: kept?.value ?? null, failure: kept?.failure ?? null, at: kept?.at ?? 0, loading: true });
  const done = call().then(
    (value) => set.set({ hostId: host.id, value, failure: null, at: Date.now(), loading: false }),
    (error: unknown) => {
      const latest = untracked(set);
      const value = latest?.hostId === host.id ? latest.value : null;
      set.set({ hostId: host.id, value, failure: boardFailure(error), at: Date.now(), loading: false });
    },
  );
  const tracked = done.finally(() => inflight.delete(id));
  inflight.set(id, tracked);
  return tracked;
}

/** Reads `board.mine` on `host` now (joins a read in flight). */
export function readMine(host: HostStore): Promise<void> {
  return read("mine", host, mine, () => boardApi(host).mine({ since: localMidnight() }));
}

/** Reads `board.mine` unless the last reading of `host` is younger than `maxAgeMs`. */
export function readMineIfOlder(host: HostStore, maxAgeMs: number): Promise<void> | void {
  const last = untracked(() => mineReading(host.id));
  if (last && !last.failure && Date.now() - last.at < maxAgeMs) return;
  return readMine(host);
}

/** Reads the host's sources now (on open, after the Sources sheet closes). */
export function readSources(host: HostStore): Promise<void> {
  return read("sources", host, sources, () => boardApi(host).sources());
}

/** Refresh: My work and the sources again, and the views that read on their own. */
export function refreshBoard(host: HostStore): Promise<void> {
  refreshes.set(untracked(refreshes) + 1);
  return Promise.all([readMine(host), readSources(host)]).then(() => undefined);
}

/** The nav row's interval (BOARD.navPollMs) and My work's (BOARD.pollMs). */
export const BOARD_POLL_MS = BOARD.pollMs;
export const BOARD_NAV_POLL_MS = BOARD.navPollMs;

