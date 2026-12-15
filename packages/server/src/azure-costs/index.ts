import { AzureCostReport, type AzureCostWindow } from "@hoorse/protocol/azure-costs";
import type { UsageCache } from "../utils/usage-cache.js";
import {
  AzureConfigUnavailable,
  createAzureCosts,
  proxyOrigin,
} from "opencode-improved/azure-costs";

export { AzureConfigUnavailable };

// A failed proxy read is not retried at once by every device that asks.
export const AZURE_COSTS_FAILURE_MS = 60_000;
// A config read is cheap next to a proxy read, and a changed provider applies within this time.
const CONFIG_TTL_MS = 5 * 60_000;

/** The providers whose models go through the usage proxy; each has its own resource path on it. */
const AZURE_PROVIDER_IDS = ["azure", "azure-image", "azure-mai"] as const;

export interface AzureCostsOptions {
  cache: UsageCache;
  /** Each of `providerIDs`'s configured base URL, in that order, as OpenCode reports them. */
  providerBaseURLs: (
    providerIDs: readonly string[],
    signal?: AbortSignal,
  ) => Promise<(string | null)[]>;
  /** A plain GET; tests replace it with a fake server's. */
  fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  /** One line per origin at the edge from reachable to unreachable; nothing per failed read after it. */
  onOutage?: (message: string) => void;
}

/**
 * The daemon's reader of azure-usage-proxy's cost estimate: opencode-improved's reader over the
 * Azure-family providers, with the wire's report schema, behind the usage cache. A failed read
 * keeps the last report and says nothing to the app.
 */
export class AzureCosts {
  private readonly reader: ReturnType<typeof createAzureCosts<AzureCostWindow>>;
  private configured = false;

  constructor(private readonly options: AzureCostsOptions) {
    this.reader = createAzureCosts<AzureCostWindow>({
      baseURLs: async () => {
        const baseURLs = await options.providerBaseURLs(AZURE_PROVIDER_IDS);
        this.configured = baseURLs.some((baseURL) => proxyOrigin(baseURL));
        return baseURLs;
      },
      // The usage cache decides when the proxies are read again.
      cacheMs: 0,
      configTtlMs: CONFIG_TTL_MS,
      failureMs: AZURE_COSTS_FAILURE_MS,
      fetch: options.fetch,
      now: options.now,
      onOutage: options.onOutage,
    });
  }

  /** The report for a window, or null with no usage proxy or none answered. Throws AzureConfigUnavailable with nothing stored. */
  async get(
    window: AzureCostWindow,
    { refresh }: { refresh?: boolean } = {},
  ): Promise<AzureCostReport | null> {
    const startedAt = (this.options.now ?? Date.now)();
    const reading = await this.options.cache
      .read(
        `azure:${window}`,
        async () => {
          const report = await this.reader.get(window);
          // Proxies named (the last provider read) but none answered is a failure, not "no proxy".
          if (!report && this.configured) throw new Error("No usage proxy answered");
          return report && AzureCostReport.assert(report);
        },
        // A report that holds a figure kept from an earlier read is shown, not stored as fresh.
        { refresh, keep: (report) => report.readAt >= startedAt },
      )
      .catch((error: unknown) => {
        if (error instanceof AzureConfigUnavailable) throw error;
        return null;
      });
    return reading?.value ?? null;
  }
}
