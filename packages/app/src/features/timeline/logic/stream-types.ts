import type { AgentMessage, TaskActivity, TodoEntry, ToolCallDetail, UserMessageAttachment } from "../../../core/index";

export type { TaskActivity, TodoEntry };

export type StreamItem =
  | UserMessageItem
  | PeerMessageItem
  | AssistantMessageItem
  | ThoughtItem
  | ToolCallItem
  | TodoListItem
  | NotificationItem
  | CompactionItem;

export interface UserMessageImageSource {
  uri: string;
  name: string;
  mime?: string;
}

export type AgentMessageEvent = AgentMessage["event"];

interface UserMessageItem {
  /** Attribution added by presentation for received agent messages. */
  sender?: AgentMessage["sender"];
  /** Set with `sender` when the row is an agent message row. */
  agentEvent?: AgentMessageEvent;
  /** Set with `agentEvent` when the daemon wrote what a person reads of the outcome. */
  agentNote?: string;
  /** Native scheduled input: preserve its body without attributing it to the user. */
  automationLabel?: string;
  kind: "user_message";
  id: string;
  messageId?: string;
  turnId?: string;
  text: string;
  timestamp: Date;
  images?: UserMessageImageSource[];
  attachments?: UserMessageAttachment[];
  /** The provider message's metadata (Trustme's author annotation lives at `metadata.trustme.author`). */
  metadata?: Record<string, unknown>;
}

export type AgentMessageRowItem = UserMessageItem & {
  sender: AgentMessage["sender"];
  agentEvent: AgentMessageEvent;
};

export function isAgentMessageRow(item: StreamItem): item is AgentMessageRowItem {
  return item.kind === "user_message" && item.agentEvent !== undefined && item.sender !== undefined;
}

interface PeerMessageItem {
  kind: "peer_message";
  id: string;
  messageId?: string;
  turnId?: string;
  timestamp: Date;
  sender: AgentMessage["sender"];
  text: string;
}

interface AssistantMessageItem {
  kind: "assistant_message";
  id: string;
  messageId?: string;
  turnId?: string;
  text: string;
  timestamp: Date;
}

type ThoughtStatus = "loading" | "ready";

export interface ThoughtItem {
  kind: "thought";
  id: string;
  messageId?: string;
  turnId?: string;
  text: string;
  timestamp: Date;
  status: ThoughtStatus;
}

export type ToolCallStatus = "running" | "completed" | "failed" | "canceled";

interface AgentToolCallData {
  callId: string;
  name: string;
  status: ToolCallStatus;
  error: unknown;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
}

export interface ToolCallItem {
  kind: "tool_call";
  id: string;
  images?: readonly import("../../../core").ToolImage[];
  messageId?: string;
  turnId?: string;
  timestamp: Date;
  payload: { source: "agent"; data: AgentToolCallData };
}

type NotificationLevel = "info" | "warning" | "error";

interface NotificationItem {
  kind: "notification";
  sourceType: "error" | "notification";
  id: string;
  messageId?: string;
  turnId?: string;
  timestamp: Date;
  level: NotificationLevel;
  message: string;
}

interface CompactionItem {
  kind: "compaction";
  id: string;
  messageId?: string;
  turnId?: string;
  timestamp: Date;
  status: "loading" | "completed";
  trigger?: "auto" | "manual";
  preTokens?: number;
}

interface TodoListItem {
  kind: "todo_list";
  id: string;
  messageId?: string;
  turnId?: string;
  timestamp: Date;
  items: TodoEntry[];
  activity: TaskActivity;
}
