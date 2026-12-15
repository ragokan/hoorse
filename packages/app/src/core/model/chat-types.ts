// Display contracts of the chat timeline.
import type { ToolResultAttachment } from "@hoorse/protocol/opencode/tool-attachment";
import type { ToolFileContent } from "../types";

/** Provenance rendered by chat rows, supplied by the native session mapper. */
export interface AgentMessage {
  event:
    | "message"
    | "peer-message"
    | "finished"
    | "errored"
    | "usage-limited"
    | "canceled"
    | "permission-required"
    | "question-required"
    | "closed";
  group?: string;
  note?: string;
  sender: { id: string; serverId?: string; title?: string };
  text: string;
}

export interface QuestionAnswerField {
  key: string;
  question: string;
  answers: string[];
  optionLabels: string[];
}

export interface QuestionCard {
  type: "question";
  outcome: "answered" | "dismissed" | "canceled" | "failed" | "unavailable";
  questions: QuestionAnswerField[];
  notice?: string;
}

export type ToolCallIconName =
  | "wrench"
  | "square_terminal"
  | "eye"
  | "pencil"
  | "search"
  | "bot"
  | "sparkles"
  | "brain";

export type ToolCallDetail = {
  files?: ToolFileContent[];
  /** The Code Mode script that made the one call this detail describes. */
  script?: { code: string; output?: string };
} & (
  | QuestionCard
  | { type: "shell"; command: string; cwd?: string; output?: string; exitCode?: number | null }
  | { type: "read"; filePath: string; content?: string; offset?: number; limit?: number }
  | {
      type: "edit";
      filePath: string;
      filePaths?: string[];
      oldString?: string;
      newString?: string;
      unifiedDiff?: string;
    }
  | { type: "write"; filePath: string; content?: string }
  | {
      type: "search";
      query: string;
      toolName?: "search" | "grep" | "glob" | "web_search";
      content?: string;
      filePaths?: string[];
      webResults?: Array<{ title: string; url: string }>;
      annotations?: string[];
      numFiles?: number;
      numMatches?: number;
      durationMs?: number;
      durationSeconds?: number;
      truncated?: boolean;
      mode?: "content" | "files_with_matches" | "count";
    }
  | {
      type: "fetch";
      url: string;
      prompt?: string;
      result?: string;
      code?: number;
      codeText?: string;
      bytes?: number;
      durationMs?: number;
    }
  | {
      type: "sub_agent";
      subAgentType?: string;
      description?: string;
      prompt?: string;
      /** The destination host the model named, as an ID or label; unset for a local child. */
      host?: string;
      childSessionId?: string;
      log?: string;
      actions?: Array<{ index: number; toolName: string; summary?: string }>;
    }
  | { type: "plain_text"; label?: string; text?: string; icon?: ToolCallIconName }
  | {
      type: "generated_media";
      media: "image" | "video";
      phase: "rendering" | "queued" | "saved" | "failed" | "canceled";
      paths: readonly string[];
      prompt?: string;
      output?: string;
    }
  | { type: "unknown"; input: unknown; output: unknown }
);

export type UserMessageAttachment =
  | { type: "text"; title?: string | null }
  | { type: "uploaded_file"; fileName: string; mimeType: string; size: number };

export interface UserMessageImageSource {
  uri: string;
  name: string;
}

export type ToolImage = ToolResultAttachment;

export type ToolCallStatus = "running" | "completed" | "failed" | "canceled" | "executing";

export interface TodoEntry {
  text: string;
  completed: boolean;
  id?: string;
  status?: "pending" | "in_progress" | "completed" | "cancelled";
  activeForm?: string;
}

export type TaskActivity =
  | { type: "created"; count: number }
  | { type: "added" | "started" | "completed"; task: string };

// ---- Stream items (what the timeline renders) -----------------------------------------------

interface ItemBase {
  id: string;
  messageId?: string;
  turnId?: string;
  timestamp: Date;
}

export interface UserMessageItem extends ItemBase {
  kind: "user_message";
  /** Set when the row is a sub-agent's message to its parent. */
  sender?: AgentMessage["sender"];
  agentEvent?: AgentMessage["event"];
  agentNote?: string;
  automationLabel?: string;
  text: string;
  images?: UserMessageImageSource[];
  attachments?: UserMessageAttachment[];
  /** The provider message's metadata (Trustme's author annotation lives at `metadata.trustme.author`). */
  metadata?: Record<string, unknown>;
}
export interface PeerMessageItem extends ItemBase {
  kind: "peer_message";
  sender: AgentMessage["sender"];
  text: string;
}
export interface AssistantMessageItem extends ItemBase {
  kind: "assistant_message";
  text: string;
}
export interface ThoughtItem extends ItemBase {
  kind: "thought";
  text: string;
  status: "loading" | "ready";
}
export interface AgentToolCallData {
  callId: string;
  name: string;
  status: "running" | "completed" | "failed" | "canceled";
  error: unknown;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
}
export interface ToolCallItem extends ItemBase {
  kind: "tool_call";
  images?: readonly ToolImage[];
  payload: { source: "agent"; data: AgentToolCallData };
}
export interface NotificationItem extends ItemBase {
  kind: "notification";
  sourceType: "error" | "notification";
  level: "info" | "warning" | "error";
  message: string;
}
export interface CompactionItem extends ItemBase {
  kind: "compaction";
  status: "loading" | "completed";
  trigger?: "auto" | "manual";
  preTokens?: number;
}
export interface TodoListItem extends ItemBase {
  kind: "todo_list";
  items: TodoEntry[];
  activity: TaskActivity;
}

export type StreamItem =
  | UserMessageItem
  | PeerMessageItem
  | AssistantMessageItem
  | ThoughtItem
  | ToolCallItem
  | TodoListItem
  | NotificationItem
  | CompactionItem;
