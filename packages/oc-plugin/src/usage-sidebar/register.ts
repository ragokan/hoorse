import type { Plugin } from "@opencode/plugin";
import { poolUsed } from "cc-proxy/control";
import type { RpcContribution } from "../index";
import { resolvePool } from "../accounts/claude/proxy-rpc";
import { createOpenDesignUsage } from "./opendesign";
import { usageSidebarMethods, type UsageSource } from "./rpc";

/**
 * `usage.sidebar.get`: the figures Hoorse's usage strip shows, for the TUI's Usage section. Each
 * source this host has appears, in the sidebar's order: the Claude pool, then OpenDesign.
 * The TUI reads OpenCode Go itself and puts it between Claude and OpenDesign.
 */
export function createUsageSidebarRpc(
  ctx: Plugin.Context,
  readers = {
    openDesign: createOpenDesignUsage(),
  },
): RpcContribution {
  async function claude(): Promise<UsageSource | null> {
    const pool = await resolvePool(ctx.options);
    const accounts = typeof pool === "string" ? undefined : (await pool.quota()).accounts;
    const enabled = accounts?.filter((account) => account.enabled) ?? [];
    if (!accounts || !enabled.length) return null;
    const now = Date.now();
    return {
      id: "claude",
      label: "Claude",
      unit: "percent",
      pool: {
        accounts: enabled.length,
        eligible: enabled.filter((account) => account.eligible).length,
      },
      windows: ["5h", "7d"].map((key) => ({
        label: key,
        value: poolUsed(accounts, key, now).used,
      })),
    };
  }
  async function openDesign(): Promise<UsageSource | null> {
    const usage = await readers.openDesign.get();
    if (!usage) return null;
    return {
      id: "opendesign",
      label: "OpenDesign",
      unit: "percent",
      windows: (["5h", "7d"] as const).map((label) => ({ label, value: usage[label] })),
    };
  }
  return {
    methods: usageSidebarMethods,
    handlers: {
      async "usage.sidebar.get"() {
        // A source that fails is left out of this answer; the TUI asks again within a minute.
        const results = await Promise.allSettled([claude(), openDesign()]);
        return {
          sources: results.flatMap((result) =>
            result.status === "fulfilled" && result.value ? [result.value] : [],
          ),
        };
      },
    },
  };
}
