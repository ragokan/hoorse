import type { ToolCallDetail } from "../../../../core/index";
import type { ToolCallItem } from "../stream-types";
import { getHoorseToolLeafName } from "../tool-name";
import { getHoorseToolEntry } from "./catalog";
import { toSummaryText } from "./summary-text";
import { isRecord } from "@hoorse/protocol/guards";

export { buildAgentMessageDisplay } from "./agent-message";
export { buildHoorseToolDetailSections, type HoorseToolDetailSection } from "./detail-sections";

export interface HoorseToolDisplayInput {
  toolName: string;
  detail: ToolCallDetail;
  completed?: boolean;
  metadata?: Record<string, unknown>;
}

export interface HoorseToolDisplay {
  displayName: string;
  summary?: string;
}

/** Returns null for tools outside the native catalog and Hoorse namespaces. */
export function buildHoorseToolDisplay(input: HoorseToolDisplayInput): HoorseToolDisplay | null {
  // Canonical details own internal lifecycle rows such as worktree setup.
  if (input.detail.type !== "unknown") return null;
  const leafName = getHoorseToolLeafName(input.toolName);
  if (!leafName) return null;
  const entry = getHoorseToolEntry(leafName);
  if (!entry) return { displayName: humanizeLeafName(leafName) };

  const toolInput = readToolInput(input.detail);
  const targetAgent = readString(toolInput.sessionID) ?? readString(toolInput.agentId);
  if (input.completed && (leafName === "peer_send" || leafName === "peer_status")) {
    return {
      displayName:
        peerLabel(leafName, input, targetAgent) ?? resolveLabel(entry.completedLabel, toolInput),
    };
  }
  const summary = formatContext(entry.context?.(toolInput, targetAgent));
  return { displayName: resolveLabel(entry.label, toolInput), ...(summary ? { summary } : {}) };
}

function peerLabel(
  leaf: "peer_send" | "peer_status",
  input: HoorseToolDisplayInput,
  target?: string,
) {
  if (leaf === "peer_send") {
    switch (input.metadata?.peerStatus) {
      case "pending":
        return "Peer message pending";
      case "uncertain":
        return "Peer delivery unconfirmed";
      case "archived":
        return "Peer target archived";
      case "not-admitted":
        return "Peer message not admitted";
    }
    const title = readString(input.metadata?.peerTitle);
    return title ? "Sent to " + title : undefined;
  }
  const title =
    readString(input.metadata?.peerTitle) ?? peerStatusTitle(input.detail.script?.output, target);
  return title ? "Checked " + title : undefined;
}

/** Code Mode records a single call's target, but keeps only the script's returned text. */
function peerStatusTitle(output: string | undefined, sessionID: string | undefined) {
  if (!output || !sessionID) return;
  try {
    const value: unknown = JSON.parse(output);
    if (isRecord(value) && value.sessionID === sessionID && typeof value.state === "string")
      return readString(value.title);
  } catch {
    // A script can return something else, so leave its normal label.
  }
}

/** A semantic action label for summaries, sharing the tool presentation catalog. */
export function getHoorseToolActionLabel(
  toolName: string,
  detail?: ToolCallDetail,
  status: ToolCallItem["payload"]["data"]["status"] = "completed",
): string | null {
  const leafName = getHoorseToolLeafName(toolName);
  if (!leafName) return null;
  const entry = getHoorseToolEntry(leafName);
  const input = readToolInput(detail);
  const label = entry ? resolveLabel(entry.label, input) : humanizeLeafName(leafName);
  if (status === "failed") return `Failed to ${label.toLocaleLowerCase()}`;
  if (status === "canceled") return `Canceled: ${label.toLocaleLowerCase()}`;
  if (status !== "completed") return label;
  return entry ? resolveLabel(entry.completedLabel, input) : label;
}

function resolveLabel(
  label: string | ((input: Readonly<Record<string, unknown>>) => string),
  input: Readonly<Record<string, unknown>>,
): string {
  return typeof label === "string" ? label : label(input);
}

function readToolInput(detail?: ToolCallDetail): Readonly<Record<string, unknown>> {
  if (detail?.type !== "unknown") return {};
  const value = detail.input;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function formatContext(value: unknown): string | undefined {
  if (typeof value === "string") return toSummaryText(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const [first, ...rest] = value;
    const head = typeof first === "string" ? toSummaryText(first) : undefined;
    if (!head) return undefined;
    return rest.length > 0 ? `${head} +${rest.length}` : head;
  }
  return undefined;
}

function humanizeLeafName(leafName: string): string {
  const sentence = leafName
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
  return `${sentence[0]?.toUpperCase() ?? ""}${sentence.slice(1)}`;
}
