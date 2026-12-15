// "Move to background": the shell commands the running turn waits on, offered once they have run for 3 seconds.
import type { MessageInfo } from "../types";

export const BACKGROUND_COMMAND_DELAY_MS = 3_000;

export interface BlockingCommand {
  /** The first blocking shell's stream row id (`<messageID>:tool:<partID>`). */
  itemId: string;
  /** When it started running (the native execution clock). */
  started: number;
  /** How many shells block the turn ("Move all to background" when more than one). */
  count: number;
}

/** Matches OpenCode 2.3.0's BackgroundToolHint, using the native execution clock. */
export function blockingCommand(messages: readonly MessageInfo[]): BlockingCommand | null {
  const current = messages.findLast((message) => message.type === "assistant" && !message.time.completed);
  if (current?.type !== "assistant") return null;
  const parts = current.content.filter(
    (content) =>
      content.type === "tool" &&
      content.name === "shell" &&
      content.state.status === "running" &&
      // Permission approval and process creation must have finished.
      typeof content.state.metadata?.shellID === "string",
  );
  const part = parts[0];
  if (part?.type !== "tool" || part.state.status !== "running") return null;
  return { itemId: `${current.id}:tool:${part.id}`, started: part.time.ran ?? part.time.created, count: parts.length };
}

/** How long a command found now still waits before it is offered (at most 3 s, whatever the host's clock). */
export function backgroundCommandWait(command: BlockingCommand, now = Date.now()): number {
  return Math.max(0, Math.min(BACKGROUND_COMMAND_DELAY_MS, BACKGROUND_COMMAND_DELAY_MS - (now - command.started)));
}