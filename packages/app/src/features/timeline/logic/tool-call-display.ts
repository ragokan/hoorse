import { householdChrome } from "../../../app/layout/household-chrome";
import type { ToolCallDetail } from "../../../core/index";
import type { AgentMessage } from "./agent-message-contract";

import { buildAgentMessageDisplay, buildHoorseToolDisplay } from "./display/index";
import { stripCwdPrefix } from "@hoorse/protocol/path-utils";
import { isRecord } from "@hoorse/protocol/guards";
import { readReasoningHeading } from "./reasoning-heading";

export interface ToolCallDisplayInput {
  name: string;
  status: "running" | "completed" | "failed" | "canceled";
  error: unknown;
  metadata?: Record<string, unknown>;
  detail: ToolCallDetail;
  agentMessage?: AgentMessage;
  cwd?: string;
}

export interface ToolCallDisplayModel {
  displayName: string;
  summary?: string;
  errorText?: string;
}

interface DetailDisplay {
  displayName?: string;
  summary?: string;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readSubAgentType(value: unknown): string | undefined {
  const type = readString(value);
  return type && !type.startsWith("agent_profile_") ? type : undefined;
}

function humanizeToolName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return name;
  }
  if (/[:./]/.test(trimmed) || trimmed.includes("__")) {
    return trimmed;
  }

  return trimmed
    .replace(/[._-]+/g, " ")
    .split(" ")
    .filter((segment) => segment.length > 0)
    .join(" ")
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());
}

function formatErrorText(error: unknown): string | undefined {
  if (error === null || error === undefined) {
    return undefined;
  }
  if (typeof error === "string") {
    return error;
  }
  if (isRecord(error) && typeof error.content === "string") {
    return error.content;
  }
  if (isRecord(error) && typeof error.message === "string" && error.message.length > 0) {
    return error.message;
  }
  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return String(error);
  }
}

function buildFilePathDisplay(
  displayName: string,
  filePath: string,
  cwd: string | undefined,
): DetailDisplay {
  return {
    displayName,
    summary: stripCwdPrefix(filePath, cwd),
  };
}

function buildMediaDisplay(
  detail: Extract<ToolCallDetail, { type: "generated_media" }>,
  { cwd, status }: ToolCallDisplayInput,
): DetailDisplay {
  const { media, phase, paths, prompt } = detail;
  let effectivePhase = phase;
  if (status === "canceled" || status === "failed") effectivePhase = status;
  const action = {
    rendering: "Rendering",
    queued: "Started rendering",
    saved: "Saved",
    canceled: "Canceled",
    failed: "Could not render",
  }[effectivePhase];
  const name = `${action} ${media}`;
  if (paths.length > 1) return { displayName: `${name}s`, summary: `${paths.length} files` };
  // A household (Trustme) names what was drawn, never the file: its agents show the picture itself (show_image).
  if (!householdChrome().codingTools) return { displayName: name, summary: prompt };
  const [path] = paths;
  return { displayName: name, summary: path ? stripCwdPrefix(path, cwd) : prompt };
}

function buildCanonicalDetailDisplay(input: ToolCallDisplayInput): DetailDisplay {
  switch (input.detail.type) {
    case "question":
      return { displayName: "Question" };
    case "shell":
      return {
        displayName:
          input.status === "completed" &&
          input.metadata?.status === "running" &&
          typeof input.metadata.shellID === "string"
            ? "Shell · Backgrounded"
            : "Shell",
        summary: input.detail.command,
      };
    case "read":
      return buildFilePathDisplay("Read", input.detail.filePath, input.cwd);
    case "edit":
      if (input.detail.filePaths && input.detail.filePaths.length > 1) {
        return { displayName: "Edit", summary: `${input.detail.filePaths.length} files` };
      }
      return buildFilePathDisplay("Edit", input.detail.filePath, input.cwd);
    case "write":
      return buildFilePathDisplay("Write", input.detail.filePath, input.cwd);
    case "search":
      return {
        displayName: "Search",
        summary: input.detail.query,
      };
    case "fetch":
      return {
        displayName: "Fetch",
        summary: input.detail.url,
      };
    // (worktree_setup: not in the port's ToolCallDetail; core's detail mapper never makes it.)
    case "sub_agent":
      return {
        displayName: readSubAgentType(input.detail.subAgentType) ?? "Task",
        summary: readString(input.detail.description),
      };
    case "plain_text":
      return {
        summary: input.detail.label,
      };
    case "generated_media":
      return buildMediaDisplay(input.detail, input);
    case "unknown":
      return {};
    default:
      throw new Error("unreachable");
  }
}

/**
 * Native codemode runs the model's script as one `execute` call; the tools it reached are only in
 * `metadata.toolCalls`, as `server.tool` (or a built-in such as `search`). A script can call the
 * same tool again, so repeats collapse into one name.
 */
function readExecuteTools(metadata: Record<string, unknown> | undefined): string | undefined {
  const calls = metadata?.toolCalls;
  if (!Array.isArray(calls)) return undefined;
  const names = new Set<string>();
  for (const call of calls) {
    const name = isRecord(call) ? readString(call.tool) : undefined;
    if (name) names.add(name);
  }
  const [first, ...rest] = names;
  if (!first) return undefined;
  return rest.length > 0 ? `${first} +${rest.length}` : first;
}

function buildUnknownDetailOverride(input: ToolCallDisplayInput): DetailDisplay {
  const lowerName = input.name.trim().toLowerCase();
  if (input.detail.type === "unknown" && lowerName === "execute") {
    return { summary: readExecuteTools(input.metadata) };
  }
  if (input.detail.type === "unknown" && lowerName === "task") {
    return {
      displayName: "Task",
      summary: isRecord(input.metadata) ? readString(input.metadata.subAgentActivity) : undefined,
    };
  }
  if (input.detail.type === "unknown" && lowerName === "thinking") {
    // A running block can still be rewritten above its first heading; name it once it is final.
    const heading =
      input.status === "completed" &&
      typeof input.detail.input === "string" &&
      input.detail.output === null
        ? readReasoningHeading(input.detail.input)
        : undefined;
    return {
      displayName: heading ? `Thought: ${heading}` : "Thinking",
    };
  }
  if (lowerName === "terminal") {
    return {
      displayName: "Terminal",
      summary: input.detail.type === "plain_text" ? readString(input.detail.label) : undefined,
    };
  }
  return {};
}

export function buildToolCallDisplayModel(input: ToolCallDisplayInput): ToolCallDisplayModel {
  const errorText = input.status === "failed" ? formatErrorText(input.error) : undefined;
  const hoorseDisplay = input.agentMessage
    ? buildAgentMessageDisplay(input.agentMessage)
    : buildHoorseToolDisplay({
        toolName: input.name,
        detail: input.detail,
        completed: input.status === "completed",
        metadata: input.metadata,
      });
  if (hoorseDisplay) {
    return {
      displayName: hoorseDisplay.displayName,
      ...(hoorseDisplay.summary ? { summary: hoorseDisplay.summary } : {}),
      ...(errorText ? { errorText } : {}),
    };
  }
  const canonicalDisplay = buildCanonicalDetailDisplay(input);
  const unknownDetailOverride = buildUnknownDetailOverride(input);
  const displayName =
    unknownDetailOverride.displayName ??
    canonicalDisplay.displayName ??
    humanizeToolName(input.name);
  const summary = unknownDetailOverride.summary ?? canonicalDisplay.summary;

  return {
    displayName,
    ...(summary ? { summary } : {}),
    ...(errorText ? { errorText } : {}),
  };
}
