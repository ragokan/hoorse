import type { AgentMessage } from "./agent-message-contract";
import { buildAgentMessageDisplay } from "./display/index";
import { readDelegatedExecute } from "./display/execute";
import type { ToolCallIcon } from "./tool-call-icon-name";
import type { ToolCallDetail } from "../../../core/index";
import type { ToolCallDisplayInput } from "./tool-call-display";
import { buildToolCallDisplayModel } from "./tool-call-display";
import { extractToolCallFilePath } from "./extract-tool-call-file-path";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import {
  hasMeaningfulToolCallDetail,
  isPendingToolCallDetail,
} from "./tool-call-detail-state";

type ToolCallStatus = "executing" | "running" | "completed" | "failed" | "canceled";
// The port resolves icons to names (`ToolCallIcon`); the row maps them to `src/ui` icons.
export type ToolCallPresentationIcon = ToolCallIcon;

interface BuildToolCallPresentationInput {
  agentMessage?: AgentMessage;
  toolName: string;
  status: ToolCallStatus;
  error: unknown;
  detail?: ToolCallDetail;
  cwd?: string;
  metadata?: Record<string, unknown>;
  resolveIcon: ToolCallIconResolver;
}

export interface ToolCallPresentation {
  /** The name the details open under: the tool itself, or the one call a script made. */
  toolName: string;
  detail: ToolCallDetail | undefined;
  displayName: string;
  summary?: string;
  errorText?: string;
  icon: ToolCallPresentationIcon;
  isLoadingDetails: boolean;
  hasDetails: boolean;
  canOpenDetails: boolean;
  openFilePath: string | null;
  peerTarget?: string;
}

type ToolCallIconResolver = (
  toolName: string,
  detail: ToolCallDetail | undefined,
  agentMessage: AgentMessage | undefined,
) => ToolCallPresentationIcon;

function displayStatus(status: ToolCallStatus): ToolCallDisplayInput["status"] {
  return status === "executing" ? "running" : status;
}

function displayDetail(detail: ToolCallDetail | undefined): ToolCallDetail {
  return detail ?? { type: "unknown", input: null, output: null };
}

function sentPeerTarget(input: BuildToolCallPresentationInput) {
  if (input.toolName !== "peer_send" || input.status !== "completed") return;
  const metadata = input.metadata;
  if (metadata?.peerStatus !== "admitted") return;
  const { sessionID } = metadata;
  if (typeof sessionID === "string" && /^ses_[A-Za-z0-9_]+$/.test(sessionID)) return sessionID;
}

export function buildToolCallPresentation(
  input: BuildToolCallPresentationInput,
): ToolCallPresentation {
  const recorded = input.agentMessage
    ? buildAgentMessageDisplay(input.agentMessage).detail
    : input.detail;
  // A script that reached only delegation or web tools is named and drawn as one of them: the first
  // that failed, else the first. One call opens as that call, with the script after its fields;
  // several keep the script alone, whose code holds every call's arguments.
  const delegated = input.agentMessage
    ? undefined
    : readDelegatedExecute(input.toolName, recorded, input.metadata);
  const named = delegated?.lead ?? { toolName: input.toolName, detail: recorded };
  const opened =
    delegated && delegated.more === 0 ? named : { toolName: input.toolName, detail: recorded };
  const displayModel = buildToolCallDisplayModel({
    name: named.toolName,
    agentMessage: input.agentMessage,
    status: displayStatus(input.status),
    error: input.error ?? null,
    detail: displayDetail(named.detail),
    metadata: input.metadata,
    cwd: input.cwd,
  });
  const isLoadingDetails = isPendingToolCallDetail({
    detail: opened.detail,
    status: input.status,
    error: input.error,
  });
  const hasDetails = Boolean(input.error) || hasMeaningfulToolCallDetail(opened.detail);
  const displayName =
    delegated && delegated.more > 0
      ? `${displayModel.displayName} +${delegated.more}`
      : displayModel.displayName;

  return {
    toolName: opened.toolName,
    detail: opened.detail,
    displayName: showHiddenCharacters(displayName),
    summary: displayModel.summary ? showHiddenCharacters(displayModel.summary) : undefined,
    errorText: displayModel.errorText,
    icon: input.resolveIcon(named.toolName, named.detail, input.agentMessage),
    isLoadingDetails,
    hasDetails,
    canOpenDetails: hasDetails || isLoadingDetails,
    openFilePath: extractToolCallFilePath(opened.detail),
    peerTarget: sentPeerTarget(input),
  };
}
