import { agentMessageEvent, type AgentMessage } from "../agent-message-contract";
import type { ToolCallDetail } from "../../../../core/index";
import { toSummaryText } from "./summary-text";

export interface AgentMessageDisplay {
  displayName: string;
  summary?: string;
  detail: ToolCallDetail;
}

/** Events read noun-first ("Agent finished"); the sender goes in the summary. */
const EVENT_LABELS: Record<AgentMessage["event"], string> = {
  message: "Message received",
  "peer-message": "Message received",
  finished: "Agent finished",
  errored: "Agent errored",
  "usage-limited": "Agent usage limited",
  canceled: "Agent canceled",
  "permission-required": "Agent needs permission",
  "question-required": "Agent has a question",
  closed: "Agent closed",
};

/** Presentation shared by clients; never used to encode provider prompts. */
export function buildAgentMessageDisplay(message: AgentMessage): AgentMessageDisplay {
  const summary = toSummaryText(message.sender.title ?? message.sender.id);
  return {
    displayName: EVENT_LABELS[agentMessageEvent(message)],
    ...(summary ? { summary } : {}),
    detail: {
      type: "plain_text",
      text: `From agent: ${message.sender.id}\n\n${message.text}`,
    },
  };
}
