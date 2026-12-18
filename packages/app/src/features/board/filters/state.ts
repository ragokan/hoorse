// The Board's search and Label/Assignee filters (PLAN-v2 §1.5): the Project view's, in memory only, never saved and
// never in the route (§1.16 #5). Text settles FILTER_DEBOUNCE_MS after the last key for the read it costs
// (`board.project`); labels and assignees settle at once.
import { signal, untracked } from "nsh";
import type { BoardFilter } from "@hoorse/protocol/board";

export const FILTER_DEBOUNCE_MS = 250;

const typed = signal<BoardFilter>({});
const settled = signal<BoardFilter>({});
let timer: ReturnType<typeof setTimeout> | undefined;

/** The filter as typed (tracked). */
export function boardFilter(): BoardFilter {
  return typed();
}

/** The filter once its text has settled (tracked). */
export function debouncedBoardFilter(): BoardFilter {
  return settled();
}

/** Whether `filter` passes everything. */
export function isEmptyFilter(filter: BoardFilter): boolean {
  return !filter.text?.trim() && !filter.labels?.length && !filter.assignees?.length;
}

export function setBoardFilter(patch: Partial<BoardFilter>): void {
  typed.set({ ...untracked(typed), ...patch });
  clearTimeout(timer);
  timer = undefined;
  const settle = () => {
    timer = undefined;
    settled.set(untracked(typed));
  };
  if ("text" in patch) timer = setTimeout(settle, FILTER_DEBOUNCE_MS);
  else settle();
}

/** Clears the filter at once (Esc, "Clear filters"). */
export function clearBoardFilter(): void {
  clearTimeout(timer);
  timer = undefined;
  typed.set({});
  settled.set({});
}