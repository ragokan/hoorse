import { frontChange } from "../../../core/model/prepend";
import type { StreamItem } from "./stream-types";
import { startsNewTurn } from "./turn-membership";

/** `completedAt` is when the turn's last item arrived: the stream has no turn-finished event. */
export interface TurnTiming {
  completedAt: Date;
}

export interface StreamTurnTiming {
  byItemId: Map<string, TurnTiming>;
}

interface OpenTurn {
  lastItemAt: Date | null;
  assistantIds: readonly string[];
  previousItem: StreamItem | null;
}

interface HeadTurnTiming {
  additions: Map<string, TurnTiming>;
  byItemId: Map<string, TurnTiming>;
}

interface TailTurnTiming {
  completed: Map<string, TurnTiming>;
  openTurn: OpenTurn;
  lastHead: HeadTurnTiming | null;
}

const EMPTY_OPEN_TURN: OpenTurn = {
  lastItemAt: null,
  assistantIds: [],
  previousItem: null,
};

function closeTurn(turn: OpenTurn, into: Map<string, TurnTiming>): void {
  if (!turn.lastItemAt) {
    return;
  }
  const timing: TurnTiming = { completedAt: turn.lastItemAt };
  let footerIds = turn.assistantIds;
  if (footerIds.length === 0 && turn.previousItem?.kind === "tool_call") {
    footerIds = [turn.previousItem.id];
  }
  for (const id of footerIds) {
    into.set(id, timing);
  }
}

/** Test hook: rows the turns were walked through. */
export const turnTimingWork = { rows: 0 };

function walkTurns(
  items: readonly StreamItem[],
  from: OpenTurn,
  into: Map<string, TurnTiming>,
): OpenTurn {
  let lastItemAt = from.lastItemAt;
  let assistantIds = [...from.assistantIds];
  let previousItem = from.previousItem;
  turnTimingWork.rows += items.length;
  for (const item of items) {
    if (startsNewTurn(item, previousItem)) {
      closeTurn({ lastItemAt, assistantIds, previousItem }, into);
      lastItemAt = null;
      assistantIds = [];
    }
    lastItemAt = item.timestamp;
    if (item.kind === "assistant_message") {
      assistantIds.push(item.id);
    }
    previousItem = item;
  }
  return { lastItemAt, assistantIds, previousItem };
}

function areTimingsEqual(a: Map<string, TurnTiming>, b: Map<string, TurnTiming>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [id, timing] of a) {
    const other = b.get(id);
    if (!other || other.completedAt.getTime() !== timing.completedAt.getTime()) {
      return false;
    }
  }
  return true;
}

// The tail walk is cached by array identity so a streamed delta, which only replaces the
// head, walks the head from the carried open turn. The returned Map keeps its identity
// while the head adds no completed turn, so memos keyed on it do not miss per tick.
const tailTurnTimingCache = new WeakMap<StreamItem[], TailTurnTiming>();

function walkTail(tail: StreamItem[]): TailTurnTiming {
  const completed = new Map<string, TurnTiming>();
  const openTurn = walkTurns(tail, EMPTY_OPEN_TURN, completed);
  return { completed, openTurn, lastHead: null };
}

/**
 * The walk of `tail` when it differs from `previous` (the tail `timing` was walked from) only at its start, as a page of older
 * history makes it. The start is walked again, through the turn that crosses into the items both share, up to the first
 * place where a turn ends in both lists; the turns after it keep their timing. Undefined when no turn ends in both.
 */
function walkTailInFront(previous: { tail: StreamItem[]; timing: TailTurnTiming }, tail: StreamItem[]): TailTurnTiming | undefined {
  const front = frontChange(previous.tail, tail);
  if (!front) return undefined;
  const { previousFront, nextFront } = front;
  const completed = new Map<string, TurnTiming>();
  let open = walkTurns(tail.slice(0, nextFront), EMPTY_OPEN_TURN, completed);
  let taken = 0;
  for (; ; taken++) {
    const at = nextFront + taken;
    if (at === tail.length) return undefined;
    const item = tail[at]!;
    const startsNew = startsNewTurn(item, open.previousItem);
    const startedBefore = taken === 0 ? startsNewTurn(item, previousFront > 0 ? previous.tail[previousFront - 1]! : null) : startsNew;
    if (startsNew && startedBefore) break;
    open = walkTurns([item], open, completed);
  }
  closeTurn(open, completed);
  // What the turns before that place held in the list `timing` was walked from goes; what they hold now comes.
  const replaced = new Map<string, TurnTiming>();
  closeTurn(walkTurns(previous.tail.slice(0, previousFront + taken), EMPTY_OPEN_TURN, replaced), replaced);
  const merged = new Map(previous.timing.completed);
  for (const id of replaced.keys()) merged.delete(id);
  for (const [id, timing] of completed) merged.set(id, timing);
  return { completed: merged, openTurn: previous.timing.openTurn, lastHead: null };
}

function resolveByItemId(
  tail: TailTurnTiming,
  additions: Map<string, TurnTiming>,
): Map<string, TurnTiming> {
  if (additions.size === 0) {
    return tail.completed;
  }
  if (tail.lastHead && areTimingsEqual(tail.lastHead.additions, additions)) {
    return tail.lastHead.byItemId;
  }
  const byItemId = new Map(tail.completed);
  for (const [id, timing] of additions) {
    byItemId.set(id, timing);
  }
  tail.lastHead = { additions, byItemId };
  return byItemId;
}

interface TurnTimingParams {
  isTurnActive: boolean;
  tail: StreamItem[];
  head: StreamItem[];
}

/** A page of older history changes the start of the tail only, so a stream view keeps its own to walk just that start. */
export function createStreamTurnTiming(): (params: TurnTimingParams) => StreamTurnTiming {
  let last: { tail: StreamItem[]; timing: TailTurnTiming } | undefined;
  function getTailTurnTiming(tail: StreamItem[]): TailTurnTiming {
    const cached = tailTurnTimingCache.get(tail);
    if (cached) return cached;
    const timing = (last && walkTailInFront(last, tail)) ?? walkTail(tail);
    tailTurnTimingCache.set(tail, timing);
    last = { tail, timing };
    return timing;
  }
  return (params) => {
    const tail = getTailTurnTiming(params.tail);
    const additions = new Map<string, TurnTiming>();
    const openTurn = walkTurns(params.head, tail.openTurn, additions);
    if (!params.isTurnActive) {
      closeTurn(openTurn, additions);
    }
    return { byItemId: resolveByItemId(tail, additions) };
  };
}
