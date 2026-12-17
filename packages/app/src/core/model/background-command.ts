// "Move to background": the shell commands and Code Mode scripts the running turn waits on, offered once they have run for 3 seconds.
import type { AssistantMessage, MessageInfo } from "../types";

export const BACKGROUND_COMMAND_DELAY_MS = 3_000;

export interface BlockingCommand {
  /** The first blocking call's stream row id (`<messageID>:tool:<partID>`). */
  itemId: string;
  /** When it started running (the native execution clock). */
  started: number;
  /** How many calls block the turn ("Move all to background" when more than one). */
  count: number;
}

type ToolPart = Extract<AssistantMessage["content"][number], { type: "tool" }>;

/**
 * Whether the running call can move to the background. `session.background` moves what blocks the session: a `shell`
 * call, and a Code Mode `execute` script that runs as a job, which OpenCode marks `background` on its running call
 * (only with `full_codemode`, where the model has no `shell` tool and every command is a script). The commands inside
 * a script are not blocking calls of their own; subagents report back at once and never block.
 */
function movable(part: ToolPart, permissionPending: boolean): boolean {
  if (part.state.status !== "running") return false;
  if (part.name === "shell")
    // Permission approval and process creation must have finished.
    return typeof part.state.metadata?.shellID === "string";
  // A script's running call does not show a permission its own commands wait on.
  return part.name === "execute" && part.state.metadata?.background === true && !permissionPending;
}

/**
 * Matches OpenCode's BackgroundToolHint (the shell's in 2.3.0, a script's added to the TUI in 2.6.0), using the native
 * execution clock. `permissionPending`: the session waits on a permission request.
 */
export function blockingCommand(messages: readonly MessageInfo[], options: { permissionPending?: boolean } = {}): BlockingCommand | null {
  const current = messages.findLast((message) => message.type === "assistant" && !message.time.completed);
  if (current?.type !== "assistant") return null;
  const parts = current.content.filter((content): content is ToolPart => content.type === "tool" && movable(content, options.permissionPending === true));
  const part = parts[0];
  if (!part) return null;
  return { itemId: `${current.id}:tool:${part.id}`, started: part.time.ran ?? part.time.created, count: parts.length };
}

/** How long a command found now still waits before it is offered (at most 3 s, whatever the host's clock). */
export function backgroundCommandWait(command: BlockingCommand, now = Date.now()): number {
  return Math.max(0, Math.min(BACKGROUND_COMMAND_DELAY_MS, BACKGROUND_COMMAND_DELAY_MS - (now - command.started)));
}