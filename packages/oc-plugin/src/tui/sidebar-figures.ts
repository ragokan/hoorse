import type { UsageSource } from "../usage-sidebar/rpc";

/** A figure's tone: quiet, warning orange, the bolder orange, or danger red. */
export type Tone = "default" | "warning" | "strong" | "danger";
/**
 * A source's line: its name, then each window's label and figure. Every row's parts are padded so
 * the windows, and the `/` between them, fall in the same columns.
 */
export interface UsageRow {
  /** The source's name and the spaces up to the first window's column. */
  readonly label: string;
  readonly windows: readonly {
    /** The window's name and the spaces up to where its column's figures start. */
    readonly lead: string;
    readonly text: string;
    /** The spaces after the figure up to the next divider; none after a row's last window. */
    readonly tail: string;
    readonly tone: Tone;
  }[];
}

/** A line of the Usage section: one of `usage.sidebar.get`'s sources, or OpenCode Go's. */
export type SidebarSource = Omit<UsageSource, "id"> & { id: UsageSource["id"] | "opencode" };

/** The sidebar's order of sources; one it does not know goes last. */
export const SOURCE_ORDER: readonly string[] = ["claude", "opencode", "opendesign", "openkodo"];
export function orderSources(sources: readonly SidebarSource[]): SidebarSource[] {
  const rank = (source: SidebarSource) => {
    const index = SOURCE_ORDER.indexOf(source.id);
    return index === -1 ? SOURCE_ORDER.length : index;
  };
  return sources.toSorted((a, b) => rank(a) - rank(b));
}

interface GoMeter {
  readonly percent: number;
  readonly limited: boolean;
}
/** What the Usage section reads of `experimental.usage.limits`. */
export interface UsageLimits {
  readonly data: { readonly go?: { readonly rolling: GoMeter; readonly weekly: GoMeter } } | null;
}
const GO_WINDOWS = [
  ["rolling", "5h"],
  ["weekly", "7d"],
] as const;

/**
 * OpenCode Go's rolling 5-hour and weekly meters, or null for a workspace without the plan. A meter
 * at its limit reads 100%. The monthly meter is left out: a third window does not fit the sidebar.
 */
export function openCodeSource(limits: UsageLimits): SidebarSource | null {
  const go = limits.data?.go;
  if (!go) return null;
  return {
    id: "opencode",
    label: "OpenCode",
    unit: "percent",
    windows: GO_WINDOWS.map(([key, label]) => ({
      label,
      value: go[key].limited ? 100 : go[key].percent,
    })),
  };
}

/**
 * The tone of a usage percentage, as the app's `usageTone`
 * (packages/app/src/core/ext/usage/averages.ts): the percent used, rounded to a whole number. Grey
 * under 60, warning orange from 60 through 85, the bolder orange from 86 through 99, danger red at
 * 100. A missing reading is grey. The plugin keeps its own copy because it cannot import the app;
 * keep these thresholds in step with the app's.
 */
export function usageTone(used: number | null): Tone {
  if (used === null || !Number.isFinite(used)) return "default";
  const percent = Math.round(used);
  if (percent >= 100) return "danger";
  if (percent > 85) return "strong";
  if (percent >= 60) return "warning";
  return "default";
}

/**
 * The Claude pool's tone, as the app's `poolTone`
 * (packages/app/src/core/ext/usage/claude-pool.ts): no eligible account is danger, and with some
 * ineligible accounts a window that would be grey reads warning.
 */
export function poolTone(used: number | null, pool: { accounts: number; eligible: number }): Tone {
  if (pool.eligible === 0) return "danger";
  const tone = usageTone(used);
  return pool.eligible < pool.accounts && tone === "default" ? "warning" : tone;
}

function figure(source: SidebarSource, value: number | null): { text: string; tone: Tone } {
  // The sign leads the figure: %17. The figure shows the percent used, so the tone reads that too.
  const tone = source.pool ? poolTone(value, source.pool) : usageTone(value);
  return { text: value === null ? "%–" : `%${Math.round(value)}`, tone };
}

/**
 * The Usage section's lines. Names pad to the longest name and a space. In each window column the
 * labels pad to the widest label and the figures to the widest figure, so the figures start, and the
 * `/` between windows falls, in one column.
 */
export function usageRows(sources: readonly SidebarSource[]): UsageRow[] {
  const rows = sources.map((source) => ({
    label: source.label,
    windows: source.windows.map((window) => ({
      label: window.label,
      ...figure(source, window.value),
    })),
  }));
  const nameWidth = Math.max(0, ...rows.map((row) => row.label.length)) + 1;
  const labelWidths: number[] = [];
  const textWidths: number[] = [];
  for (const row of rows)
    row.windows.forEach((window, index) => {
      labelWidths[index] = Math.max(labelWidths[index] ?? 0, window.label.length);
      textWidths[index] = Math.max(textWidths[index] ?? 0, window.text.length);
    });
  return rows.map((row) => ({
    label: row.label.padEnd(nameWidth),
    windows: row.windows.map((window, index) => ({
      lead: `${window.label.padEnd(labelWidths[index] ?? 0)} `,
      text: window.text,
      tail:
        index < row.windows.length - 1
          ? " ".repeat((textWidths[index] ?? 0) - window.text.length)
          : "",
      tone: window.tone,
    })),
  }));
}
