import { getHoorseToolActionLabel } from "./display/index";
import { isTurnTrigger } from "./turn-membership";

import type { ToolCallDetail } from "../../../core/index";
import { isAgentMessageRow, type ToolCallItem } from "./stream-types";

import { describeToolCall, isRunning, type GroupableItem, type ToolCallRun } from "./grouping";

const DIRECT_SEARCH_TOOL_SUFFIX_PATTERN = /(?:^|[_.:/])(?:web_search|llm_context)$/;

function editedPaths(detail: Extract<ToolCallDetail, { type: "edit" | "write" }>): string[] {
  if (detail.type === "edit" && detail.filePaths) return detail.filePaths;
  return [detail.filePath];
}

export interface OverviewSummary {
  thoughtCount: number;
  editedFileCount: number;
  commandCount: number;
  readFileCount: number;
  searchCount: number;
  otherToolCount: number;
  /** Messages from other agents that need nothing from the person: replies, finishes, closes, cancels. */
  agentMessageCount: number;
  /** Agents whose message says they errored. */
  agentErrorCount: number;
  /** Agents whose message asks the person for a permission or an answer. */
  agentRequestCount: number;
  hoorseActions: Record<string, number>;
}

export interface OverviewToolCallGroup {
  mode: "overview";
  run: ToolCallRun;
  summary: OverviewSummary;
  isLoading: boolean;
  isError: boolean;
  /** The latest item is a thought that is still streaming. */
  isThinking: boolean;
}

function isSearchCall(name: string): boolean {
  return DIRECT_SEARCH_TOOL_SUFFIX_PATTERN.test(name);
}

/** What a call counts as: an action by its label, files by their paths, else the summary's own count. */
type CountedAs =
  | { action: string }
  | { edited: readonly string[] }
  | { read: string }
  | { count: "commandCount" | "searchCount" | "otherToolCount" };

/** A group is summarized again by each change of a run, and its calls keep their item until they change themselves. */
const countedAs = new WeakMap<ToolCallItem, CountedAs>();

/** Test hook: calls read for what they count as. */
export const overviewWork = { calls: 0 };

function countOf(call: ToolCallItem): CountedAs {
  const known = countedAs.get(call);
  if (known) return known;
  overviewWork.calls += 1;
  const { name, detail, status } = describeToolCall(call);
  // Cancellation can happen before the operation commits.
  const action = getHoorseToolActionLabel(name, detail, status);
  const counted: CountedAs = action
    ? { action }
    : detail.type === "edit" || detail.type === "write"
      ? { edited: editedPaths(detail) }
      : detail.type === "read"
        ? { read: detail.filePath }
        : { count: detail.type === "shell" ? "commandCount" : detail.type === "search" || isSearchCall(name.trim().toLowerCase()) ? "searchCount" : "otherToolCount" };
  countedAs.set(call, counted);
  return counted;
}

/** Counts calls by what they did and messages by what they say, for any summary of a stretch of agent work. */
function summarizeToolCalls(calls: readonly GroupableItem[]): OverviewSummary {
  const editedFiles = new Set<string>();
  const readFiles = new Set<string>();
  const counts = { commandCount: 0, searchCount: 0, otherToolCount: 0 };
  let thoughtCount = 0;
  let agentMessageCount = 0;
  let agentErrorCount = 0;
  let agentRequestCount = 0;
  const hoorseActions: Record<string, number> = {};

  for (const call of calls) {
    if (call.kind === "thought") {
      thoughtCount += 1;
      continue;
    }
    // A message from an agent starts a turn like any trigger, so it is read before the trigger skip.
    if (isAgentMessageRow(call)) {
      if (call.agentEvent === "errored") agentErrorCount += 1;
      else if (call.agentEvent === "permission-required" || call.agentEvent === "question-required")
        agentRequestCount += 1;
      else agentMessageCount += 1;
      continue;
    }
    if (isTurnTrigger(call)) continue;
    const counted = countOf(call);
    if ("action" in counted) hoorseActions[counted.action] = (hoorseActions[counted.action] ?? 0) + 1;
    else if ("edited" in counted) for (const path of counted.edited) editedFiles.add(path);
    else if ("read" in counted) readFiles.add(counted.read);
    else counts[counted.count] += 1;
  }

  return {
    thoughtCount,
    editedFileCount: editedFiles.size,
    readFileCount: readFiles.size,
    ...counts,
    agentMessageCount,
    agentErrorCount,
    agentRequestCount,
    hoorseActions,
  };
}

export function buildOverviewGroup(run: ToolCallRun): OverviewToolCallGroup {
  return {
    mode: "overview",
    run,
    isLoading: run.calls.some(isRunning),
    isError: run.calls.some(
      (call) => call.kind === "tool_call" && call.payload.data.status === "failed",
    ),
    isThinking: run.latest.kind === "thought" && run.latest.status !== "ready",
    summary: summarizeToolCalls(run.calls),
  };
}
