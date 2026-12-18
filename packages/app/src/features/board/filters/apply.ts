// What a Board read sends of the filter (PLAN-v2 §1.5). The host filters: one rule for the items, `boardItemMatches`.
import type { BoardFilter } from "@hoorse/protocol/board";

/** `filter` with only the parts that ask for something: the trimmed text, the labels and the assignees when any. What a read sends. */
export function trimFilter(filter: BoardFilter): BoardFilter {
  const text = filter.text?.trim();
  return {
    ...(text ? { text } : {}),
    ...(filter.labels?.length ? { labels: filter.labels } : {}),
    ...(filter.assignees?.length ? { assignees: filter.assignees } : {}),
  };
}
