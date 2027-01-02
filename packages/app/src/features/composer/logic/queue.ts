// The queued prompts above the composer and the sent-message history recall reads.
import { inboxSender, type InboxItem, type MessageInfo, sessionOrigin } from "../../../core";

export interface QueuedMessage {
  id: string;
  text: string;
  /** A steer a turn ended without (`SessionTimeline.unsent`), not a queued prompt. */
  unsent: boolean;
  /** Who sent it, when another agent did (`inboxSender`). */
  from?: string;
}

/** The queued prompts and agents' messages and, when given, the steers no turn is going to pick up, in inbox order. */
export function queuedMessagesFromInbox(
  inbox: readonly InboxItem[] | undefined,
  unsent?: ReadonlySet<string>,
  titleOf?: (sessionID: string) => string | undefined,
): QueuedMessage[] {
  return (
    inbox?.flatMap((item) => {
      if (item.type !== "user") return [];
      const left = !!unsent?.has(item.id);
      if (item.delivery !== "queue" && !left) return [];
      const from = inboxSender(item, titleOf);
      return [{ id: item.id, text: item.payload.text, unsent: left, ...(from ? { from } : {}) }];
    }) ?? []
  );
}

export function queueSendDisabledReason(writable: boolean, pending: string | null): string | undefined {
  if (!writable) return "The session is not writable. Reconnect to the host.";
  return pending ? `${pending} is in progress.` : undefined;
}

export const QUEUE_EDIT_DISABLED_REASON = "OpenCode does not support editing queued messages.";

/** The user's sent texts, newest first (recall's `readSentMessages`). */
export function sentMessageTexts(messages: readonly MessageInfo[]): string[] {
  const texts: string[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as { type?: string; text?: unknown; metadata?: Record<string, unknown> };
    if (message?.type !== "user" || typeof message.text !== "string" || !message.text.trim() || sessionOrigin(message.metadata)) continue;
    if (texts[texts.length - 1] === message.text) continue;
    texts.push(message.text);
  }
  return texts;
}
