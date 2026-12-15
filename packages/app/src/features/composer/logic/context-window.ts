// How full the session's context window is: the usage window runs back from the rewind boundary to the
// newest assistant with token usage, stopping at a completed compaction; plus the meter's labels, cost,
// token counts and colors.
import type { CatalogModel, MessageInfo, ModelRef, TokenUsage } from "../../../core";

export interface SessionContextUsage {
  usedTokens: number | null;
  maxTokens: number | null;
  percentage: number | null;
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

/** Matches the 2.2.5 TUI util/session.ts; reasoning contributes to its context total. */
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
  };
}

export function usageLabel(usage: SessionContextUsage): string {
  if (usage.percentage !== null) return `Context window ${Math.round(usage.percentage)}% used`;
  return "Context window: No context data";
}

export function formatSessionCost(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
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
