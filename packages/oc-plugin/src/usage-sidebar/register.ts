import type { Plugin } from "@opencode/plugin";
import { poolUsed } from "cc-proxy/control";
import { Effect } from "effect";
import type { RpcContribution } from "../index";
import { area } from "../runtime/rpc";
import { resolvePool } from "../accounts/claude/proxy-rpc";
import { createOpenDesignUsage, readOpenDesignCard } from "./opendesign";
import { createOpenKodoUsage } from "./openkodo";
import { usageSidebarMethods, type UsageSource } from "./rpc";

/**
 * `usage.sidebar.get`: the figures Hoorse's usage strip shows, for the TUI's Usage section. Each
 * source this host has appears, in the sidebar's order: the Claude pool, OpenDesign, then OpenKodo.
 * The TUI reads OpenCode Go itself and puts it between Claude and OpenDesign. `openkodo.usage.get`
 * answers Hoorse from the same cached reader, so both together read OpenKodo once a minute at most.
 */
export function createUsageSidebarRpc(
  ctx: Plugin.Context,
  readers = {
    openDesign: createOpenDesignUsage(),
    openKodo: createOpenKodoUsage(),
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
  async function openKodo(): Promise<UsageSource | null> {
    const quota = await readers.openKodo.get();
    if (!quota) return null;
    return {
      id: "openkodo",
      label: "OpenKodo",
      unit: "percent",
      windows: [
        { label: "5h", value: quota.rolling.percent },
        { label: "7d", value: quota.weekly.percent },
      ],
    };
  }
  return area(usageSidebarMethods, {
    async "usage.sidebar.get"() {
      // A source that fails is left out of this answer; the TUI asks again within a minute.
      const results = await Promise.allSettled([claude(), openDesign(), openKodo()]);
      return {
        sources: results.flatMap((result) =>
          result.status === "fulfilled" && result.value ? [result.value] : [],
        ),
      };
    },
    async "openkodo.usage.get"() {
      return { quota: await readers.openKodo.get() };
    },
    async "opendesign.usage.get"() {
      return readOpenDesignCard((message) => Effect.runSync(Effect.logWarning(message)));
    },
  });
}
