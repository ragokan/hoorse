import type { AgentMessage, StreamItem, ToolCallItem, UserMessageItem } from "../../../core/index";

export type { StreamItem, TaskActivity, ThoughtItem, TodoEntry, ToolCallItem, UserMessageImageSource } from "../../../core/index";

export type AgentMessageEvent = AgentMessage["event"];
export type ToolCallStatus = ToolCallItem["payload"]["data"]["status"];

export type AgentMessageRowItem = UserMessageItem & {
  sender: AgentMessage["sender"];
  agentEvent: AgentMessageEvent;
};

export function isAgentMessageRow(item: StreamItem): item is AgentMessageRowItem {
  return item.kind === "user_message" && item.agentEvent !== undefined && item.sender !== undefined;
}
