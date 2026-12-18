// The Board's search and Label/Assignee filters (PLAN-v2 §1.5): one filter per view, in memory only, never saved and
// never in the route (§1.16 #5). Text settles FILTER_DEBOUNCE_MS after the last key for the reads that cost a call
// (the Project view's `board.project`); labels and assignees settle at once.
import { signal, untracked } from "nsh";
import type { BoardFilter } from "@hoorse/protocol/board";
import type { BoardView } from "../../../app/navigation/routes";

export const FILTER_DEBOUNCE_MS = 250;

type Filters = Readonly<Record<BoardView, BoardFilter>>;
const NONE: Filters = { mine: {}, project: {}, sessions: {}, pulls: {} };

const filters = signal<Filters>(NONE);
const settled = signal<Filters>(NONE);
const timers = new Map<BoardView, ReturnType<typeof setTimeout>>();

/** `view`'s filter as typed (tracked). */
export function boardFilter(view: BoardView): BoardFilter {
  return filters()[view];
}

/** `view`'s filter once its text has settled (tracked). */
export function debouncedBoardFilter(view: BoardView): BoardFilter {
  return settled()[view];
}

/** Whether `filter` passes everything. */
export function isEmptyFilter(filter: BoardFilter): boolean {
  return !filter.text?.trim() && !filter.labels?.length && !filter.assignees?.length;
}

export function setBoardFilter(view: BoardView, patch: Partial<BoardFilter>): void {
  const next = { ...untracked(filters)[view], ...patch };
  filters.set({ ...untracked(filters), [view]: next });
  const pending = timers.get(view);
  if (pending) clearTimeout(pending);
  timers.delete(view);
  const settle = () => {
    timers.delete(view);
    settled.set({ ...untracked(settled), [view]: untracked(filters)[view] });
  };
  if ("text" in patch) timers.set(view, setTimeout(settle, FILTER_DEBOUNCE_MS));
  else settle();
}

/** Clears `view`'s filter at once (Esc, "Clear filters"). */
export function clearBoardFilter(view: BoardView): void {
  const pending = timers.get(view);
  if (pending) clearTimeout(pending);
  timers.delete(view);
  filters.set({ ...untracked(filters), [view]: {} });
  settled.set({ ...untracked(settled), [view]: {} });
}