import type { ToolCallDetail } from "../../../core/index";
import type { ToolCallStatus } from "./stream-types";

function hasMeaningfulUnknownValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  if (Array.isArray(value)) {
    return value.some(hasMeaningfulUnknownValue);
  }
  if (typeof value === "object") {
    return Object.values(value).some(hasMeaningfulUnknownValue);
  }
  return true;
}

function hasMeaningfulSearchDetail(detail: Extract<ToolCallDetail, { type: "search" }>): boolean {
  if (detail.query.trim().length > 0) return true;
  if (detail.content) return true;
  return false;
}

function hasMeaningfulReadLikeDetail(detail: { filePath?: unknown; content?: unknown }): boolean {
  return Boolean(detail.filePath || detail.content);
}

function hasMeaningfulEditDetail(detail: Extract<ToolCallDetail, { type: "edit" }>): boolean {
  return Boolean(detail.filePath || detail.unifiedDiff || detail.oldString || detail.newString);
}

function hasMeaningfulFetchDetail(detail: Extract<ToolCallDetail, { type: "fetch" }>): boolean {
  return Boolean(detail.url || detail.result);
}

function hasMeaningfulPlainTextDetail(
  detail: Extract<ToolCallDetail, { type: "plain_text" }>,
): boolean {
  return Boolean(detail.label || detail.text);
}

function hasMeaningfulUnknownDetail(detail: Extract<ToolCallDetail, { type: "unknown" }>): boolean {
  return hasMeaningfulUnknownValue(detail.input) || hasMeaningfulUnknownValue(detail.output);
}

export function hasMeaningfulToolCallDetail(detail: ToolCallDetail | undefined): boolean {
  if (!detail) {
    return false;
  }
  if (detail.files?.length || detail.script) return true;

  switch (detail.type) {
    case "shell":
      return Boolean(detail.command.trim() || detail.output);
    case "read":
      return hasMeaningfulReadLikeDetail(detail);
    case "edit":
      return hasMeaningfulEditDetail(detail);
    case "write":
      return hasMeaningfulReadLikeDetail(detail);
    case "search":
      return hasMeaningfulSearchDetail(detail);
    case "fetch":
      return hasMeaningfulFetchDetail(detail);
    // (worktree_setup: not in the port's ToolCallDetail; core's detail mapper never makes it.)
    // A sub-agent card is a launch marker; the child's activity is in its own timeline.
    case "sub_agent":
      return false;
    case "plain_text":
      return hasMeaningfulPlainTextDetail(detail);
    case "generated_media":
      return Boolean(detail.paths.length || detail.prompt || detail.output);
    case "question":
      return detail.questions.length > 0;
    case "unknown":
      return hasMeaningfulUnknownDetail(detail);
  }
}

export function isPendingToolCallDetail(params: {
  detail: ToolCallDetail | undefined;
  status: ToolCallStatus;
  error: unknown;
}): boolean {
  if (params.detail?.type === "sub_agent") return false;
  return params.status === "running" && params.error == null && !hasMeaningfulToolCallDetail(params.detail);
}
