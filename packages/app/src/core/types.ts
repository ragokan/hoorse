// Wire types of the OpenCode V2 session model and the opencode-improved plugin, as the daemon
// tunnels them. What @opencode/client defines the same way is re-exported from it, so the app keeps
// no copy to drift. A type that differs is built from the client's with the differing keys
// overridden, and says why. Unknown extra fields are kept as they come.

import type {
  FormField,
  FormInfo as ClientFormInfo,
  JsonValue,
  LocationRef,
  PermissionRule,
  Project,
  PromptMention,
  PromptSkillAttachment,
  SessionInfo as ClientSessionInfo,
  SessionMessageAssistant,
  SessionMessageAssistantReasoning,
  SessionMessageAssistantText,
  SessionMessageAssistantTool,
  SessionMessageInfo,
  ToolFileContent as ClientToolFileContent,
  ToolTextContent,
} from "@opencode/client";

export type {
  AgentInfo as Agent,
  CommandInfo,
  FormAnswer,
  FormField,
  FormValue,
  ModelInfo as CatalogModel,
  ProviderInfo as Provider,
  TokenUsageInfo as TokenUsage,
  LocationRef,
  ModelRef,
  PermissionRequest,
  PermissionRule,
  Project,
  SessionStatus,
  SkillInfo,
  FileSystemEntry as FsEntry,
  PermissionReply as PermissionDecision,
  PromptAgentAttachment as AgentAttachment,
  PromptFileAttachment as StoredFileAttachment,
  SessionInboxDelivery as InboxDelivery,
  SessionInboxInfo as InboxItem,
  SessionStructuredError as StructuredError,
} from "@opencode/client";

/**
 * The client's `SessionInfo`, except `metadata` is not typed as JSON: the store writes the plugin's annotation
 * into it from unchecked values (`adoptListedSideChat`, `preservingNewerAnnotation` in host-store.ts).
 */
export type SessionInfo = Omit<ClientSessionInfo, "metadata"> & { metadata?: Record<string, unknown> };

/** A file sent with a prompt (`PromptInput.FileAttachment`): a `file:` or `data:` URI. */
export interface PromptFile {
  uri: string;
  source?: { type: "inline" } | { type: "uri"; uri: string };
  name?: string;
  description?: string;
  mention?: PromptMention;
}

/** The client's `PromptSkillAttachment` requires `name`; the composer attaches a skill as `{ id, mention }`. */
export type SkillAttachment = Omit<PromptSkillAttachment, "name"> & { name?: string };

/** `session.update` (`PATCH /api/session/:id`): the session's mutable properties. */
export interface SessionUpdate {
  title?: string;
  metadata?: Record<string, unknown>;
  permissions?: PermissionRule[];
  archived?: boolean;
}

// ---- Messages (V2) --------------------------------------------------------------------------

/** The client's `name` may also be `null`; the file pills (`tool-call-details.tsx`) take `undefined`. */
export type ToolFileContent = Omit<ClientToolFileContent, "name"> & { name?: string };
export type ToolContent = ToolTextContent | ToolFileContent;

/**
 * The client's tool states, except `content` may be empty: the reducer builds it from the event's, which may
 * have none (`session.tool.success`, reducer.ts).
 */
export type ToolState = WithLooseContent<SessionMessageAssistantTool["state"]>;
type WithLooseContent<State> = State extends unknown
  ? { [Key in keyof State]: Key extends "content" ? ToolContent[] : State[Key] }
  : never;

export type AssistantTool = Omit<SessionMessageAssistantTool, "state"> & { state: ToolState };
export type AssistantContent = SessionMessageAssistantText | SessionMessageAssistantReasoning | AssistantTool;

/** The client's `SessionMessageAssistant`, with the app's `AssistantContent`. */
export type AssistantMessage = Omit<SessionMessageAssistant, "content"> & { content: AssistantContent[] };

export type MessageInfo = Exclude<SessionMessageInfo, { type: "assistant" }> | AssistantMessage;
export type UserMessage = Extract<MessageInfo, { type: "user" }>;
/**
 * A stored prompt's file as a message read gives it: its bytes in `data`, or, with `media_blob` on (the reads ask for
 * media refs), `media:<hash>` in `uri` and its size in `bytes`. Plain text stays in `data`. The client's type knows
 * only the first.
 */
export type MessageFile = Omit<NonNullable<UserMessage["files"]>[number], "data"> & { data?: string; uri?: string; bytes?: number };
export type SyntheticMessage = Extract<MessageInfo, { type: "synthetic" }>;
export type IdleMessage = Extract<MessageInfo, { type: "idle" }>;
export type CompactionMessage = Extract<MessageInfo, { type: "compaction" }>;

// ---- Forms ----------------------------------------------------------------------------------

/**
 * The client's `FormInfo`, except `fields` may be empty (`replica-store.ts` builds them from the cached wire rows)
 * and the store sets `location` on "global" forms.
 */
export type FormInfo = Omit<ClientFormInfo, "fields"> & {
  fields: FormField[];
  /** Set by the store on "global" forms: the folder they belong to. */
  location?: LocationRef;
};

/**
 * A project after worktree folding: `previousProjectIDs` lists folded duplicates, `worktrees` the linked worktrees
 * OpenCode lists for it (`foldWorktreeProjects`). `temporary` is the
 * plugin's mark on a project in a throwaway folder (a temp root, or a tmp/.tmp/temp segment): the host
 * decides it, since paths are host paths, and Hoorse's project lists leave it out.
 */
export type CatalogProject = Project & {
  previousProjectIDs?: readonly string[];
  worktrees?: readonly string[];
  temporary?: boolean;
};

// ---- Events ---------------------------------------------------------------------------------

/**
 * One native event as the tunnel delivers it (the daemon keeps it unchanged). Loose on purpose: the
 * reducer switches on the `type` string and reads `data` unchecked, where the client's `V2Event`
 * is a union of about 150 shapes.
 */
export interface OpenCodeEvent {
  id?: string;
  type: string;
  data: any;
  created?: number;
  location?: LocationRef;
  metadata?: Record<string, JsonValue>;
}

/** The Hoorse daemon's hello, not the client's `ServerInfo`, which describes OpenCode's own server. */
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
