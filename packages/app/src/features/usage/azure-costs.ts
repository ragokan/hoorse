// The host's Azure costs, one read source per window. The daemon reads the usage proxy behind the host's Azure providers
// (`azure.costs.get.request`); a null report means no proxy is configured on the host, which hides the
// feature, and a failed read keeps the last report. The source's `createReadSource` is core's `ExtResource`.
// The source follows the host's connection (as OpenDesign's source does).
import { AzureCostReport, type AzureCostWindow } from "@hoorse/protocol/azure-costs";
import { ExtResource, type ReadState } from "../../core/ext/resource";
import type { UsagePreferences } from "../../core/ext/usage/preferences";
import type { HostStore } from "../../core/stores/host-store";

/** One window's read: its latest report, if any, and where the read stands. */
export type AzureCostsState = ReadState<AzureCostReport | null>;
type CostsDaemon = Pick<import("../../core/ext/daemon").ExtDaemon, "connected" | "getAzureCosts">;

/** The usage proxy's windows in display order; 7 days is the bar's default. */
export const AZURE_COST_WINDOWS = [
  { id: "24h", label: "24 hours" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
] as const satisfies readonly { id: AzureCostWindow; label: string }[];

/** The window the bar shows: the pinned one, else 7 days. */
export function azureCostWindow(preferences: UsagePreferences): AzureCostWindow {
  const pinned = preferences.pins?.find((pin) => pin.sourceId === "azure")?.windowId;
  return AZURE_COST_WINDOWS.find((window) => window.id === pinned)?.id ?? "7d";
}

/** Plain dollars for the bar: cents under ten, whole dollars from ten, grouped from a thousand. */
export function formatAzureCost(costUsd: number): string {
  const dollars = Math.round(costUsd);
  if (dollars < 10) return "$" + costUsd.toFixed(2);
  return "$" + dollars.toLocaleString("en-US");
}

/** The panel's figure keeps cents, so a slow day still moves. */
export function formatAzureCostExact(costUsd: number): string {
  return "$" + (costUsd < 0.01 ? costUsd.toFixed(4) : costUsd.toFixed(2));
}

/**
 * One window's costs from the host's daemon: null when no usage proxy is configured on the host.
 * Any failure throws (a refused request included), so the source keeps its last report.
 */
export async function readAzureCosts(
  daemon: CostsDaemon,
  window: AzureCostWindow,
  options: { refresh?: boolean } = {},
): Promise<AzureCostReport | null> {
  if (!daemon.connected()) throw Object.assign(new Error("Host is offline"), { code: "offline" });
  return await daemon.getAzureCosts(window, { refresh: options.refresh });
}

/** Each window's latest report, in AZURE_COST_WINDOWS' order; a failed read keeps the one before it. */
export function reportsFrom(states: readonly AzureCostsState[]): Partial<Record<AzureCostWindow, AzureCostReport>> {
  const reports: Partial<Record<AzureCostWindow, AzureCostReport>> = {};
  states.forEach((state, index) => {
    if (state.data) reports[AZURE_COST_WINDOWS[index]!.id] = state.data;
  });
  return reports;
}

/**
 * Whether Usage shows the Azure card: once a window has a report, which a failed read then keeps.
 * A host still on its first read shows nothing yet, so a host without a proxy never flashes a card.
 */
export function showsAzureCosts(states: readonly AzureCostsState[]): boolean {
  return states.some((state) => state.data !== undefined && state.data !== null);
}

/** Re-reads every 30 minutes while something shows it; the daemon's cache sets the real cadence. */
export const AZURE_COSTS_REFRESH_MS = 30 * 60_000;

export interface AzureCostsSource {
  source: ExtResource<AzureCostReport | null>;
  /** Reads again now, past the daemon's cache: the Usage controls' Refresh all. */
  refresh(): Promise<void>;
  /** Reads running while at least one caller holds the returned release. */
  retain(): () => void;
}

/**
 * The host's Azure costs for one window, read while something shows it. A failed read keeps the
 * last report in the source, so the bar and the panel show the last figure through an outage.
 */
export function createAzureCostsSource(host: HostStore, daemon: (() => CostsDaemon | null) | null, window: AzureCostWindow): AzureCostsSource {
  let bypassCache = false;
  const resource = new ExtResource<AzureCostReport | null>("Azure costs", async () => {
    const current = daemon?.();
    if (!current) throw Object.assign(new Error("Host is offline"), { code: "offline" });
    const refresh = bypassCache;
    bypassCache = false;
    return readAzureCosts(current, window, { refresh });
  });
  let consumers = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopStatus: (() => void) | undefined;
  return {
    source: resource,
    async refresh() {
      if (!daemon?.()) return;
      bypassCache = true;
      try {
        await resource.refresh();
      } catch {
        // The source keeps its last report and its own backoff; Refresh all has no Azure error UI.
      }
    },
    retain() {
      // The first consumer follows the host's connection and reads (OpenDesignSource.retain()).
      const release = resource.retain();
      if (++consumers === 1) {
        resource.setConnected(host.connected());
        stopStatus = host.link.onStatus((status) => resource.setConnected(status === "online"));
        timer = setInterval(() => resource.invalidate(), AZURE_COSTS_REFRESH_MS);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        release();
        if (--consumers) return;
        stopStatus?.();
        stopStatus = undefined;
        clearInterval(timer);
        timer = undefined;
        resource.setConnected(false);
      };
    },
  };
}

/** One source per host and window, so a window read once keeps its last report. */
const sources = new WeakMap<HostStore, Map<AzureCostWindow, AzureCostsSource>>();

/** The host's source for one window (shared; tracked by nothing, created once). */
export function azureCostsSource(host: HostStore, daemon: (() => CostsDaemon | null) | null, window: AzureCostWindow): AzureCostsSource {
  let byWindow = sources.get(host);
  if (!byWindow) sources.set(host, (byWindow = new Map()));
  let source = byWindow.get(window);
  if (!source) byWindow.set(window, (source = createAzureCostsSource(host, daemon, window)));
  return source;
}
