// The Board's readings on this device (PLAN §1.7): the reader host, the last `board.mine` and the host's sources. The
// app polls; the plugin has no Board timer. My work reads every 60 s while the Board's page shows and the app is
// active; the nav row's count reads every 5 minutes while the app is in front and the row is visible, and skips a read
// when My work read more recently. Only the last reading is kept, in memory.
import { cleanup, effect, signal, untracked, type Signal } from "nsh";
import { BOARD, type BoardMineResponse, type BoardProjectInfo, type BoardSourcesResponse } from "@hoorse/protocol/board";
import type { Core, HostStore } from "../../core";
import { boardApi, boardFailure, type BoardFailure } from "./api";
import { localMidnight } from "./mine";
import { boardPrefs } from "./prefs";

/**
 * The host whose gh reads the Board: the saved one while connected, else a connected host that keeps the Board fresh
 * in the background (`refreshingHost`), else the local host, else the first connected one.
 */
export function boardReaderHost(core: Core): HostStore | null {
  const hosts = core.hosts().filter((host) => host.connected());
  const saved = boardPrefs().readerHostId;
  return (
    hosts.find((host) => host.id === saved) ??
    hosts.find((host) => hostRefreshes(host.id)) ??
    hosts.find((host) => host.isLocal()) ??
    hosts[0] ??
    null
  );
}

/** The hosts whose plugin keeps the Board fresh (PLAN-v2 §1.18), by id; a host joins when its probe answers `refresh`. */
const refreshing = signal<ReadonlySet<string>>(new Set());
/** The connection (`connectionEpoch`) each host was last asked on: one probe per host per connection. */
const probedOn = new Map<string, number>();

/** Whether `hostId`'s plugin keeps the Board fresh in the background (tracked); false until its probe answers. */
export function hostRefreshes(hostId: string): boolean {
  return refreshing().has(hostId);
}

function noteRefreshing(hostId: string, value: boolean): void {
  const current = untracked(refreshing);
  if (current.has(hostId) === value) return;
  const next = new Set(current);
  if (value) next.add(hostId);
  else next.delete(hostId);
  refreshing.set(next);
}

/**
 * Asks each connected host once per connection (`board.sources.get`, a plugin storage read) whether it keeps the Board
 * fresh, which `boardReaderHost` prefers. A failed or outdated host counts as not. Call it from a component body: the
 * effect ends with it, and the answers stay for the next.
 */
export function probeRefreshingHosts(core: Core): void {
  effect(() => {
    for (const host of core.hosts()) {
      if (!host.connected()) continue;
      const epoch = host.connectionEpoch();
      untracked(() => {
        if (probedOn.get(host.id) === epoch) return;
        probedOn.set(host.id, epoch);
        void boardApi(host)
          .sources()
          .then(
            (answer) => noteRefreshing(host.id, answer.refresh === true),
            () => noteRefreshing(host.id, false),
          );
      });
    }
  });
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

/** The project's title and owner from the Project view's last answer, kept or stale, by host and project. */
const projectInfos = signal<ReadonlyMap<string, BoardProjectInfo>>(new Map());

/** How many repositories the Pull requests view's last answer had, by host, for the Board header. */
const pullsRepoCounts = signal<ReadonlyMap<string, number>>(new Map());

/** Called by the Pull requests view with each answer, so the Board header can count its repositories. */
export function setPullsRepoCount(hostId: string, count: number): void {
  const current = untracked(pullsRepoCounts);
  if (current.get(hostId) === count) return;
  pullsRepoCounts.set(new Map(current).set(hostId, count));
}

/** The repositories in the Pull requests view's last answer on `hostId` (tracked); 0 before one. */
export function pullsRepoCount(hostId: string | null): number {
  return hostId ? (pullsRepoCounts().get(hostId) ?? 0) : 0;
}

/** Called by the Project view with each answer that names its project, so the Board header can show its title. */
export function setProjectInfo(hostId: string, project: string, info: BoardProjectInfo): void {
  const key = `${hostId}\n${project}`;
  const current = untracked(projectInfos);
  const known = current.get(key);
  if (known && known.title === info.title && known.owner === info.owner) return;
  projectInfos.set(new Map(current).set(key, info));
}

/** The project's info from the Project view's last answer on `hostId` (tracked); null before one. */
export function projectInfo(hostId: string | null, project: string | null): BoardProjectInfo | null {
  if (!hostId || !project) return null;
  return projectInfos().get(`${hostId}\n${project}`) ?? null;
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

/** After a stale answer (the host's last reading, given while it reads GitHub again), read again this soon. */
export const STALE_REREAD_MS = 5_000;
/** Re-reads in a row while the answers stay stale: a project's first read takes about 5 s, so one can come early. */
export const STALE_REREADS = 3;

/**
 * Reads again STALE_REREAD_MS after a stale answer without an error, while `when` holds, up to STALE_REREADS times in a
 * row; a fresh answer ends the run. So the host's last reading, which it gives at once after a restart, shows for
 * seconds instead of until the 60 s poll. A stale answer with an error is a failed refresh, which the plugin doesn't
 * retry for 15 s: the poll reads it again. Call it from a component: the timer ends with it.
 */
export function rereadWhileStale(
  answer: () => { stale: boolean; error?: string } | null | undefined,
  reread: () => unknown,
  when: () => boolean,
): void {
  let seen: unknown = null;
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    const current = answer() ?? null;
    // A read starting (`loading`) keeps the same answer: only a new one decides.
    if (current === seen) return;
    seen = current;
    clearTimeout(timer);
    timer = undefined;
    if (!current) return;
    if (!current.stale) {
      run = 0;
      return;
    }
    if (current.error || run >= STALE_REREADS) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!untracked(when)) return;
      run++;
      untracked(reread);
    }, STALE_REREAD_MS);
  });
  cleanup(() => clearTimeout(timer));
}

/** The nav row's interval (BOARD.navPollMs) and My work's (BOARD.pollMs). */
export const BOARD_POLL_MS = BOARD.pollMs;
export const BOARD_NAV_POLL_MS = BOARD.navPollMs;

