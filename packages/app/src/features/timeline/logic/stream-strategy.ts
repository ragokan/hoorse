// The stream strategy: oldest first, the live head after the history, footers after their content.
// Rendering and scroll plumbing are not here; the List does that.
import { revealMarkdownForCopy } from "../markdown/hidden-code";
import type { StreamItem } from "./stream-types";
import { continuesResponse } from "./turn-membership";

export type StreamFrameChildOrder = "content-then-footer" | "footer-then-content";
type NeighborRelation = "above" | "below";

export interface StreamStrategy {
  getNeighborIndex: (index: number, relation: NeighborRelation) => number;
  getNeighborItem: (items: StreamItem[], index: number, relation: NeighborRelation) => StreamItem | undefined;
  collectAssistantResponseContent: (items: StreamItem[], startIndex: number) => string;
  getHistoryLiveBoundaryIndex: (history: StreamItem[]) => number | null;
  getLiveHeadHistoryBoundaryIndex: (liveHead: StreamItem[]) => number | null;
  getLatestItemIndex: (items: StreamItem[]) => number | null;
  getFrameChildOrder: () => StreamFrameChildOrder;
}

/** `assistantTurnTraversalStep: -1`, `historyLiveBoundaryEdge: "last"`, `liveHeadHistoryBoundaryEdge: "first"`. */
export const WEB_STREAM_STRATEGY: StreamStrategy = {
  getNeighborIndex: (index, relation) => (relation === "above" ? index - 1 : index + 1),
  getNeighborItem: (items, index, relation) => {
    const neighborIndex = relation === "above" ? index - 1 : index + 1;
    if (neighborIndex < 0 || neighborIndex >= items.length) return undefined;
    return items[neighborIndex];
  },
  collectAssistantResponseContent: (items, startIndex) => {
    const messages: string[] = [];
    let laterItem: StreamItem | null = null;
    for (let index = startIndex; index >= 0 && index < items.length; index -= 1) {
      const currentItem = items[index];
      if (!currentItem || (laterItem && !continuesResponse(currentItem, laterItem))) break;
      // Copy turn reveals hidden characters in code and link destinations (code.ts).
      if (currentItem.kind === "assistant_message") messages.push(revealMarkdownForCopy(currentItem.text));
      laterItem = currentItem;
    }
    return messages.reverse().join("\n\n");
  },
  getHistoryLiveBoundaryIndex: (history) => (history.length === 0 ? null : history.length - 1),
  getLiveHeadHistoryBoundaryIndex: (liveHead) => (liveHead.length === 0 ? null : 0),
  getLatestItemIndex: (items) => (items.length === 0 ? null : items.length - 1),
  getFrameChildOrder: () => "content-then-footer",
};
