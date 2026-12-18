import { frontChange, madeInFront } from "../../../core/model/prepend";
import type { TurnTiming } from "./turn-time";
import type { StreamItem } from "./stream-types";
import { getGapBetweenStreamItems } from "./spacing";
import type { StreamFrameChildOrder, StreamStrategy } from "./stream-strategy";
import { continuesResponse, continuesTurn, isResponseBoundary } from "./turn-membership";

type StreamToolSequence = "single" | "first" | "middle" | "last" | "none";

/**
 * The footer under a reply: the reply's rows (`items`, oldest first, from where its response begins to `startIndex`, the last
 * one), not where they stand in the list, so a footer stays the same when a page of older history moves them.
 */
export interface TurnFooterHost {
  itemId: string;
  items: StreamItem[];
  timing?: TurnTiming;
  startIndex: number;
}

export interface StreamLayoutItem {
  item: StreamItem;
  aboveItem: StreamItem | null;
  belowItem: StreamItem | null;
  gapBelow: number;
  completedFooter: TurnFooterHost | null;
  toolSequence: StreamToolSequence;
  isFirstInUserGroup: boolean;
  isLastInUserGroup: boolean;
  isLastInToolSequence: boolean;
  frameOrder: StreamFrameChildOrder;
  phase: "streaming" | "complete";
}

export interface StreamLayout {
  history: StreamLayoutItem[];
  liveHead: StreamLayoutItem[];
  auxiliaryTurnFooter: TurnFooterHost | null;
}

export interface StreamLayoutInput {
  strategy: StreamStrategy;
  isTurnActive: boolean;
  history: StreamItem[];
  liveHead: StreamItem[];
  timingByItemId: Map<string, TurnTiming>;
}

interface LayoutSegmentInput {
  strategy: StreamStrategy;
  items: StreamItem[];
  timingByItemId: Map<string, TurnTiming>;
  auxiliaryTurnFooter: TurnFooterHost | null;
  hasAuxiliaryFooter: boolean;
  frameOrder: StreamFrameChildOrder;
  boundaryIndex: number | null;
  boundaryAboveItem: StreamItem | null;
  boundaryBelowItem: StreamItem | null;
  boundaryAboveItems: StreamItem[] | null;
  boundaryAboveIndex: number | null;
  phase: "streaming" | "complete";
}

interface TurnFooterSource {
  item: StreamItem;
  items: StreamItem[];
  index: number;
}

function createTurnFooterHost(input: {
  strategy: StreamStrategy;
  item: StreamItem;
  items: StreamItem[];
  index: number;
  timingByItemId: Map<string, TurnTiming>;
}): TurnFooterHost {
  // The rows the footer's content is read from: up the response from the reply, as far as it goes.
  const response = [input.items[input.index]!];
  let above = input.strategy.getNeighborIndex(input.index, "above");
  while (above >= 0 && above < input.items.length && continuesResponse(input.items[above]!, response[0]!)) {
    response.unshift(input.items[above]!);
    above = input.strategy.getNeighborIndex(above, "above");
  }
  return {
    itemId: input.item.id,
    items: response,
    timing: input.timingByItemId.get(input.item.id),
    startIndex: response.length - 1,
  };
}

function findTurnFooterSource(input: {
  strategy: StreamStrategy;
  items: StreamItem[];
  startIndex: number;
  boundaryAboveItems?: StreamItem[] | null;
  boundaryAboveIndex?: number | null;
}): TurnFooterSource | null {
  const last = input.items[input.startIndex];
  const toolFallback: TurnFooterSource | null =
    last?.kind === "tool_call" ? { item: last, items: input.items, index: input.startIndex } : null;
  let items = input.items;
  let index = input.startIndex;
  let canCrossBoundary = true;
  let laterItem: StreamItem | null = null;

  while (true) {
    for (
      ;
      index >= 0 && index < items.length;
      index = input.strategy.getNeighborIndex(index, "above")
    ) {
      const item = items[index];
      if (!item || (laterItem && !continuesResponse(item, laterItem))) {
        return toolFallback;
      }
      if (item.kind === "assistant_message") {
        return { item, items, index };
      }
      laterItem = item;
    }

    if (
      !canCrossBoundary ||
      !input.boundaryAboveItems ||
      input.boundaryAboveIndex === null ||
      input.boundaryAboveIndex === undefined
    ) {
      return toolFallback;
    }

    items = input.boundaryAboveItems;
    index = input.boundaryAboveIndex;
    canCrossBoundary = false;
  }
}

function resolveAuxiliaryTurnFooter(input: StreamLayoutInput): TurnFooterHost | null {
  if (input.isTurnActive) {
    return null;
  }

  const footerItems = input.liveHead.length > 0 ? input.liveHead : input.history;
  const latestIndex = input.strategy.getLatestItemIndex(footerItems);
  if (latestIndex === null) {
    return null;
  }

  const source = findTurnFooterSource({
    strategy: input.strategy,
    items: footerItems,
    startIndex: latestIndex,
  });
  if (!source) {
    return null;
  }

  return createTurnFooterHost({
    strategy: input.strategy,
    item: source.item,
    items: source.items,
    index: source.index,
    timingByItemId: input.timingByItemId,
  });
}

function resolveCompletedFooter(input: {
  strategy: StreamStrategy;
  items: StreamItem[];
  index: number;
  item: StreamItem;
  belowItem: StreamItem | null;
  timingByItemId: Map<string, TurnTiming>;
  auxiliaryTurnFooter: TurnFooterHost | null;
  boundaryAboveItems: StreamItem[] | null;
  boundaryAboveIndex: number | null;
}): TurnFooterHost | null {
  if (input.item.kind === "user_message" || !isResponseBoundary(input.item, input.belowItem)) {
    return null;
  }

  const source = findTurnFooterSource({
    strategy: input.strategy,
    items: input.items,
    startIndex: input.index,
    boundaryAboveItems: input.boundaryAboveItems,
    boundaryAboveIndex: input.boundaryAboveIndex,
  });
  if (!source || input.auxiliaryTurnFooter?.itemId === source.item.id) {
    return null;
  }
  return createTurnFooterHost({
    strategy: input.strategy,
    item: source.item,
    items: source.items,
    index: source.index,
    timingByItemId: input.timingByItemId,
  });
}

function isToolSequenceItem(
  item: StreamItem | null,
): item is Extract<StreamItem, { kind: "tool_call" | "thought" | "todo_list" }> {
  return item?.kind === "tool_call" || item?.kind === "thought" || item?.kind === "todo_list";
}

function getToolSequence(input: {
  item: StreamItem;
  aboveItem: StreamItem | null;
  belowItem: StreamItem | null;
}): StreamToolSequence {
  if (!isToolSequenceItem(input.item)) {
    return "none";
  }

  const hasAbove =
    isToolSequenceItem(input.aboveItem) && continuesTurn(input.aboveItem, input.item);
  const hasBelow =
    isToolSequenceItem(input.belowItem) && continuesTurn(input.item, input.belowItem);
  if (hasAbove && hasBelow) {
    return "middle";
  }
  if (hasAbove) {
    return "last";
  }
  if (hasBelow) {
    return "first";
  }
  return "single";
}

function getSegmentNeighbor(input: {
  strategy: StreamStrategy;
  items: StreamItem[];
  index: number;
  relation: "above" | "below";
  boundaryIndex: number | null;
  boundaryItem: StreamItem | null;
}): StreamItem | null {
  const neighbor = input.strategy.getNeighborItem(input.items, input.index, input.relation);
  if (neighbor) {
    return neighbor;
  }
  if (input.index === input.boundaryIndex) {
    return input.boundaryItem;
  }
  return null;
}

// Last layout emitted for each stream item. A row only rerenders when its layout item identity
// changes, so an item whose render-relevant layout is unchanged must keep its previous object even
// when the surrounding array was rebuilt (a new row shifts every index in a newest-first list).
const previousLayoutItemByStreamItem = new WeakMap<StreamItem, StreamLayoutItem>();

function areTurnFooterHostsEqual(
  left: TurnFooterHost | null,
  right: TurnFooterHost | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.itemId === right.itemId &&
    left.timing?.completedAt.getTime() === right.timing?.completedAt.getTime() &&
    left.items.length === right.items.length &&
    left.items.every((item, index) => item === right.items[index])
  );
}

function areLayoutItemsEquivalent(previous: StreamLayoutItem, next: StreamLayoutItem): boolean {
  return (
    previous.item === next.item &&
    previous.aboveItem === next.aboveItem &&
    previous.belowItem === next.belowItem &&
    previous.gapBelow === next.gapBelow &&
    areTurnFooterHostsEqual(previous.completedFooter, next.completedFooter) &&
    previous.toolSequence === next.toolSequence &&
    previous.isFirstInUserGroup === next.isFirstInUserGroup &&
    previous.isLastInUserGroup === next.isLastInUserGroup &&
    previous.isLastInToolSequence === next.isLastInToolSequence &&
    previous.frameOrder === next.frameOrder &&
    previous.phase === next.phase
  );
}

function shareLayoutItem(next: StreamLayoutItem): StreamLayoutItem {
  const previous = previousLayoutItemByStreamItem.get(next.item);
  if (previous && areLayoutItemsEquivalent(previous, next)) {
    return previous;
  }
  previousLayoutItemByStreamItem.set(next.item, next);
  return next;
}

/** The layout of the items from `from` to `to` (the others are neighbors, and where the footers' replies are read from). */
function layoutSegment(input: LayoutSegmentInput, from = 0, to = input.items.length): StreamLayoutItem[] {
  const laid: StreamLayoutItem[] = [];
  for (let index = from; index < to; index++) laid.push(layoutSegmentItem(input, input.items[index]!, index));
  return laid;
}

/** Test hook: rows laid out. */
export const layoutWork = { rows: 0 };

function layoutSegmentItem(
  input: LayoutSegmentInput,
  item: StreamItem,
  index: number,
): StreamLayoutItem {
  layoutWork.rows += 1;
  const aboveItem = getSegmentNeighbor({
    strategy: input.strategy,
    items: input.items,
    index,
    relation: "above",
    boundaryIndex: input.boundaryIndex,
    boundaryItem: input.boundaryAboveItem,
  });
  const belowItem = getSegmentNeighbor({
    strategy: input.strategy,
    items: input.items,
    index,
    relation: "below",
    boundaryIndex: input.boundaryIndex,
    boundaryItem: input.boundaryBelowItem,
  });
  const completedFooter = resolveCompletedFooter({
    strategy: input.strategy,
    items: input.items,
    index,
    item,
    belowItem,
    timingByItemId: input.timingByItemId,
    auxiliaryTurnFooter: input.auxiliaryTurnFooter,
    boundaryAboveItems: input.boundaryAboveItems,
    boundaryAboveIndex: input.boundaryAboveIndex,
  });

  return shareLayoutItem({
    item,
    aboveItem,
    belowItem,
    gapBelow: completedFooter ? 0 : getGapBetweenStreamItems(item, belowItem),
    completedFooter,
    toolSequence: getToolSequence({ item, aboveItem, belowItem }),
    isFirstInUserGroup: item.kind === "user_message" && aboveItem?.kind !== "user_message",
    isLastInUserGroup: item.kind === "user_message" && belowItem?.kind !== "user_message",
    isLastInToolSequence:
      isToolSequenceItem(item) &&
      !(isToolSequenceItem(belowItem) && continuesTurn(item, belowItem)),
    frameOrder: input.frameOrder,
    phase: input.phase,
  });
}

// Keyed by history array identity; inner key encodes the inputs that affect history layout.
// History layout is stable across text-chunk flushes because the liveHead boundary item's
// kind and id don't change when only its text grows.
const historyLayoutCache = new WeakMap<StreamItem[], Map<string, StreamLayoutItem[]>>();

/**
 * A page of older history changes the start of the history and nothing else. The rows of the page and the few after it that
 * its rows reach (a reply whose footer is read from above, a row whose neighbor changed) are laid out; the rows from the
 * first reply boundary among the ones both lists share keep the layout they had. Undefined when the lists share no reply boundary.
 */
function layoutHistoryInFront(
  previous: { history: StreamItem[]; layout: StreamLayoutItem[] },
  input: LayoutSegmentInput,
): StreamLayoutItem[] | undefined {
  const front = frontChange(previous.history, input.items);
  if (!front) return undefined;
  const { items } = input;
  let settled = front.nextFront + 1;
  while (settled < items.length && !isResponseBoundary(items[settled - 1]!, items[settled]!)) settled++;
  if (settled >= items.length) return undefined;
  const kept = previous.history.length - (items.length - settled);
  return madeInFront(layoutSegment(input, 0, settled).concat(previous.layout.slice(kept)), previous.layout, kept, settled);
}

/** `layoutStream` with the memory of the history it laid out last, to lay out a page of older history by itself. */
export function createStreamLayout(): (input: StreamLayoutInput) => StreamLayout {
  let last: { history: StreamItem[]; key: string; layout: StreamLayoutItem[] } | undefined;
  return (input) => {
    const auxiliaryTurnFooter = resolveAuxiliaryTurnFooter(input);
    const hasAuxiliaryFooter = input.isTurnActive || auxiliaryTurnFooter !== null;
    const historyBoundaryIndex = input.strategy.getHistoryLiveBoundaryIndex(input.history);
    const liveHeadBoundaryIndex = input.strategy.getLiveHeadHistoryBoundaryIndex(input.liveHead);
    const historyBoundaryItem =
      historyBoundaryIndex === null ? null : (input.history[historyBoundaryIndex] ?? null);
    const liveHeadBoundaryItem =
      liveHeadBoundaryIndex === null ? null : (input.liveHead[liveHeadBoundaryIndex] ?? null);
    const frameOrder = input.strategy.getFrameChildOrder();

    let history: StreamLayoutItem[];
    if (input.history.length > 0) {
      // The cache key encodes every input that can change history layout. The boundary turn ID
      // is membership, so changing it must not reuse a layout from the adjacent turn. The boundary is
      // counted from the end, which a page of older history in front does not move.
      const historyCacheKey = [
        frameOrder,
        historyBoundaryIndex === null ? "null" : input.history.length - historyBoundaryIndex,
        liveHeadBoundaryItem?.id ?? "null",
        liveHeadBoundaryItem?.kind ?? "null",
        liveHeadBoundaryItem?.turnId ?? "null",
        auxiliaryTurnFooter?.itemId ?? "null",
        hasAuxiliaryFooter ? "footer" : "no-footer",
      ].join(":");
      let byKey = historyLayoutCache.get(input.history);
      if (!byKey) {
        byKey = new Map();
        historyLayoutCache.set(input.history, byKey);
      }
      const cached = byKey.get(historyCacheKey);
      if (cached) {
        history = cached;
      } else {
        const segment: LayoutSegmentInput = {
          strategy: input.strategy,
          items: input.history,
          timingByItemId: input.timingByItemId,
          auxiliaryTurnFooter,
          hasAuxiliaryFooter,
          frameOrder,
          boundaryIndex: historyBoundaryIndex,
          boundaryAboveItem: null,
          boundaryBelowItem: liveHeadBoundaryItem,
          boundaryAboveItems: null,
          boundaryAboveIndex: null,
          phase: "complete",
        };
        history = (last && last.key === historyCacheKey && layoutHistoryInFront(last, segment)) || layoutSegment(segment);
        byKey.set(historyCacheKey, history);
      }
      last = { history: input.history, key: historyCacheKey, layout: history };
    } else {
      history = [];
    }

    const liveHead = layoutSegment({
      strategy: input.strategy,
      items: input.liveHead,
      timingByItemId: input.timingByItemId,
      auxiliaryTurnFooter,
      hasAuxiliaryFooter,
      frameOrder,
      boundaryIndex: liveHeadBoundaryIndex,
      boundaryAboveItem: historyBoundaryItem,
      boundaryBelowItem: null,
      boundaryAboveItems: input.history,
      boundaryAboveIndex: historyBoundaryIndex,
      phase: input.isTurnActive ? "streaming" : "complete",
    });

    return {
      history,
      liveHead,
      auxiliaryTurnFooter,
    };
  };
}
