import type { AgentMessage } from "../../../core/index";

export type { AgentMessage };

export function agentMessageEvent(message: Pick<AgentMessage, "event">): AgentMessage["event"] {
  return message.event;
}
