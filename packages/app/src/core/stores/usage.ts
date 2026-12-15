// The sidebar footer's Usage row: the Claude pool's average for one host. The data comes from
// the Settings → Usage module in `src/core/ext/usage`.
//
// The Claude pool reads cc-proxy through the plugin (`ccproxy.quota.get`, made stale by
// `rpc.opencode-improved.ccproxy.event`): ext's `claudePool`. It is not in the barrel: import it
// from "src/core/stores/usage".
import type { CcProxyQuota } from "@hoorse/protocol/cc-proxy";
import type { HostStore } from "./host-store";
import { resolveClaudeSidebarAverage } from "../ext/usage/claude-pool";
import type { UsagePreferences } from "../ext/usage/preferences";
import type { SourceUsageAverage } from "../ext/usage/averages";
import { CLAUDE_POOL_EVENT, claudePool } from "../ext/usage/store";
import type { ReadState } from "../ext/resource";

export type { SourceUsageAverage } from "../ext/usage/averages";
export type { UsagePreferences } from "../ext/usage/preferences";

/** The Claude pool event the plugin sends when the pool changes (the quota is stale then). */
export const CLAUDE_POOL_EVENTS: ReadonlySet<string> = new Set([CLAUDE_POOL_EVENT]);

/** The host's Claude pool read (cc-proxy quota through the plugin), tracked. */
export function hostClaudePool(host: HostStore): ReadState<CcProxyQuota> {
  return claudePool(host).state();
}

/**
 * The Usage row's figures for `host` (tracked): the Claude pool's average, where the host has one.
 * Empty means the row shows nothing (not "–%"). Call `retainSidebarUsage(host)` while the row is shown
 * so the read runs.
 */
export function sidebarUsageAverages(
  host: HostStore,
  preferences: UsagePreferences,
  now = Date.now(),
): SourceUsageAverage[] {
  const claude = resolveClaudeSidebarAverage(hostClaudePool(host), preferences, now);
  return claude ? [claude] : [];
}

/**
 * Keeps the host's Claude pool read live (on its events) until the returned release runs.
 * In a component: `cleanup(retainSidebarUsage(host))`.
 */
export function retainSidebarUsage(host: HostStore): () => void {
  const releases = [claudePool(host).retain()];
  return () => {
    for (const release of releases.splice(0)) release();
  };
}
