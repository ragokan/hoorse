import type { CcProxyAccount, CcProxyQuota, CcProxyWindow } from "@hoorse/protocol/cc-proxy";
import type { ReadState } from "../resource";
import { usageTone, type SourceUsageAverage, type UsageTone } from "./averages";
import type { UsagePreferences } from "./preferences";

/** cc-proxy's shared windows in display order; Weekly is the default sidebar pin. */
const CLAUDE_POOL_WINDOWS = [
  { id: "5h", label: "5-hour" },
  { id: "7d", label: "Weekly" },
] as const;
type ClaudePoolWindow = (typeof CLAUDE_POOL_WINDOWS)[number];

export function claudePoolWindow(preferences: UsagePreferences): ClaudePoolWindow {
  const pinned = preferences.pins?.find((pin) => pin.sourceId === "claude")?.windowId;
  return CLAUDE_POOL_WINDOWS.find((window) => window.id === pinned) ?? CLAUDE_POOL_WINDOWS.find((window) => window.id === "7d")!;
}

/**
 * Percent used, unclamped: cc-proxy reports overage above 100%. A reading taken before its reset
 * no longer says how much is used, and a spent window without a figure counts as full.
 */
export function claudeWindowUsed(window: CcProxyWindow | undefined, now: number): number | null {
  if (!window) return null;
  if (window.resetAt !== null && Date.parse(window.resetAt) <= now) return 0;
  if (window.utilization === null) return window.status === "rejected" ? 100 : null;
  return window.utilization * 100;
}

function claudeDisplayPercent(used: number, displayAs: UsagePreferences["displayAs"]) {
  return displayAs === "remaining" ? Math.max(0, 100 - used) : used;
}

/** The mean of one window over the accounts that have a reading for it. */
function claudePoolWindowUsed(
  accounts: readonly CcProxyAccount[],
  windowId: string,
  now: number,
): { used: number | null; readingCount: number } {
  const readings = accounts.flatMap((account) => {
    const used = claudeWindowUsed(
      account.windows.find((window) => window.key === windowId),
      now,
    );
    return used === null ? [] : [used];
  });
  return {
    used: readings.length ? readings.reduce((sum, used) => sum + used, 0) / readings.length : null,
    readingCount: readings.length,
  };
}

/** Disabled accounts are outside the pool; the rest count whether or not they are eligible. */
export function claudePoolAccounts(quota: CcProxyQuota) {
  return quota.accounts.filter((account) => account.enabled);
}

/** Limited accounts leave less room, and none eligible means new Claude sessions wait. */
function poolTone(used: number | null, eligible: number, total: number): UsageTone {
  if (eligible === 0) return "danger";
  const tone = usageTone(used);
  return eligible < total && tone === "default" ? "warning" : tone;
}

/** The pool as one source: the pinned window's mean over its enabled accounts. */
export function resolveClaudePoolAverage(
  quota: CcProxyQuota,
  preferences: UsagePreferences,
  now = Date.now(),
): SourceUsageAverage | null {
  const accounts = claudePoolAccounts(quota);
  if (!accounts.length) return null;
  const window = claudePoolWindow(preferences);
  const { used, readingCount } = claudePoolWindowUsed(accounts, window.id, now);
  const percent = used === null ? null : claudeDisplayPercent(used, preferences.displayAs);
  const percentText = percent === null ? "–%" : `${Math.round(percent)}%`;
  const valueText =
    percent === null
      ? percentText
      : `${percentText} ${preferences.displayAs === "used" ? "used" : "left"}`;
  const eligible = accounts.filter((account) => account.eligible).length;
  const notes: string[] = [];
  if (readingCount && accounts.length > 1)
    notes.push(
      readingCount === accounts.length
        ? `average of ${accounts.length} accounts`
        : `average of ${readingCount} of ${accounts.length} accounts`,
    );
  if (eligible < accounts.length) notes.push(`${eligible} of ${accounts.length} eligible`);
  const accountsNote = notes.length ? notes.join(", ") : null;
  return {
    sourceId: "claude",
    sourceLabel: "Claude",
    percent,
    percentText,
    valueText,
    windowLabel: readingCount ? window.label : null,
    readingCount,
    accountCount: accounts.length,
    accountsNote,
    tone: poolTone(used, eligible, accounts.length),
    label: readingCount
      ? `Claude ${window.label}: ${valueText}${accountsNote ? ` (${accountsNote})` : ""}`
      : "Claude: no usage reading",
  };
}

/** Why the latest pool read failed, in the words the sidebar and Usage use. */
export function claudePoolProblem(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "unavailable" || code === "timeout") return "cc-proxy not running";
  // cc-proxy runs inside OpenCode, which Settings stopped on purpose.
  if (code === "opencode_stopped") return "OpenCode stopped";
  if (code === "not_configured") return "cc-proxy is not set up";
  return error instanceof Error ? error.message : "Claude pool unavailable";
}

/**
 * The sidebar's Claude source. A host whose pool has never been read, or that has no enabled
 * account, shows none. A pool whose latest read failed keeps its place without a stale number.
 */
export function resolveClaudeSidebarAverage(
  state: ReadState<CcProxyQuota>,
  preferences: UsagePreferences,
  now = Date.now(),
): SourceUsageAverage | null {
  if (!state.data) return null;
  const average = resolveClaudePoolAverage(state.data, preferences, now);
  if (!average || state.phase !== "error") return average;
  return {
    ...average,
    percent: null,
    percentText: "–%",
    valueText: "–%",
    windowLabel: null,
    readingCount: 0,
    accountsNote: null,
    tone: "default",
    label: `Claude: ${claudePoolProblem(state.error)}`,
  };
}

const WINDOW_NAMES: Record<string, string> = {
  "5h": "5-hour",
  "7d": "Weekly",
  "7d_sonnet": "Sonnet weekly",
  "7d_oi": "Fable weekly",
};
const COOLDOWN_NAMES: Record<string, string> = {
  throttle: "Rate limited",
  billing: "Billing problem",
  limited: "Quota limited",
  blocked: "Blocked",
  auth_rejected: "Sign-in rejected",
};

/** cc-proxy's machine reasons ("5h>=0.97", "7d:rejected", "cooldown:throttle") in plain words. */
export function claudeAccountReason(reason: string | null): string | null {
  if (!reason) return null;
  const threshold = /^(.+)>=([\d.]+)$/.exec(reason);
  if (threshold)
    return `${WINDOW_NAMES[threshold[1]!] ?? threshold[1]} reached its ${Math.round(Number(threshold[2]) * 100)}% threshold`;
  const spent = /^(.+):rejected$/.exec(reason);
  if (spent) return `${WINDOW_NAMES[spent[1]!] ?? spent[1]} spent`;
  const cooldown = /^cooldown:(.+)$/.exec(reason);
  if (cooldown) return COOLDOWN_NAMES[cooldown[1]!] ?? cooldown[1]!;
  if (reason === "no_identity") return "Identity unknown";
  if (reason === "disabled") return "Disabled";
  return reason;
}
