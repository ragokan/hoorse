// The queued prompts above the composer and the sent-message history recall reads.
import type { InboxItem, MessageInfo } from "../../../core";

export interface QueuedMessage {
  id: string;
  text: string;
}

export function queuedMessagesFromInbox(inbox: readonly InboxItem[] | undefined): QueuedMessage[] {
  return (
    inbox?.flatMap((item) =>
      item.type === "user" && item.delivery === "queue" ? [{ id: item.id, text: item.payload.text }] : [],
    ) ?? []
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
    const message = messages[index] as { type?: string; text?: unknown };
    if (message?.type !== "user" || typeof message.text !== "string" || !message.text.trim()) continue;
    if (texts[texts.length - 1] === message.text) continue;
    texts.push(message.text);
  }
  return texts;
}
