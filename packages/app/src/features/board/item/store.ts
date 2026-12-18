// The item page's read: `board.item` for one ref, once on open, again every minute while the page is shown, the app is in
// front and the host is connected (PLAN §1.7), and on Refresh. The last five details are kept in memory (an LRU), so a page
// opened again shows its last value at once, and a failed read keeps the value and marks it out of date.
import { cleanup, effect, signal, untracked, type Accessor } from "nsh";
import { BOARD, type BoardItemDetail, type BoardItemResponse, type GhStatus } from "@hoorse/protocol/board";
import { appDataActive, pollWhileAppDataActive, usePageShown } from "../../../app";
import { useCore } from "../../../core";
import { boardApi, boardFailure } from "../api";
import { boardRefreshes } from "../store";

export type ItemState =
  | { kind: "loading" }
  | { kind: "ready"; item: BoardItemDetail; login: string | null; /** The last read failed: the value is the previous one. */ stale: boolean }
  /** gh is not installed or not signed in on the reader host. */
  | { kind: "gh"; gh: Exclude<GhStatus, "ok"> }
  /** GitHub has no such item (or no access to it). */
  | { kind: "missing" }
  /** The host's plugin or daemon is older than the Board. */
  | { kind: "outdated" }
  | { kind: "error"; message: string };

export interface ItemModel {
  state: Accessor<ItemState>;
  /** Reads now (the Refresh press and Retry). */
  refresh(): Promise<void>;
}

/** The last details read, newest last, at most `KEPT_ITEMS`. Memory only (PLAN §1.7). */
const KEPT_ITEMS = 5;
const kept = new Map<string, { item: BoardItemDetail; login: string | null }>();

function remember(key: string, value: { item: BoardItemDetail; login: string | null }): void {
  kept.delete(key);
  kept.set(key, value);
  while (kept.size > KEPT_ITEMS) kept.delete(kept.keys().next().value as string);
}

/** What a page shows for its ref before the first answer: the kept detail (read again now), else loading. */
function initial(key: string): ItemState {
  const value = kept.get(key);
  return value ? { kind: "ready", item: value.item, login: value.login, stale: false } : { kind: "loading" };
}

/** Reads `itemRef` through `hostId`. Call it in the page's body: it owns the polling. */
export function useBoardItem(input: { hostId: () => string; itemRef: () => string }): ItemModel {
  const core = useCore();
  const pageShown = usePageShown();
  const host = () => core.host(input.hostId());
  const key = () => `${input.hostId()}\0${input.itemRef().toLowerCase()}`;
  const state = signal<ItemState>(initial(untracked(key)));
  let controller: AbortController | undefined;
  let turn = 0;
  const demand = () => pageShown() && appDataActive() && host()?.connected() === true;

  const answered = (response: BoardItemResponse, at: string): void => {
    if (response.gh !== "ok") return void state.set({ kind: "gh", gh: response.gh });
    if (response.item) {
      remember(at, { item: response.item, login: response.login });
      // A gh failure that still carries the item is the plugin's previous value.
      return void state.set({ kind: "ready", item: response.item, login: response.login, stale: response.error !== undefined });
    }
    const current = untracked(state);
    if (response.error !== undefined) {
      return void state.set(current.kind === "ready" ? { ...current, stale: true } : { kind: "error", message: response.error });
    }
    state.set({ kind: "missing" });
  };

  const read = async (): Promise<void> => {
    const current = host();
    if (!current?.connected()) return;
    const at = untracked(key);
    const mine = ++turn;
    controller?.abort();
    const own = new AbortController();
    controller = own;
    try {
      const response = await boardApi(current).item({ ref: untracked(input.itemRef) }, own.signal);
      if (mine === turn) answered(response, at);
    } catch (error) {
      if (mine !== turn || own.signal.aborted) return;
      const failure = boardFailure(error);
      const was = untracked(state);
      if (failure.kind === "outdated") return void state.set({ kind: "outdated" });
      if (was.kind === "ready") return void state.set({ ...was, stale: true });
      state.set({ kind: "error", message: failure.message });
    }
  };

  // Another item in the same page: its kept detail (or the spinner) at once, and a read now.
  let first = true;
  effect(() => {
    const at = key();
    untracked(() => {
      state.set(initial(at));
      if (first) first = false;
      else if (demand()) void read();
    });
  });
  // The first read, and one a minute while the page is shown.
  pollWhileAppDataActive(read, BOARD.pollMs, { when: () => pageShown() && host()?.connected() === true });
  // The Board's Refresh and a landed write read it again.
  let refreshes = untracked(boardRefreshes);
  effect(() => {
    const next = boardRefreshes();
    if (next === refreshes) return;
    refreshes = next;
    untracked(() => {
      if (demand()) void read();
    });
  });
  cleanup(() => controller?.abort());
  return { state, refresh: read };
}
