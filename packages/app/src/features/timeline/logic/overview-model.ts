import { getHoorseToolActionLabel } from "./display/index";
import { isTurnTrigger } from "./turn-membership";

import type { ToolCallDetail } from "../../../core/index";
import { isAgentMessageRow } from "./stream-types";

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

/** Counts calls by what they did and messages by what they say, for any summary of a stretch of agent work. */
function summarizeToolCalls(calls: readonly GroupableItem[]): OverviewSummary {
  const editedFiles = new Set<string>();
  const readFiles = new Set<string>();
  let thoughtCount = 0;
  let commandCount = 0;
  let searchCount = 0;
  let otherToolCount = 0;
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
    const descriptor = describeToolCall(call);
    const normalizedName = descriptor.name.trim().toLowerCase();
    // Cancellation can happen before the operation commits.
    const action = getHoorseToolActionLabel(descriptor.name, descriptor.detail, descriptor.status);
    if (action) {
      hoorseActions[action] = (hoorseActions[action] ?? 0) + 1;
    } else if (descriptor.detail.type === "edit" || descriptor.detail.type === "write") {
      for (const path of editedPaths(descriptor.detail)) editedFiles.add(path);
    } else if (descriptor.detail.type === "shell") {
      commandCount += 1;
    } else if (descriptor.detail.type === "read") {
      readFiles.add(descriptor.detail.filePath);
    } else if (descriptor.detail.type === "search" || isSearchCall(normalizedName)) {
      searchCount += 1;
    } else {
      otherToolCount += 1;
    }
  }

  return {
    thoughtCount,
    editedFileCount: editedFiles.size,
    commandCount,
    readFileCount: readFiles.size,
    searchCount,
    otherToolCount,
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
      (call) => call.kind === "tool_call" && describeToolCall(call).status === "failed",
    ),
    isThinking: run.latest.kind === "thought" && run.latest.status !== "ready",
    summary: summarizeToolCalls(run.calls),
  };
}
