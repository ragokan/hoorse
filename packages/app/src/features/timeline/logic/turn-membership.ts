import type { StreamItem } from "./stream-types";

/**
 * Canonical turn IDs take precedence. Timelines without them retain the legacy
 * trigger boundary rule; missing IDs cannot reconstruct historical batching.
 */
export function continuesTurn(previous: StreamItem | null, next: StreamItem | null): boolean {
  if (!previous || !next) return false;
  return continuesTimelineTurn(previous.turnId, next.turnId, isTurnTrigger(next));
}

/**
 * Every canonical turn owns its response, including system-triggered runs.
 */
export function continuesResponse(previous: StreamItem | null, next: StreamItem | null): boolean {
  if (!previous || !next) return false;
  return continuesTurn(previous, next);
}

export function isTurnBoundary(previous: StreamItem | null, next: StreamItem | null): boolean {
  return previous !== null && next !== null && !continuesTurn(previous, next);
}

export function isResponseBoundary(previous: StreamItem | null, next: StreamItem | null): boolean {
  return previous !== null && next !== null && !continuesResponse(previous, next);
}

/** Whether `item` begins a new chronological turn after `previous`. */
export function startsNewTurn(item: StreamItem, previous: StreamItem | null): boolean {
  return previous === null || isTurnBoundary(previous, item);
}

/** Inputs that start a turn when older history has no canonical turn IDs. */
export function isTurnTrigger(item: StreamItem): boolean {
  return isTimelineTurnTrigger(
    item.kind === "tool_call" && item.payload.source === "agent"
      ? { type: item.kind, ...item.payload.data }
      : { type: item.kind },
  );
}

/** Canonical run identity wins over trigger-shaped rows steered into that run. */
function continuesTimelineTurn(
  previousTurnId: string | undefined,
  nextTurnId: string | undefined,
  nextIsTrigger: boolean,
): boolean {
  if (previousTurnId !== undefined && nextTurnId !== undefined) {
    return previousTurnId === nextTurnId;
  }
  // Missing IDs cannot recover historical batching or steering. Each visible
  // trigger deterministically starts a turn in both paging and presentation.
  return !nextIsTrigger;
}

function isTimelineTurnTrigger(item: {
  type: string;
  name?: string;
  agentMessage?: unknown;
}): boolean {
  return (
    item.type === "user_message" ||
    (item.type === "tool_call" && (item.agentMessage !== undefined || item.name === "heartbeat"))
  );
}
