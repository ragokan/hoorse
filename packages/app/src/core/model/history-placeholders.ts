// The chat stream with the message index's placeholders and a Side chat's inherited history.
// A placeholder keeps only its structural role: an oversized synthetic or idle record still shapes
// the turns, an oversized user or assistant message does not become a row. Each one shows as a
// warning notice ("Message too large to show here") where the message was.
import type { MessageInfo } from "../types";
import type { NotificationItem, StreamItem } from "./chat-types";
import { isMessagePlaceholder } from "./fork";
import { OVERSIZE_MESSAGE_TEXT } from "./message-index";
import { addedInFront, madeInFront } from "./prepend";
import { createChatStream, type ChatStreamSnapshot } from "./rows";

export const nativeHistoryWork = { projects: 0 };

export function createNativeHistoryStream(sessionID: string, forkedAt?: number, sideChatCreatedAt?: number) {
  const base = createChatStream(sessionID, forkedAt);
  const placeholders = new Map<string, MessageInfo>();
  const projections = new WeakMap<MessageInfo, MessageInfo>();
  let input: readonly MessageInfo[] | undefined;
  let projected: readonly MessageInfo[] = [];
  let projectedIdentity = true;
  // How many messages are shown through each message; null while they all are, as they are.
  let shownThrough: number[] | null = null;
  let previous: ChatStreamSnapshot | undefined;
  let previousIDs: readonly string[] | undefined;
  let snapshot: ChatStreamSnapshot | undefined;
  let notices = new Map<string, StreamItem>();

  function project(message: MessageInfo): MessageInfo | undefined {
    nativeHistoryWork.projects += 1;
    // OpenCode rekeys inherited fork messages, keeping their original creation times. Keep them
    // as model context, but show only messages created in the Side chat.
    if (sideChatCreatedAt !== undefined && message.time.created < sideChatCreatedAt) return undefined;
    if (!isMessagePlaceholder(message)) {
      if (placeholders.size) placeholders.delete(message.id);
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
    const lead = input && messages !== input ? addedInFront(input, messages) : 0;
    if (lead > 0) {
      // A page of older history: the messages already shown keep their projection, shifted by what the page adds.
      const page: MessageInfo[] = [];
      let pageIdentity = true;
      const through: number[] = [];
      for (let index = 0; index < lead; index++) {
        const message = messages[index]!;
        const shown = project(message);
        if (shown) {
          page.push(shown);
          if (shown !== message) pageIdentity = false;
        } else pageIdentity = false;
        through.push(page.length);
      }
      if (shownThrough || !pageIdentity) {
        const before = shownThrough ?? Array.from({ length: input!.length }, (_, index) => index + 1);
        for (const count of before) through.push(count + page.length);
        shownThrough = through;
      }
      const previousProjected = projected;
      if (projectedIdentity && pageIdentity) projected = messages;
      else {
        projected = page.concat(projected);
        projectedIdentity = false;
      }
      madeInFront(projected, previousProjected, 0, page.length);
      input = messages;
    } else if (messages !== input) {
      const previousInput = input;
      let prefix = 0;
      if (previousInput) {
        const shared = Math.min(previousInput.length, messages.length);
        while (prefix < shared && messages[prefix] === previousInput[prefix]) prefix++;
      }
      input = messages;
      const prefixShown = prefix > 0 ? (shownThrough ? shownThrough[prefix - 1]! : prefix) : 0;
      const prefixIdentity = prefix === 0 ? true : projectedIdentity && prefixShown === prefix;
      const suffixShown: MessageInfo[] = [];
      const suffixThrough: number[] = [];
      let suffixIdentity = true;
      let shownCount = prefixShown;
      for (let index = prefix; index < messages.length; index++) {
        const message = messages[index]!;
        const shown = project(message);
        if (shown) {
          suffixShown.push(shown);
          shownCount += 1;
          if (shown !== message) suffixIdentity = false;
        } else {
          suffixIdentity = false;
        }
        suffixThrough.push(shownCount);
      }
      if (prefixIdentity && suffixIdentity) {
        projected = messages;
        projectedIdentity = true;
        shownThrough = null;
      } else {
        const through = shownThrough ? shownThrough.slice(0, prefix) : Array.from({ length: prefix }, (_, index) => index + 1);
        for (const count of suffixThrough) through.push(count);
        shownThrough = through;
        if (prefixIdentity) {
          const next = messages.slice(0, prefix);
          for (const message of suffixShown) next.push(message);
          projected = next;
        } else {
          const next = projected.slice(0, prefixShown);
          for (const message of suffixShown) next.push(message);
          projected = next;
        }
        projectedIdentity = false;
      }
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