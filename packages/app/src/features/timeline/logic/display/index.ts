import type { ToolCallDetail } from "../../../../core/index";
import type { ToolCallItem } from "../stream-types";
import { getHoorseToolLeafName } from "../tool-name";
import { getHoorseToolEntry } from "./catalog";
import { toSummaryText } from "./summary-text";

export { buildHoorseToolDetailSections, type HoorseToolDetailSection } from "./detail-sections";

export interface HoorseToolDisplayInput {
  toolName: string;
  detail: ToolCallDetail;
}

export interface HoorseToolDisplay {
  displayName: string;
  summary?: string;
}

/** Returns null for tools outside the catalog. */
export function buildHoorseToolDisplay(input: HoorseToolDisplayInput): HoorseToolDisplay | null {
  // Canonical details own internal lifecycle rows such as worktree setup.
  if (input.detail.type !== "unknown") return null;
  const entry = getHoorseToolEntry(getHoorseToolLeafName(input.toolName) ?? "");
  if (!entry) return null;

  const toolInput = readToolInput(input.detail);
  const targetAgent = readString(toolInput.sessionID) ?? readString(toolInput.agentId);
  const summary = formatContext(entry.context?.(toolInput, targetAgent));
  return { displayName: resolveLabel(entry.label, toolInput), ...(summary ? { summary } : {}) };
}

/** A semantic action label for summaries, sharing the tool presentation catalog. */
export function getHoorseToolActionLabel(
  toolName: string,
  detail?: ToolCallDetail,
  status: ToolCallItem["payload"]["data"]["status"] = "completed",
): string | null {
  const entry = getHoorseToolEntry(getHoorseToolLeafName(toolName) ?? "");
  if (!entry) return null;
  const input = readToolInput(detail);
  const label = resolveLabel(entry.label, input);
  if (status === "failed") return `Failed to ${label.toLocaleLowerCase()}`;
  if (status === "canceled") return `Canceled: ${label.toLocaleLowerCase()}`;
  if (status !== "completed") return label;
  return resolveLabel(entry.completedLabel, input);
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

export function readString(value: unknown): string | undefined {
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
