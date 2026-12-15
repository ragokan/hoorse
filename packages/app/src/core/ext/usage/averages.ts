// The shared figure shape and its tone.

export type UsageTone = "default" | "warning" | "danger";

/** One provider's figure for the sidebar and the Usage averages card. */
export interface SourceUsageAverage {
  sourceId: "claude";
  sourceLabel: string;
  /** Used or left, per `displayAs`; null without a reading. */
  percent: number | null;
  percentText: string;
  valueText: string;
  windowLabel: string | null;
  readingCount: number;
  accountCount: number;
  accountsNote: string | null;
  tone: UsageTone;
  label: string;
}

export function usageTone(used: number | null): UsageTone {
  if (used === null || used < 70) return "default";
  return used > 90 ? "danger" : "warning";
}
