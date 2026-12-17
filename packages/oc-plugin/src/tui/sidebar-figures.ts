import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import type { UsageSource } from "../usage-sidebar/rpc";

/** The built-in sidebar section this plugin draws in its place when `cli.json` turns it off. */
export const CONTEXT_PLUGIN = "opencode.sidebar.context";

interface Tokens {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cache: { readonly read: number; readonly write: number };
}
/** A session message as the Context section reads it. */
export interface ContextMessage {
  readonly id: string;
  readonly type: string;
  readonly status?: unknown;
  readonly tokens?: Tokens;
  readonly model?: { readonly providerID: string; readonly id: string };
}
export interface ContextModel {
  readonly providerID: string;
  readonly id: string;
  readonly limit: { readonly context?: number };
  readonly cost?: readonly { readonly cache: { readonly read: number; readonly write: number } }[];
}

export interface ContextFigures {
  readonly tokens: number;
  readonly percent: number | undefined;
  /** The last step's prompt-cache hit; absent when the model shows no sign of caching. */
  readonly cacheHitPercent: number | undefined;
  /** The model caches, but the last step read nothing from the cache. */
  readonly coldStart: boolean;
}

const caches = (tokens: Tokens | undefined) =>
  (tokens?.cache.read ?? 0) > 0 || (tokens?.cache.write ?? 0) > 0;

/**
 * The built-in Context section's figures (OpenCode 2.6.0's `contextUsage`): the tokens of the last
 * assistant message since the last completed compaction and before a staged revert, their share of
 * that model's context window, and that step's prompt-cache hit when the model caches.
 */
export function contextFigures(
  messages: readonly ContextMessage[],
  models: readonly ContextModel[] | undefined,
  revertMessageID: string | undefined,
): ContextFigures | undefined {
  const revert = revertMessageID ? messages.findIndex((m) => m.id === revertMessageID) : -1;
  if (revertMessageID && revert === -1) return undefined;
  const end = revert === -1 ? messages.length : revert;
  const compaction = messages.findLastIndex(
    (m, index) => m.type === "compaction" && m.status === "completed" && index < end,
  );
  const last = messages.findLast(
    (m, index) =>
      m.type === "assistant" && m.tokens !== undefined && index > compaction && index < end,
  );
  if (!last?.tokens) return undefined;
  const { input, output, reasoning, cache } = last.tokens;
  const tokens = input + output + reasoning + cache.read + cache.write;
  if (tokens <= 0) return undefined;
  const model = models?.find(
    (m) => m.providerID === last.model?.providerID && m.id === last.model?.id,
  );
  const limit = model?.limit.context;
  const cached =
    caches(last.tokens) ||
    messages.some((m) => m.type === "assistant" && caches(m.tokens)) ||
    Boolean(model?.cost?.some((tier) => tier.cache.read > 0 || tier.cache.write > 0));
  const read = Math.max(0, cache.read);
  const prompt = Math.max(0, input) + read + Math.max(0, cache.write);
  return {
    tokens,
    percent: limit ? Math.round((tokens / limit) * 100) : undefined,
    cacheHitPercent: cached ? hitPercent(read, prompt) : undefined,
    coldStart: cached && prompt > 0 && read === 0,
  };
}

/** `read` of `prompt` as a percent, with one decimal between 99 and 100 so a warm cache never reads as 100. */
function hitPercent(read: number, prompt: number) {
  if (prompt <= 0) return undefined;
  const raw = (read / prompt) * 100;
  return raw >= 99 && raw < 100 ? Math.floor(raw * 10) / 10 : Math.round(raw);
}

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
export const SOURCE_ORDER: readonly string[] = ["claude", "opencode", "opendesign"];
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

const matches = (pattern: string, id: string) =>
  pattern === "*" ||
  pattern === id ||
  (pattern.endsWith(".*") && id.startsWith(pattern.slice(0, -1)));

/**
 * Whether `cli.json`'s plugin list leaves the built-in Context section off, read as OpenCode reads
 * it: `-id` turns a built-in off, `id` turns it back on, both take `*` and `prefix.*`, and the last
 * entry that names it wins.
 */
export function contextSectionDisabled(entries: readonly unknown[]): boolean {
  let disabled = false;
  for (const entry of entries) {
    let spec: unknown = entry;
    if (typeof entry === "object" && entry !== null && "package" in entry) spec = entry.package;
    if (typeof spec !== "string") continue;
    if (spec.startsWith("-")) {
      if (matches(spec.slice(1), CONTEXT_PLUGIN)) disabled = true;
    } else if (matches(spec, CONTEXT_PLUGIN)) disabled = false;
  }
  return disabled;
}

const pluginsOf = (text: string | undefined): unknown[] | undefined => {
  if (!text) return undefined;
  const value: unknown = parse(text);
  if (typeof value !== "object" || value === null || !("plugins" in value)) return undefined;
  return Array.isArray(value.plugins) ? value.plugins : undefined;
};

/**
 * The TUI's plugin entries: `cli.json` in OpenCode's config folder, unless
 * `OPENCODE_CLI_CONFIG_CONTENT` lists its own.
 */
export function cliPluginEntries(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string | undefined,
): unknown[] {
  const folder = env.XDG_CONFIG_HOME
    ? join(env.XDG_CONFIG_HOME, "opencode")
    : join(homedir(), ".config", "opencode");
  return (
    pluginsOf(env.OPENCODE_CLI_CONFIG_CONTENT) ??
    pluginsOf(readFile(join(folder, "cli.json"))) ??
    []
  );
}
