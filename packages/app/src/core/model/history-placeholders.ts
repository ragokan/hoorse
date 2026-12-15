// The chat stream with the message index's placeholders and a Side chat's inherited history.
// A placeholder keeps only its structural role: an oversized synthetic or idle record still shapes
// the turns, an oversized user or assistant message does not become a row. Each one shows as a
// warning notice ("Message too large to show here") where the message was.
import type { MessageInfo } from "../types";
import type { NotificationItem, StreamItem } from "./chat-types";
import { isMessagePlaceholder } from "./fork";
import { OVERSIZE_MESSAGE_TEXT } from "./message-index";
import { createChatStream, type ChatStreamSnapshot } from "./rows";

export function createNativeHistoryStream(sessionID: string, forkedAt?: number, sideChatCreatedAt?: number) {
  const base = createChatStream(sessionID, forkedAt);
  const placeholders = new Map<string, MessageInfo>();
  const projections = new WeakMap<MessageInfo, MessageInfo>();
  let input: readonly MessageInfo[] | undefined;
  let projected: readonly MessageInfo[] = [];
  let previous: ChatStreamSnapshot | undefined;
  let previousIDs: readonly string[] | undefined;
  let snapshot: ChatStreamSnapshot | undefined;
  let notices = new Map<string, StreamItem>();

  function project(message: MessageInfo): MessageInfo | undefined {
    // OpenCode rekeys inherited fork messages, keeping their original creation times. Keep them
    // as model context, but show only messages created in the Side chat.
    if (sideChatCreatedAt !== undefined && message.time.created < sideChatCreatedAt) return undefined;
    if (!isMessagePlaceholder(message)) {
      placeholders.delete(message.id);
      return message;
    }
    placeholders.set(message.id, message);
    const type = message.metadata?.originalType;
    if (type === "user") return message;
    const cached = projections.get(message);
    if (cached) return cached;
    if (type === "synthetic") {
      const result: MessageInfo = { type, id: message.id, time: message.time, text: "" };
      projections.set(message, result);
      return result;
    }
    if (type === "idle") {
      const outcome = message.metadata?.originalOutcome;
      if (outcome !== "succeeded" && outcome !== "failed" && outcome !== "interrupted")
        throw new Error("Missing oversized idle outcome");
      const result: MessageInfo = { type, id: message.id, time: message.time, outcome };
      projections.set(message, result);
      return result;
    }
    return undefined;
  }

  function update(messages: readonly MessageInfo[]): ChatStreamSnapshot {
    if (messages !== input) {
      input = messages;
      const next: MessageInfo[] = [];
      for (const message of messages) {
        const shown = project(message);
        if (shown) next.push(shown);
      }
      projected =
        next.length === projected.length && next.every((message, index) => message === projected[index]) ? projected : next;
    }
    const current = base.update(projected);
    if (!placeholders.size) {
      if (current === previous && snapshot) return snapshot;
      previous = current;
      previousIDs = undefined;
      notices.clear();
      snapshot = current;
      return snapshot;
    }
    const ids = messages.map((message) => message.id);
    if (current === previous && previousIDs && ids.length === previousIDs.length && ids.every((id, i) => id === previousIDs![i]))
      return snapshot!;
    previous = current;
    previousIDs = ids;
    const positions = new Map(ids.map((id, index) => [id, index]));
    const nextNotices = new Map<string, StreamItem>();
    for (const [id, message] of [...placeholders].sort(
      (left, right) => (positions.get(left[0]) ?? Infinity) - (positions.get(right[0]) ?? Infinity),
    )) {
      if (!positions.has(id)) {
        placeholders.delete(id);
        continue;
      }
      const notice: NotificationItem = {
        kind: "notification",
        sourceType: "notification",
        id: `${id}:too-large`,
        messageId: id,
        timestamp: new Date(message.time.created),
        level: "warning",
        message: OVERSIZE_MESSAGE_TEXT,
      };
      nextNotices.set(id, notices.get(id) ?? notice);
    }
    notices = nextNotices;
    if (!notices.size) {
      snapshot = current;
      return snapshot;
    }
    // Native row keys start with their ascending message ID.
    const rowMessage = (row: StreamItem) => (row.messageId ? row.messageId : row.id.split(":")[0]!);
    const position = (row: StreamItem) => positions.get(rowMessage(row)) ?? Infinity;
    const headStart = current.head.length ? position(current.head[0]!) : Infinity;
    function merge(rows: readonly StreamItem[], head: boolean, old: readonly StreamItem[] | undefined) {
      const pending = [...notices].filter(([id]) => positions.get(id)! >= headStart === head);
      const result: StreamItem[] = [];
      let index = 0;
      for (const row of rows) {
        if (notices.has(rowMessage(row))) continue;
        while (index < pending.length && positions.get(pending[index]![0])! < position(row)) result.push(pending[index++]![1]);
        result.push(row);
      }
      while (index < pending.length) result.push(pending[index++]![1]);
      return old && old.length === result.length && old.every((row, rowIndex) => row === result[rowIndex]) ? old : result;
    }
    snapshot = {
      ...current,
      items: merge(current.items, false, snapshot?.items) as StreamItem[],
      head: merge(current.head, true, snapshot?.head) as StreamItem[],
    };
    return snapshot;
  }

  return {
    /** Projects `messages` (oldest first, as `messageIDs` lists them). */
    update,
    /** The rows of the projected messages (placeholders without a structural role left out). */
    rows: () => base.rows(),
  };
}