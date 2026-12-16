import type { Plugin } from "@opencode/plugin";
import { poolUsed } from "cc-proxy/control";
import type { RpcContribution } from "../index";
import { createAzureCosts } from "./azure";
import { resolvePool } from "../accounts/claude/proxy-rpc";
import { createOpenDesignUsage } from "./opendesign";
import { usageSidebarMethods, type UsageSource } from "./rpc";

type AzureWindow = "24h" | "7d";
/** The proxy's windows and their sidebar labels: the last 24 hours read `1d`, beside `7d`. */
const AZURE_WINDOWS: readonly (readonly [AzureWindow, string])[] = [
  ["24h", "1d"],
  ["7d", "7d"],
];
/**
 * `usage.sidebar.get`: the figures Hoorse's usage strip shows, for the TUI's Usage section. Each
 * source this host has appears, in the sidebar's order: the Claude pool, OpenDesign and Azure.
 * The TUI reads OpenCode Go itself and puts it between Claude and OpenDesign.
 */
export function createUsageSidebarRpc(
  ctx: Plugin.Context,
  readers = {
    // Under the TUI's one-minute poll: the proxy's figures are estimates, and a few minutes is fresh.
    azure: createAzureCosts<AzureWindow>({
      baseURLs: () => azureBaseURLs(ctx),
      cacheMs: 5 * 60_000,
      sidebar: true,
    }),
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
  async function azure(): Promise<UsageSource | null> {
    const values = await Promise.all(
      AZURE_WINDOWS.map(
        async ([window]) => (await readers.azure.get(window))?.totals.cost_usd ?? null,
      ),
    );
    if (values.every((value) => value === null)) return null;
    return {
      id: "azure",
      label: "Azure",
      unit: "usd",
      windows: AZURE_WINDOWS.map(([, label], index) => ({ label, value: values[index] ?? null })),
    };
  }
  return {
    methods: usageSidebarMethods,
    handlers: {
      async "usage.sidebar.get"() {
        // A source that fails is left out of this answer; the TUI asks again within a minute.
        const results = await Promise.allSettled([claude(), openDesign(), azure()]);
        return {
          sources: results.flatMap((result) =>
            result.status === "fulfilled" && result.value ? [result.value] : [],
          ),
        };
      },
    },
  };
}

/** The base URLs of the Azure providers (`azure`, `azure-image`, …), which go through the proxy. */
async function azureBaseURLs(ctx: Plugin.Context) {
  const { data } = await ctx.provider.list();
  return data.flatMap((provider) => {
    if (provider.id !== "azure" && !provider.id.startsWith("azure-")) return [];
    const baseURL: unknown = provider.settings?.baseURL;
    return typeof baseURL === "string" ? [baseURL] : [];
  });
}
