import type { StreamItem } from "./stream-types";

const isUserMessageItem = (item?: StreamItem | null) => item?.kind === "user_message";
const isTurnItem = (item?: StreamItem | null) =>
  item?.kind === "assistant_message" || item?.kind === "tool_call" || item?.kind === "thought" || item?.kind === "todo_list";

/**
 * The gap below an item, the mockup's rhythm: 14 above every prompt, 8 between the blocks of a turn (text, tool calls,
 * thoughts, tasks) and 10 around anything else (notices, markers). A prompt with text brings its own air: the row of
 * copy, rewind and time under its bubble holds its room whether it shows or not (`UserMessage`), so nothing is added.
 */
export function getGapBetweenStreamItems(item: StreamItem | null, belowItem: StreamItem | null): number {
  if (!item || !belowItem) {
    return 0;
  }
  if (item.kind === "user_message") {
    return item.text.trim().length > 0 ? 0 : 10;
  }
  if (isUserMessageItem(belowItem)) {
    return 14;
  }
  if (isTurnItem(item) && isTurnItem(belowItem)) {
    return 8;
  }
  return 10;
}
