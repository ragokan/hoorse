// The device's filtering (PLAN-v2 §1.5): My work, the Project view of an older host, and the Sessions board's and the
// pull request pipeline's search. One rule for the items: `boardItemMatches`.
import { boardItemMatches, type BoardFilter, type BoardItem, type BoardProjectResponse } from "@hoorse/protocol/board";
import { folderName } from "../../../core";
import type { MineItem } from "../mine";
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

/** My work's items that pass `filter`. A shipped pull request whose issue didn't pass shows at the top level (`mineRows`). */
export function filterMine(items: readonly MineItem[], filter: BoardFilter): readonly MineItem[] {
  return isEmptyFilter(filter) ? items : items.filter((item) => boardItemMatches(item.entry.item, filter));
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

/** What the Sessions board searches of a card: its session's title and folder, and each link's ref and titles. */
export interface SessionSearch {
  session: { title: string; folder: string };
  links: readonly { ref: string; title: string; item?: { title: string } | null }[];
}

const wordsOf = (text: string): string[] => text.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * The Sessions board's cards that match `text`: every word is a substring of the session's title, its folder's name,
 * or a link's ref or title; `#123` matches a link's number only (as for items).
 */
export function filterSessions<T extends SessionSearch>(cards: readonly T[], text: string): readonly T[] {
  const words = wordsOf(text);
  if (!words.length) return cards;
  return cards.filter((card) => {
    const fields = [
      card.session.title,
      folderName(card.session.folder),
      ...card.links.flatMap((link) => [link.ref, link.title, link.item?.title ?? ""]),
    ].map((field) => field.toLowerCase());
    return words.every((word) => {
      const number = /^#(\d+)$/.exec(word);
      if (number) return card.links.some((link) => Number(link.ref.slice(link.ref.lastIndexOf("#") + 1)) === Number(number[1]));
      return fields.some((field) => field.includes(word));
    });
  });
}

/** The pipeline's pull requests that match `text`, by the items' rule. */
export function filterPulls<T extends { item: BoardItem }>(pulls: readonly T[], text: string): readonly T[] {
  return text.trim() ? pulls.filter((pull) => boardItemMatches(pull.item, { text })) : pulls;
}
