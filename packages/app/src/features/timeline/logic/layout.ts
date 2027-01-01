import { frontChange, madeInFront } from "../../../core/model/prepend";
import { revealMarkdownForCopy } from "../markdown/hidden-code";
import type { TurnTiming } from "./turn-time";
import type { StreamItem } from "./stream-types";
import { getGapBetweenStreamItems } from "./spacing";
import { continuesTurn, isTurnBoundary } from "./turn-membership";

/**
 * The footer under a reply: the reply's rows (oldest first, from where its response begins to the reply itself), not where
 * they stand in the list, so a footer stays the same when a page of older history moves them.
 */
export interface TurnFooterHost {
  items: StreamItem[];
  timing?: TurnTiming;
}

export interface StreamLayoutItem {
  item: StreamItem;
  gapBelow: number;
  completedFooter: TurnFooterHost | null;
  phase: "streaming" | "complete";
}

export interface StreamLayout {
  history: StreamLayoutItem[];
  liveHead: StreamLayoutItem[];
  auxiliaryTurnFooter: TurnFooterHost | null;
}

/** Both lists oldest first, the live head after the history. */
export interface StreamLayoutInput {
  isTurnActive: boolean;
  history: StreamItem[];
  liveHead: StreamItem[];
  timingByItemId: Map<string, TurnTiming>;
}

interface LayoutSegmentInput {
  items: StreamItem[];
  /** What comes before the items: the history, for the live head. */
  before: StreamItem[];
  /** What comes after the last item: the live head's first, for the history. */
  after: StreamItem | null;
  timingByItemId: Map<string, TurnTiming>;
  auxiliaryTurnFooter: TurnFooterHost | null;
  phase: "streaming" | "complete";
}

/** What Copy turn copies: the response's texts, hidden characters in their code and link destinations written out. */
export function copyTextOf(host: TurnFooterHost): string {
  return host.items.flatMap((item) => (item.kind === "assistant_message" ? [revealMarkdownForCopy(item.text)] : [])).join("\n\n");
}

/**
 * The footer of the turn that ends at `index`: under its last text, which may stand in the items `before` these, else under
 * the call it ends with.
 */
function turnFooterHost(items: StreamItem[], index: number, before: StreamItem[], timingByItemId: Map<string, TurnTiming>): TurnFooterHost | null {
  let source = items[index]?.kind === "tool_call" ? { items, index } : null;
  let later: StreamItem | null = null;
  search: for (const [list, end] of [[items, index], [before, before.length - 1]] as const)
    for (let at = end; at >= 0; at--) {
      const item = list[at]!;
      if (later && !continuesTurn(item, later)) break search;
      if (item.kind === "assistant_message") {
        source = { items: list, index: at };
        break search;
      }
      later = item;
    }
  if (!source) return null;
  // The rows the footer's content is read from: up the response from the reply, as far as it goes.
  let start = source.index;
  while (start > 0 && continuesTurn(source.items[start - 1]!, source.items[start]!)) start--;
  return { items: source.items.slice(start, source.index + 1), timing: timingByItemId.get(source.items[source.index]!.id) };
}

function areTurnFooterHostsEqual(
  left: TurnFooterHost | null,
  right: TurnFooterHost | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.timing?.completedAt.getTime() === right.timing?.completedAt.getTime() &&
    left.items.length === right.items.length &&
    left.items.every((item, index) => item === right.items[index])
  );
}

// Last layout emitted for each stream item. A row only rerenders when its layout item identity
// changes, so an item whose layout says the same must keep its previous object even when the
// surrounding array was rebuilt.
const previousLayoutItemByStreamItem = new WeakMap<StreamItem, StreamLayoutItem>();

function shareLayoutItem(next: StreamLayoutItem): StreamLayoutItem {
  const previous = previousLayoutItemByStreamItem.get(next.item);
  if (
    previous &&
    previous.gapBelow === next.gapBelow &&
    previous.phase === next.phase &&
    areTurnFooterHostsEqual(previous.completedFooter, next.completedFooter)
  )
    return previous;
  previousLayoutItemByStreamItem.set(next.item, next);
  return next;
}

/** Test hook: rows laid out. */
export const layoutWork = { rows: 0 };

/** The layout of the items from the first to `to` (the others are neighbors, and where the footers' replies are read from). */
function layoutSegment(input: LayoutSegmentInput, to = input.items.length): StreamLayoutItem[] {
  const { items, auxiliaryTurnFooter } = input;
  const laid: StreamLayoutItem[] = [];
  for (let index = 0; index < to; index++) {
    layoutWork.rows += 1;
    const item = items[index]!;
    const below = items[index + 1] ?? input.after;
    let completedFooter: TurnFooterHost | null = null;
    if (item.kind !== "user_message" && isTurnBoundary(item, below)) {
      completedFooter = turnFooterHost(items, index, input.before, input.timingByItemId);
      // The turn's footer already stands at the end of the list.
      if (completedFooter && completedFooter.items.at(-1) === auxiliaryTurnFooter?.items.at(-1)) completedFooter = null;
    }
    laid.push(
      shareLayoutItem({
        item,
        gapBelow: completedFooter ? 0 : getGapBetweenStreamItems(item, below),
        completedFooter,
        phase: input.phase,
      }),
    );
  }
  return laid;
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
  while (settled < items.length && !isTurnBoundary(items[settled - 1]!, items[settled]!)) settled++;
  if (settled >= items.length) return undefined;
  const kept = previous.history.length - (items.length - settled);
  return madeInFront(layoutSegment(input, settled).concat(previous.layout.slice(kept)), previous.layout, kept, settled);
}

/** Lays the stream out, with the memory of the history it laid out last, to lay out a page of older history by itself. */
export function createStreamLayout(): (input: StreamLayoutInput) => StreamLayout {
  let last: { history: StreamItem[]; key: string; layout: StreamLayoutItem[] } | undefined;
  return ({ isTurnActive, history, liveHead, timingByItemId }) => {
    // The last turn's footer stands after every row, while nothing runs.
    const lastItems = liveHead.length > 0 ? liveHead : history;
    const auxiliaryTurnFooter = isTurnActive ? null : turnFooterHost(lastItems, lastItems.length - 1, [], timingByItemId);
    const after = liveHead[0] ?? null;

    // The key encodes every input that can change history layout. The boundary turn ID
    // is membership, so changing it must not reuse a layout from the adjacent turn.
    const key = [after?.id, after?.kind, after?.turnId, auxiliaryTurnFooter?.items.at(-1)?.id].map((part) => part ?? "null").join(":");
    let byKey = historyLayoutCache.get(history);
    if (!byKey) historyLayoutCache.set(history, (byKey = new Map()));
    let layout = byKey.get(key);
    if (!layout) {
      const segment: LayoutSegmentInput = { items: history, before: [], after, timingByItemId, auxiliaryTurnFooter, phase: "complete" };
      layout = (last?.key === key && layoutHistoryInFront(last, segment)) || layoutSegment(segment);
      byKey.set(key, layout);
    }
    last = { history, key, layout };

    return {
      history: layout,
      liveHead: layoutSegment({ items: liveHead, before: history, after: null, timingByItemId, auxiliaryTurnFooter, phase: isTurnActive ? "streaming" : "complete" }),
      auxiliaryTurnFooter,
    };
  };
}
