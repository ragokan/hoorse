// How full the session's context window is, as the composer's meter shows it: OpenCode's own reading
// (`windowUsage`, from `core/stores/session-context-window.ts`), and, for a host without that route (OpenCode before
// 2.6.0), the old derivation from the transcript (`deriveContextUsage`: the usage window runs back from the rewind
// boundary to the newest assistant with token usage, stopping at a completed compaction). Plus the meter's labels,
// cost, token counts and colors.
import type { CatalogModel, ContextWindow, MessageInfo, ModelRef, TokenUsage } from "../../../core";
import { formatUsd } from "../../../core/ext/format";

export interface SessionContextUsage {
  usedTokens: number | null;
  maxTokens: number | null;
  percentage: number | null;
  /** Where OpenCode starts compacting, in tokens, under the window: the meter's tick. Null: not known. */
  compactionTrigger: number | null;
}

/** Nothing known yet (the first read has not answered). */
export const NO_CONTEXT_USAGE: SessionContextUsage = { usedTokens: null, maxTokens: null, percentage: null, compactionTrigger: null };

/** OpenCode's window: its measured prompt against its limit, with its compaction point. A 0 is unknown. */
export function windowUsage(window: ContextWindow): SessionContextUsage {
  const maxTokens = window.limit > 0 ? window.limit : null;
  const usedTokens = window.measured > 0 ? window.measured : null;
  const trigger = window.compactionTrigger;
  return {
    usedTokens,
    maxTokens,
    percentage: usedTokens !== null && maxTokens !== null ? (usedTokens / maxTokens) * 100 : null,
    compactionTrigger: maxTokens !== null && trigger !== undefined && trigger > 0 && trigger < maxTokens ? trigger : null,
  };
}

/** The tick's place on the ring: the compaction point's share of the window (0 to 1); null without one. */
export function compactionShare(usage: SessionContextUsage): number | null {
  return usage.compactionTrigger !== null && usage.maxTokens !== null ? usage.compactionTrigger / usage.maxTokens : null;
}

/** usageWindow: the newest assistant message with token usage before the boundary, if any. */
export function lastAssistantWithUsage(messages: readonly MessageInfo[], boundary?: string) {
  const end = boundary ? messages.findIndex((message) => message.id === boundary) : -1;
  for (let index = (end >= 0 ? end : messages.length) - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.type === "assistant" && message.tokens !== undefined) return message;
    if (message.type === "compaction" && message.status === "completed") return undefined;
  }
  return undefined;
}

const count = (value: unknown) => (typeof value === "number" ? value : 0);

/** Matches the 2.2.5 TUI context total; reasoning contributes to it. */
function contextTotal(tokens: TokenUsage) {
  return count(tokens.input) + count(tokens.output) + count(tokens.reasoning) + count(tokens.cache?.read) + count(tokens.cache?.write);
}

export function deriveContextUsage(
  messages: readonly MessageInfo[],
  models: readonly Pick<CatalogModel, "id" | "providerID" | "limit">[],
  selectedModel?: ModelRef | null,
  boundary?: string,
): SessionContextUsage {
  const assistant = lastAssistantWithUsage(messages, boundary);
  const selected = selectedModel ?? assistant?.model;
  const catalogModel = models.find((model) => model.id === selected?.id && model.providerID === selected?.providerID);
  const limit = catalogModel?.limit?.context;
  const maxTokens = limit !== undefined && Number.isFinite(limit) && limit > 0 ? limit : null;
  const total = assistant?.tokens ? contextTotal(assistant.tokens) : 0;
  const usedTokens = Number.isFinite(total) && total > 0 ? total : null;
  return {
    usedTokens,
    maxTokens,
    percentage: usedTokens !== null && maxTokens !== null ? (usedTokens / maxTokens) * 100 : null,
    compactionTrigger: null,
  };
}

export function usageLabel(usage: SessionContextUsage): string {
  if (usage.percentage !== null) return `Context window ${Math.round(usage.percentage)}% used`;
  return "Context window: No context data";
}

export function formatSessionCost(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return formatUsd(value);
}

export function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${Math.round(value / 1_000_000)}m`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return Math.round(value).toString();
}

/** getProgressColor: destructive past 90 %, amber from 70 %, else muted. */
export function progressColor(percentage: number): "destructive" | "palette-amber-500" | "foreground-muted" {
  if (percentage > 90) return "destructive";
  if (percentage >= 70) return "palette-amber-500";
  return "foreground-muted";
}
