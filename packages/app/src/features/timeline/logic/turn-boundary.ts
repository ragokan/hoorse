import type { StreamItem } from "./stream-types";

export interface AssistantTurnForkBoundary {
  boundaryMessageId: string;
}

/**
 * Where a footer's Fork ends: the reply the footer sits under, by that reply's own id, the name a
 * daemon restart that rebuilds the timeline keeps. The provider forks through it natively. A row
 * with no id of its own, such as a Hoorse error row, offers no Fork.
 */
export function resolveAssistantTurnForkBoundary(
  anchor: StreamItem | undefined,
): AssistantTurnForkBoundary | undefined {
  return anchor?.kind === "assistant_message" && anchor.messageId
    ? { boundaryMessageId: anchor.messageId }
    : undefined;
}
