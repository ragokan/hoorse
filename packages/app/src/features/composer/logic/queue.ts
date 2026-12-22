// The queued prompts above the composer and the sent-message history recall reads.
import { inboxSender, type InboxItem, type MessageInfo } from "../../../core";

export interface QueuedMessage {
  id: string;
  text: string;
  /** A steer a turn ended without (`SessionTimeline.unsent`), not a queued prompt. */
  unsent: boolean;
  /** Who sent it, when another agent did (`inboxSender`). */
  from?: string;
}

/** The queued prompts and agents' messages and, when given, the steers no turn is going to pick up, in inbox order. */
export function queuedMessagesFromInbox(inbox: readonly InboxItem[] | undefined, unsent?: ReadonlySet<string>): QueuedMessage[] {
  return (
    inbox?.flatMap((item) => {
      const from = inboxSender(item);
      // A synthetic input is listed only as another chat's message: the system's notes are not.
      if (item.type !== "user" && (item.type !== "synthetic" || !from)) return [];
      const left = item.type === "user" && !!unsent?.has(item.id);
      if (item.delivery !== "queue" && !left) return [];
      // A chat's message is wrapped for the model: its preview is what a person reads.
      const preview = item.type === "synthetic" ? item.payload.metadata?.preview : undefined;
      return [{ id: item.id, text: typeof preview === "string" ? preview : item.payload.text, unsent: left, ...(from ? { from } : {}) }];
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
    const message = messages[index] as { type?: string; text?: unknown };
    if (message?.type !== "user" || typeof message.text !== "string" || !message.text.trim()) continue;
    if (texts[texts.length - 1] === message.text) continue;
    texts.push(message.text);
  }
  return texts;
}
