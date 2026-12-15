import type { AgentMessage } from "./agent-message-contract";
import type { ToolCallDetail, ToolCallIconName } from "../../../core/index";
import { isHoorseToolName } from "./tool-name";

export type ToolCallIcon = ToolCallIconName | "hoorse";

const TOOL_DETAIL_ICON_NAMES: Record<ToolCallDetail["type"], ToolCallIcon> = {
  shell: "square_terminal",
  read: "eye",
  edit: "pencil",
  write: "pencil",
  search: "search",
  fetch: "search",
  sub_agent: "bot",
  plain_text: "wrench",
  generated_media: "sparkles",
  question: "wrench",
  unknown: "wrench",
};

export function resolveToolCallIconName(
  toolName: string,
  detail?: ToolCallDetail,
  agentMessage?: AgentMessage,
): ToolCallIcon {
  // Agent messages are Hoorse deliveries; the wire detail's legacy "bot" icon is for old clients.
  if (agentMessage) {
    return "hoorse";
  }
  const lowerName = toolName.trim().toLowerCase();

  if (detail?.type === "plain_text" && detail.icon) {
    return detail.icon;
  }

  // Thoughts are rendered through ToolCall with unknown detail payloads.
  if (lowerName === "thinking" && (!detail || detail.type === "unknown")) {
    return "brain";
  }
  if (isHoorseToolName(lowerName)) {
    return "hoorse";
  }
  if (lowerName === "task") {
    return "bot";
  }

  if (detail) {
    return TOOL_DETAIL_ICON_NAMES[detail.type];
  }
  return "wrench";
}
