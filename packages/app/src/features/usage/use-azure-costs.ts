// One source per host connection and window, read while the caller's view shows, the app is seen and the panel
// holding it is shown (useRetainedRead); a hidden panel keeps its last figure.
import type { HostStore } from "../../core";
import { extDaemon } from "../../core/ext/daemon";
import { readAnswered } from "../../core/ext/resource";
import { useRetainedRead } from "../../app";
import { AZURE_COST_WINDOWS, azureCostsSource, type AzureCostsState } from "./azure-costs";

/** One source per host connection and window, so a window read once keeps its last report. */
function sourceFor(host: HostStore, window: "24h" | "7d" | "30d") {
  return azureCostsSource(host, () => extDaemon(host), window);
}

/**
 * One window of the host's Azure costs. Reads run while the caller's view shows and the app is seen;
 * a hidden panel keeps its last figure.
 */
export function useAzureCostsWindow(host: HostStore, window: "24h" | "7d" | "30d"): () => AzureCostsState {
  const source = sourceFor(host, window);
  useRetainedRead(source, () => readAnswered(source.source.state()));
  return source.source.state;
}

/** Every window of the host's Azure costs, for the Usage panel. */
export function useAzureCosts(host: HostStore): { states: () => AzureCostsState[]; refresh: () => Promise<void> } {
  const resources = AZURE_COST_WINDOWS.map(({ id }) => sourceFor(host, id));
  // One read source per window; the hook count is fixed by AZURE_COST_WINDOWS.
  for (const resource of resources) useRetainedRead(resource, () => readAnswered(resource.source.state()));
  return {
    states: () => resources.map((resource) => resource.source.state()),
    refresh: () => Promise.all(resources.map((resource) => resource.refresh())).then(() => undefined),
  };
}
