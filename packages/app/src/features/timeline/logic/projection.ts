import type { StreamItem } from "./stream-types";
import { groupLiveToolCalls, prepareGroupedHistory, prepareGroupedHistoryInFront, type GroupedHistory, type GroupedToolCalls, type ToolCallRunMemo } from "./grouping";
import { buildOverviewGroup, type OverviewToolCallGroup } from "./overview-model";

/**
 * Consecutive tool calls show as one summary row, and the calls inside it when the group opens. That is the chat's
 * only tool call display (Collapse tool calls).
 */
export type PreparedToolCallHistory = GroupedHistory<OverviewToolCallGroup>;

export interface ToolCallDetailProjection extends GroupedToolCalls<OverviewToolCallGroup> {}

export type ToolCallHistoryMemo = ToolCallRunMemo<OverviewToolCallGroup>;

export function prepareToolCallHistory(tail: StreamItem[], memo?: ToolCallHistoryMemo): PreparedToolCallHistory {
  return prepareGroupedHistory({ tail, buildGroup: buildOverviewGroup, memo });
}

/** `prepareToolCallHistory` of a list that differs from the one `history` was made from only at its start. */
export function prepareToolCallHistoryInFront(input: {
  tail: StreamItem[];
  nextFront: number;
  previous: StreamItem[];
  previousFront: number;
  history: PreparedToolCallHistory;
  memo: ToolCallHistoryMemo;
}) {
  return prepareGroupedHistoryInFront({ ...input, buildGroup: buildOverviewGroup });
}

export function projectToolCallHistory(input: {
  head: StreamItem[];
  preparedHistory: PreparedToolCallHistory;
  isTurnActive: boolean;
}): ToolCallDetailProjection {
  return groupLiveToolCalls({
    history: input.preparedHistory,
    head: input.head,
    isTurnActive: input.isTurnActive,
    buildGroup: buildOverviewGroup,
  });
}
