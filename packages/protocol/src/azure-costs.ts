import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

export const AZURE_COST_WINDOWS = ["24h", "7d", "30d"] as const;
export const AzureCostWindow = type.enumerated(...AZURE_COST_WINDOWS);
export type AzureCostWindow = typeof AzureCostWindow.infer;

const count = "number.integer >= 0 & number.safe";
/** `cost_usd` is the proxy's own estimate from its pricing.json, not a bill. */
const totals = type({ requests: count, errors: count, cost_usd: "number >= 0" });

/**
 * One window's estimated cost over every usage proxy the host's Azure providers point at. `readAt`
 * is when the oldest figure in it was read, in ms since the epoch, so a figure kept through an
 * outage shows its own age.
 */
export const AzureCostReport = type({ window: AzureCostWindow, totals, readAt: count });
export type AzureCostReport = typeof AzureCostReport.infer;

export const AzureCostsRequest = type({
  type: "'azure.costs.get.request'",
  requestId: "string",
  window: AzureCostWindow,
  /** Reads the proxies again, unless a read finished within the daemon's refresh floor. */
  refresh: "boolean",
});
export const AzureCostsResponse = type({
  type: "'azure.costs.get.response'",
  payload: {
    requestId: "string",
    /**
     * Null when the host has no Azure usage proxy: no Azure-family provider, or none whose base URL
     * is http(s). The app then hides the feature for this host.
     */
    report: AzureCostReport.or("null"),
  },
});
