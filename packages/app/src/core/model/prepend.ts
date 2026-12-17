// A page of older history changes the start of a list and nothing else. A stage that sees it can work on the page alone, and
// know it by how the list was made (`madeInFront`) instead of by comparing every item.

let lastId = 0;
const ids = new WeakMap<object, number>();
// By id, not by the array: a record that held the array it came from would keep every earlier list alive.
const madeFrom = new WeakMap<object, { from: number; previousFront: number; nextFront: number }>();

function idOf(list: object): number {
  let id = ids.get(list);
  if (id === undefined) ids.set(list, (id = ++lastId));
  return id;
}

/**
 * Says that `next` is `previous` with its first `previousFront` items replaced by the first `nextFront` of `next`: the rest are the
 * same items in the same order. Say it only of a list made so, and never change either list after.
 */
export function madeInFront<T extends object>(next: T, previous: object, previousFront: number, nextFront: number): T {
  madeFrom.set(next, { from: idOf(previous), previousFront, nextFront });
  return next;
}

/**
 * How `next` differs from `previous` when only their starts do: the first `nextFront` items of `next` stand where the first
 * `previousFront` of `previous` stood, and the rest are the same objects in the same order. A page of older history that lands
 * adds items in front, and replaces the few after them that its rows turn into another turn's. Undefined when the lists
 * share no end.
 */
export function frontChange<T>(
  previous: readonly T[],
  next: readonly T[],
): { previousFront: number; nextFront: number } | undefined {
  const made = madeFrom.get(next);
  if (made && made.from === ids.get(previous)) return { previousFront: made.previousFront, nextFront: made.nextFront };
  let shared = 0;
  const most = Math.min(previous.length, next.length);
  while (shared < most && previous[previous.length - 1 - shared] === next[next.length - 1 - shared]) shared++;
  return shared === 0 ? undefined : { previousFront: previous.length - shared, nextFront: next.length - shared };
}

/** How many items `next` holds in front of `previous`, the same objects in the same order after them: 0 if it is not so. */
export function addedInFront<T>(previous: readonly T[], next: readonly T[]): number {
  const change = previous.length > 0 && next.length > previous.length ? frontChange(previous, next) : undefined;
  return change && change.previousFront === 0 ? change.nextFront : 0;
}
