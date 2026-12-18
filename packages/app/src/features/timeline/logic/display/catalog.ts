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
}

export interface HoorseToolEntry {
  label: ToolLabel;
  completedLabel: ToolLabel;
  context?: HoorseToolContext;
  detail?: HoorseToolDetailSpec;
}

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
} satisfies Record<string, HoorseToolEntry>;

type HoorseToolName = keyof typeof HOORSE_TOOL_CATALOG;

export function getHoorseToolEntry(leafName: string): HoorseToolEntry | undefined {
  return Object.prototype.hasOwnProperty.call(HOORSE_TOOL_CATALOG, leafName)
    ? HOORSE_TOOL_CATALOG[leafName as HoorseToolName]
    : undefined;
}
