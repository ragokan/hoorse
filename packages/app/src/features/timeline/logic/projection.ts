import type { StreamItem } from "./stream-types";
import { groupLiveToolCalls, prepareGroupedHistory, type GroupedHistory, type GroupedToolCalls } from "./grouping";
import { buildOverviewGroup, type OverviewToolCallGroup } from "./overview-model";

/**
 * Consecutive tool calls show as one summary row, and the calls inside it when the group opens. That is the chat's
 * only tool call display (Collapse tool calls).
 */
export type PreparedToolCallHistory = GroupedHistory<OverviewToolCallGroup>;

export interface ToolCallDetailProjection extends GroupedToolCalls<OverviewToolCallGroup> {}

export function prepareToolCallHistory(tail: StreamItem[]): PreparedToolCallHistory {
  return prepareGroupedHistory({ tail, buildGroup: buildOverviewGroup });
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
