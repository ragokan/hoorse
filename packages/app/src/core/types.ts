// Wire types of the OpenCode V2 session model and the opencode-improved plugin, as the daemon
// tunnels them. Hand-written mirror of node_modules/@opencode/schema/dist/{session,session-message,
// tool,permission,form,session-inbox,prompt-input}.js. Unknown extra fields are kept as they come.

import type {
  CommandInfo as ClientCommandInfo,
  FileSystemEntry,
  ModelRef as ClientModelRef,
  PermissionRule as ClientPermissionRule,
  PromptMention as ClientPromptMention,
  SessionInboxDelivery,
} from "@opencode/client";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type ModelRef = ClientModelRef;

export interface LocationRef {
  directory: string;
  workspaceID?: string;
}

export interface StructuredError {
  type: string;
  message: string;
  status?: number;
  response?: { body: string };
  retryAfterMs?: number;
}

export interface TokenUsage {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
  [key: string]: unknown;
}

export type PermissionRule = ClientPermissionRule;

export interface SessionInfo {
  id: string;
  parentID?: string;
  fork?: { sessionID: string; boundary: unknown };
  projectID: string;
  agent?: string;
  model?: ModelRef;
  cost: number;
  tokens: TokenUsage;
  /** Outcome of the last completed execution, recorded at `time.idle`. */
  outcome?: "succeeded" | "failed" | "interrupted";
  time: {
    created: number;
    updated: number;
    /** Start of the most recent execution. */
    busy?: number;
    /** End of the most recent completed execution. */
    idle?: number;
    viewed?: number;
    archived?: number;
  };
  title?: string;
  location: LocationRef;
  subpath?: string;
  metadata?: Record<string, unknown>;
  permissions?: PermissionRule[];
  revert?: unknown;
}

/** Derived per session: busy while an execution runs, retry while it waits to retry. */
export type SessionStatus =
  | { type: "idle" }
  | { type: "busy" }
  | { type: "retry"; attempt: number; next: number; message: string };

// ---- Prompt input ---------------------------------------------------------------------------

export type PromptMention = ClientPromptMention;

/** A file in a stored user message (inline base64 data). */
export interface StoredFileAttachment {
  data: string;
  mime: string;
  source: { type: "inline" } | { type: "uri"; uri: string };
  name?: string;
  description?: string;
  mention?: PromptMention;
}

/** A file sent with a prompt (`PromptInput.FileAttachment`): a `file:` or `data:` URI. */
export interface PromptFile {
  uri: string;
  source?: { type: "inline" } | { type: "uri"; uri: string };
  name?: string;
  description?: string;
  mention?: PromptMention;
}

export interface AgentAttachment {
  name: string;
  mention?: PromptMention;
}

export interface SkillAttachment {
  id: string;
  name?: string;
  text?: string;
  mention?: PromptMention;
}

/** `Command.Info` (`GET /api/command`): a slash command registered at a folder. */
export type CommandInfo = ClientCommandInfo;

/** `Skill.Info` (`GET /api/skill`): a skill at a folder; `content` is its SKILL.md body. */
export interface SkillInfo {
  id: string;
  name: string;
  description?: string;
  autoinvoke?: boolean;
  path?: string;
  content?: string;
}

/** `FileSystem.Entry` (`GET /api/fs/find`): a path relative to the folder searched. */
export type FsEntry = FileSystemEntry;

/** An inbox item's delivery: `queue` waits for the turn to end, `steer` joins the running turn. */
export type InboxDelivery = SessionInboxDelivery;

/** `session.update` (`PATCH /api/session/:id`): the session's mutable properties. */
export interface SessionUpdate {
  title?: string;
  metadata?: Record<string, unknown>;
  permissions?: PermissionRule[];
  archived?: boolean;
}

// ---- Messages (V2) --------------------------------------------------------------------------

export interface ToolTextContent {
  type: "text";
  text: string;
}
export interface ToolFileContent {
  type: "file";
  uri: string;
  mime: string;
  name?: string;
}
export type ToolContent = ToolTextContent | ToolFileContent;

export type ToolState =
  | { status: "streaming"; input: string }
  | { status: "running"; input: Record<string, unknown>; metadata: Record<string, unknown> }
  | {
      status: "completed";
      input: Record<string, unknown>;
      content: ToolContent[];
      metadata?: Record<string, unknown>;
    }
  | {
      status: "error";
      input: Record<string, unknown>;
      error: StructuredError;
      content?: ToolContent[];
      metadata?: Record<string, unknown>;
    };

export interface AssistantTool {
  type: "tool";
  id: string;
  name: string;
  executed?: boolean;
  native?: Record<string, unknown>;
  state: ToolState;
  time: { created: number; ran?: number; completed?: number };
}
export interface AssistantText {
  type: "text";
  text: string;
  native?: Record<string, unknown>;
}
export interface AssistantReasoning {
  type: "reasoning";
  text: string;
  native?: Record<string, unknown>;
  time?: { created: number; completed?: number };
}
export type AssistantContent = AssistantText | AssistantReasoning | AssistantTool;

interface MessageBase {
  id: string;
  metadata?: Record<string, unknown>;
  time: { created: number };
}

export interface UserMessage extends MessageBase {
  type: "user";
  text: string;
  files?: StoredFileAttachment[];
  agents?: AgentAttachment[];
  skills?: SkillAttachment[];
}
export interface SyntheticMessage extends MessageBase {
  type: "synthetic";
  text: string;
  description?: string;
}
export interface SystemMessage extends MessageBase {
  type: "system";
  text: string;
  description?: string;
}
export interface SkillMessage extends MessageBase {
  type: "skill";
  skill: string;
  name: string;
  text: string;
}
export interface ShellMessage extends Omit<MessageBase, "time"> {
  type: "shell";
  shellID: string;
  command: string;
  status: "running" | "exited" | "timeout" | "killed";
  exit?: number;
  output?: { output: string; cursor: number; size: number; truncated: boolean } | string;
  time: { created: number; completed?: number };
}
export interface AssistantMessage extends Omit<MessageBase, "time"> {
  type: "assistant";
  agent: string;
  model: ModelRef;
  content: AssistantContent[];
  snapshot?: { start?: string; end?: string; files?: string[] };
  finish?: string;
  rawFinish?: string;
  native?: Record<string, unknown>;
  cost?: number;
  tokens?: TokenUsage;
  error?: StructuredError;
  retry?: { attempt: number; at: number; error: StructuredError };
  time: { created: number; firstToken?: number; streamed?: number; completed?: number };
}
export type CompactionMessage = MessageBase & {
  type: "compaction";
  reason: "auto" | "manual";
  cost?: number;
  tokens?: TokenUsage;
} & (
    | { status: "running"; summary: string }
    | { status: "completed"; summary: string; model?: ModelRef; native?: Record<string, unknown> }
    | { status: "failed"; error: StructuredError }
  );
export interface IdleMessage extends MessageBase {
  type: "idle";
  outcome: "succeeded" | "failed" | "interrupted";
  error?: StructuredError;
}
export interface AgentSwitchedMessage extends MessageBase {
  type: "agent-switched";
  agent: string;
  previous?: string;
}
export interface ModelSwitchedMessage extends MessageBase {
  type: "model-switched";
  model: ModelRef;
  previous?: ModelRef;
}
export interface LocationSwitchedMessage extends MessageBase {
  type: "location-switched";
  location: LocationRef;
  projectID?: string;
  subpath?: string;
  previous?: { location: LocationRef; projectID?: string; subpath?: string };
}

export type MessageInfo =
  | UserMessage
  | SyntheticMessage
  | SystemMessage
  | SkillMessage
  | ShellMessage
  | AssistantMessage
  | CompactionMessage
  | IdleMessage
  | AgentSwitchedMessage
  | ModelSwitchedMessage
  | LocationSwitchedMessage;

// ---- Inbox ----------------------------------------------------------------------------------

export type Delivery = SessionInboxDelivery;
interface InboxBase {
  id: string;
  sessionID: string;
  time: { created: number };
  delivery: Delivery;
}
export type InboxItem =
  | (InboxBase & {
      type: "user";
      payload: {
        text: string;
        files?: StoredFileAttachment[];
        agents?: AgentAttachment[];
        skills?: SkillAttachment[];
        metadata?: Record<string, unknown>;
      };
    })
  | (InboxBase & {
      type: "synthetic";
      payload: { text: string; description?: string; metadata?: Record<string, unknown> };
    })
  | (InboxBase & { type: "compaction"; payload: Record<string, never> })
  | (InboxBase & {
      type: "move";
      payload: { location: LocationRef; projectID: string; subpath?: string };
    });

// ---- Permissions and forms ------------------------------------------------------------------

export interface PermissionRequest {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  save?: string[];
  metadata?: Record<string, unknown>;
  source?: { type: "tool"; messageID: string; id: string };
  message?: string;
}
export type PermissionDecision = "once" | "always" | "reject";

export interface FormOption {
  value: string;
  label: string;
  description?: string;
}
export interface FormWhen {
  key: string;
  op: "eq" | "neq";
  value: string | number | boolean;
}
interface FieldBase {
  key: string;
  title?: string;
  description?: string;
  required?: boolean;
  hidden?: boolean;
  when?: FormWhen[];
}
export type FormField =
  | (FieldBase & {
      type: "string";
      format?: "email" | "uri" | "date" | "date-time";
      minLength?: number;
      maxLength?: number;
      pattern?: string;
      placeholder?: string;
      default?: string;
      options?: FormOption[];
      custom?: boolean;
    })
  | (FieldBase & { type: "number" | "integer"; minimum?: number; maximum?: number; default?: number })
  | (FieldBase & { type: "boolean"; default?: boolean })
  | (FieldBase & {
      type: "multiselect";
      options: FormOption[];
      minItems?: number;
      maxItems?: number;
      custom?: boolean;
      default?: string[];
    })
  | { key: string; type: "external"; url: string; title?: string; description?: string };

export interface FormInfo {
  id: string;
  /** A session id, or "global" for folder-wide (MCP elicitation) forms. */
  sessionID: string;
  title: string;
  metadata?: Record<string, unknown>;
  fields: FormField[];
  /** Set by the store on "global" forms: the folder they belong to. */
  location?: LocationRef;
}
export type FormValue = string | number | boolean | string[];
export type FormAnswer = Record<string, FormValue>;

// ---- Projects -------------------------------------------------------------------------------

export interface Project {
  id: string;
  /** Absolute repository path. */
  canonical: string;
  vcs?: string;
  name?: string;
  icon?: { url?: string; override?: string; color?: string; [key: string]: unknown };
  commands?: { start?: string; [key: string]: unknown };
  time: { created: number; updated: number; active: number; archived?: number };
  /** Extra worktree folders. */
  sandboxes: string[];
  [key: string]: unknown;
}
/** A project after worktree folding: `previousProjectIDs` lists folded duplicates. */
export type CatalogProject = Project & { previousProjectIDs?: readonly string[] };

// ---- Catalog --------------------------------------------------------------------------------

export interface Agent {
  id: string;
  name: string;
  description?: string;
  model?: ModelRef;
  permissions?: PermissionRule[];
  color?: string;
  hidden?: boolean;
  mode?: string;
  [key: string]: unknown;
}
export interface CatalogModel {
  id: string;
  providerID: string;
  name: string;
  status?: string;
  enabled?: boolean;
  /** models.dev's model line, such as `claude-opus`. */
  family?: string;
  time?: { released: number };
  /** Thinking variants (`ModelRef.variant`). */
  variants: { id: string }[];
  experimental?: { speed?: { base: string; id: string; faster: boolean } };
  cost?: { input: number }[];
  limit?: { context: number; output: number };
  [key: string]: unknown;
}
export interface Provider {
  id: string;
  name: string;
  [key: string]: unknown;
}

// ---- Events ---------------------------------------------------------------------------------

/** One native event as the tunnel delivers it (the daemon keeps it unchanged). */
export interface OpenCodeEvent {
  id?: string;
  type: string;
  data: any;
  created?: number;
  location?: LocationRef;
  metadata?: Record<string, unknown>;
}

export interface ServerInfo {
  serverId: string;
  hostname?: string;
  version?: string;
  permissions: string[];
  /** The daemon's X25519 key for encrypted routes, as unpadded base64url. */
  e2eePublicKey?: string;
  /** Files' Delete moves entries to the Trash instead of deleting them permanently. */
  deleteMovesToTrash?: boolean;
}
