// How full the session's context window is, as the composer's meter shows it: OpenCode's own reading
// (`windowUsage`, from `core/stores/session-context-window.ts`), plus the meter's labels, cost, token counts and colors.
import type { ContextWindow } from "../../../core";
import { formatUsd } from "../../../core/ext/format";

export interface SessionContextUsage {
  usedTokens: number | null;
  maxTokens: number | null;
  percentage: number | null;
  /** Where OpenCode starts compacting, in tokens, under the window: the details' "Compacts at" line. Null: not known. */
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
