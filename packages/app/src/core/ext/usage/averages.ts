// The shared figure shape and its tone.

/** How a usage percentage reads: quiet, warning orange, the bolder orange or danger red. */
export type UsageTone = "default" | "warning" | "strong" | "danger";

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

/**
 * The tone of a usage percentage. `used` is the percent used, rounded the way the figures round it (nearest whole
 * number), so the colour agrees with the label: grey under 60%, warning orange from 60 through 85%, the bolder
 * orange over 85 and under 100, and danger red at 100 or more. A missing reading is grey.
 */
export function usageTone(used: number | null): UsageTone {
  if (used === null || !Number.isFinite(used)) return "default";
  const percent = Math.round(used);
  if (percent >= 100) return "danger";
  if (percent > 85) return "strong";
  if (percent >= 60) return "warning";
  return "default";
}
