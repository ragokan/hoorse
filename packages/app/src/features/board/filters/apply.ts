// The device's filtering (PLAN-v2 §1.5): the Project view of an older host, which takes no filter. One rule for the
// items: `boardItemMatches`.
import { boardItemMatches, type BoardFilter, type BoardProjectResponse } from "@hoorse/protocol/board";
import { isMine } from "../project/model";
import { isEmptyFilter } from "./state";

/** `filter` with only the parts that ask for something: the trimmed text, the labels and the assignees when any. What a read sends. */
export function trimFilter(filter: BoardFilter): BoardFilter {
  const text = filter.text?.trim();
  return {
    ...(text ? { text } : {}),
    ...(filter.labels?.length ? { labels: filter.labels } : {}),
    ...(filter.assignees?.length ? { assignees: filter.assignees } : {}),
  };
}

/**
 * A Project answer filtered on the device, for a host that doesn't answer `facets` (an older plugin takes no
 * `filter`): over the items it sent, with each column's count and mine counting what is left, and `matched`.
 */
export function filterProject(response: BoardProjectResponse, filter: BoardFilter): BoardProjectResponse {
  if (isEmptyFilter(filter)) return response;
  const items = response.items.filter((entry) => boardItemMatches(entry.item, filter));
  const columns = response.columns.map((column) => {
    const here = items.filter((entry) => entry.option === column.option);
    return { ...column, count: here.length, mine: here.filter((entry) => isMine(entry, response.login)).length };
  });
  return { ...response, columns, items, matched: items.length };
}
