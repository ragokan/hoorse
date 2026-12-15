/**
 * One entry per Hoorse tool: the timeline label, the context shown after it,
 * and how the expanded details lay out the call.
 *
 * Labels name the operation so truncation never hides it. Actions read verb-first
 * ("Send message"); the context goes in the summary.
 */

type ToolInput = Readonly<Record<string, unknown>>;
type ToolLabel = string | ((input: ToolInput) => string);

/** `targetAgent` is the target agent's title when known, else its ID. */
type HoorseToolContext = (input: ToolInput, targetAgent: string | undefined) => unknown;

export interface HoorseToolDetailSpec {
  promptField?: string;
  inputOrder?: readonly string[];
  outputFields?: readonly string[];
}

export interface HoorseToolEntry {
  label: ToolLabel;
  completedLabel: ToolLabel;
  context?: HoorseToolContext;
  detail?: HoorseToolDetailSpec;
}

const AGENT_FIELDS = [
  "title",
  "agentId",
  "provider",
  "profile",
  "sameFolderAs",
  "isolation",
  "path",
  "projectId",
  "mode",
  "worktreeSlug",
  "branchName",
  "baseBranch",
  "branch",
  "sessionMode",
  "modeId",
  "notifyOnFinish",
  "group",
  "permanent",
  "settings",
] as const;
const AUTOMATION_FIELDS = [
  "name",
  "id",
  "cron",
  "target",
  "timezone",
  "provider",
  "cwd",
  "isolation",
  "maxRuns",
  "expiresIn",
  "clearExpires",
] as const;

const AUTOMATION_OUTPUT = ["id", "status", "nextRunAt", "expiresAt"] as const;
const SESSION_FIELDS = ["sessionID", "host"] as const;

function field(...keys: string[]): HoorseToolContext {
  return (input) => keys.map((key) => input[key]).find(isPresent);
}

function targetAgent(): HoorseToolContext {
  return (_input, agent) => agent;
}

function isPresent(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "number";
}

const HOORSE_TOOL_CATALOG = {
  // OpenCode V2 plugin tools. Native `subagent` keeps its launch-marker presentation.
  hosts: { label: "List hosts", completedLabel: "Listed hosts" },
  models: {
    label: "List models",
    completedLabel: "Listed models",
    context: field("query", "provider", "type"),
    detail: { inputOrder: ["host", "query", "provider", "type", "all", "limit", "offset"] },
  },
  subagent_send: {
    label: (input) => (typeof input.formID === "string" ? "Answer question" : "Send message"),
    completedLabel: (input) =>
      typeof input.formID === "string" ? "Answered question" : "Sent message",
    context: (input, agent) => input.prompt ?? agent,
    detail: {
      promptField: "prompt",
      inputOrder: [...SESSION_FIELDS, "delivery", "formID", "answer"],
    },
  },
  subagent_status: {
    label: "Check subagent",
    completedLabel: "Checked subagent",
    context: targetAgent(),
    detail: { inputOrder: SESSION_FIELDS },
  },
  peer_send: {
    label: "Send peer message",
    completedLabel: "Sent peer message",
    context: targetAgent(),
    detail: { promptField: "message", inputOrder: ["sessionID", "delivery"] },
  },
  peer_status: {
    label: "Check peer",
    completedLabel: "Checked peer",
    context: targetAgent(),
    detail: { inputOrder: ["sessionID"] },
  },
  subagent_list: { label: "List subagents", completedLabel: "Listed subagents" },
  subagent_wait: {
    label: "Wait for subagents",
    completedLabel: "Waited for subagents",
    context: field("group"),
    detail: { inputOrder: ["group"] },
  },
  subagent_cancel: {
    label: "Cancel subagent",
    completedLabel: "Canceled subagent",
    context: targetAgent(),
    detail: { inputOrder: SESSION_FIELDS },
  },
  subagent_archive: {
    label: (input) =>
      typeof input.expectedTreeRevision === "string" ? "Archive subagent" : "Inspect archive",
    completedLabel: (input) =>
      typeof input.expectedTreeRevision === "string" ? "Archived subagent" : "Inspected archive",
    context: targetAgent(),
    detail: { inputOrder: [...SESSION_FIELDS, "expectedTreeRevision"] },
  },

  // Explicitly namespaced legacy tools remain readable.
  // Subagents
  create_subagent: {
    label: "Create subagent",
    completedLabel: "Created subagent",
    context: field("title", "initialPrompt"),
    detail: {
      promptField: "initialPrompt",
      inputOrder: AGENT_FIELDS,
      outputFields: ["agentId", "status", "currentModeId", "cwd", "branchedFrom"],
    },
  },
  send_subagent_prompt: {
    label: "Send message",
    completedLabel: "Sent message",
    context: field("prompt"),
    detail: {
      promptField: "prompt",
      inputOrder: AGENT_FIELDS,
      outputFields: ["status", "lastMessage", "permission"],
    },
  },
  get_subagent_status: {
    label: "Check subagent",
    completedLabel: "Checked subagent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId", "activityLimit"] },
  },
  list_subagents: {
    label: "List subagents",
    completedLabel: "Listed subagents",
    detail: { inputOrder: ["statuses", "sinceHours", "limit", "includeArchived"] },
  },
  cancel_subagent: {
    label: "Cancel subagent",
    completedLabel: "Canceled subagent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId"] },
  },
  archive_subagent: {
    label: "Archive subagent",
    completedLabel: "Archived subagent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId", "expectedTreeRevision"] },
  },

  // Hosts
  list_hosts: { label: "List hosts", completedLabel: "Listed hosts" },

  // Older transcripts still carry these tool IDs.
  create_schedule: {
    label: "Create automation",
    completedLabel: "Created automation",
    context: field("name", "cron"),
    detail: {
      promptField: "prompt",
      inputOrder: AUTOMATION_FIELDS,
      outputFields: AUTOMATION_OUTPUT,
    },
  },
  list_schedules: { label: "List automations", completedLabel: "Listed automations" },
  inspect_schedule: {
    label: "Inspect automation",
    completedLabel: "Inspected automation",
    context: field("id"),
    detail: { inputOrder: ["id"] },
  },
  schedule_logs: {
    label: "Read automation logs",
    completedLabel: "Read automation logs",
    context: field("id"),
    detail: { inputOrder: ["id"] },
  },
  delete_schedule: {
    label: "Delete automation",
    completedLabel: "Deleted automation",
    context: field("id"),
    detail: { inputOrder: ["id"] },
  },

  // MCP servers
  enable_mcp_server: {
    label: "Enable MCP server",
    completedLabel: "Enabled MCP server",
    context: field("name"),
    detail: { inputOrder: ["name"] },
  },

  // Providers
  list_models: {
    label: "List models",
    completedLabel: "Listed models",
    context: field("provider"),
    detail: { inputOrder: ["provider", "cwd", "settings"] },
  },
} satisfies Record<string, HoorseToolEntry>;

type HoorseToolName = keyof typeof HOORSE_TOOL_CATALOG;

export function getHoorseToolEntry(leafName: string): HoorseToolEntry | undefined {
  return Object.prototype.hasOwnProperty.call(HOORSE_TOOL_CATALOG, leafName)
    ? HOORSE_TOOL_CATALOG[leafName as HoorseToolName]
    : undefined;
}
