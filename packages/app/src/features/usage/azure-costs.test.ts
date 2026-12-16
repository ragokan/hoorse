// The window pin, the figures, readAzureCosts, reportsFrom / showsAzureCosts, and the refresh and recovery
// over a fake daemon. (The 30-minute re-read is on the test clock in dev/azure.test.tsx: no fake timers here.)
//   nsh test src/features/usage/azure-costs.test.ts
import { expect, test as it } from "nsh/test";
import { AzureCostReport, type AzureCostWindow } from "@hoorse/protocol/azure-costs";
import type { ExtDaemon } from "../../core/ext/daemon";
import type { ConnectionStatus } from "../../core/hosts/connection";
import type { HostStore } from "../../core/stores/host-store";
import { pinUsageWindow, parseUsagePreferences } from "../../core/ext/usage/preferences";
import { updateUsagePreferences, usagePreferences } from "./state";
import {
  AZURE_COST_WINDOWS,
  azureCostWindow,
  azureCostsSource,
  createAzureCostsSource,
  formatAzureCost,
  formatAzureCostExact,
  readAzureCosts,
  reportsFrom,
  showsAzureCosts,
  type AzureCostsState,
} from "./azure-costs";

function report(window: AzureCostWindow, costUsd: number, requests = 979) {
  return AzureCostReport.assert({
    window,
    totals: { requests, errors: 17, cost_usd: costUsd },
    readAt: 1_000,
  });
}

/** A refusal by name: the daemon does not know the request (unknown_schema). */
const refusal = () => Object.assign(new Error("unknown_schema"), { name: "DaemonRpcError", code: "unknown_schema" });
const ready = (data: AzureCostReport | null): AzureCostsState => ({ phase: "ready", data });
/** A host whose connection the test flips; the source follows `connected()` / `link.onStatus`. */
function fakeHost(online = true) {
  let current = online;
  const listeners = new Set<(status: ConnectionStatus) => void>();
  const host = {
    connected: () => current,
    link: {
      status: (): ConnectionStatus => (current ? "online" : "offline"),
      onStatus: (listener: (status: ConnectionStatus) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  } as unknown as HostStore;
  return {
    host,
    setOnline(next: boolean) {
      if (current === next) return;
      current = next;
      for (const listener of [...listeners]) listener(next ? "online" : "offline");
    },
  };
}

/** Resolves once no read runs (the one `retain()` or `invalidate()` started has settled). */
function settled(source: ReturnType<typeof createAzureCostsSource>): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const look = () => {
      if (source.source.phase() !== "loading" && source.source.phase() !== "disconnected") return resolve();
      if (Date.now() - started > 3000) return reject(new Error(`the read never settled (${source.source.phase()})`));
      setTimeout(look, 5);
    };
    look();
  });
}

it("the window defaults to 7 days and reads a stored Azure pin", () => {
  expect(azureCostWindow(parseUsagePreferences({}))).toBe("7d");
  for (const windowId of ["7d", "30d", "24h"] as const) {
    const pinned = pinUsageWindow({ preferences: parseUsagePreferences({}), pin: { sourceId: "azure", windowId } });
    expect(azureCostWindow(pinned)).toBe(windowId);
  }
});

it("keeps previously saved pins and drops an Azure pin of another shape", () => {
  const read = (value: unknown) => parseUsagePreferences(value);
  expect(read({ pins: [{ sourceId: "claude", windowId: "5h" }] }).pins).toEqual([{ sourceId: "claude", windowId: "5h" }]);
  expect(read({ pins: [{ sourceId: "azure", windowId: "all" }, { sourceId: "azure" }] }).pins).toEqual([]);
});

it("reuses the parsed usage preferences until the stored settings object changes", () => {
  const first = usagePreferences();
  expect(usagePreferences()).toBe(first);
  updateUsagePreferences((current) => ({
    ...current,
    displayAs: current.displayAs === "used" ? "remaining" : "used",
  }));
  const next = usagePreferences();
  expect(next).not.toBe(first);
  expect(usagePreferences()).toBe(next);
  updateUsagePreferences(() => ({ displayAs: "used", pins: null, serverId: null }));
});

it("pins one Azure window per device, replacing the earlier one", () => {
  const first = pinUsageWindow({ preferences: parseUsagePreferences({}), pin: { sourceId: "azure", windowId: "7d" } });
  const second = pinUsageWindow({ preferences: first, pin: { sourceId: "azure", windowId: "30d" } });
  expect(second.pins).toEqual([{ sourceId: "azure", windowId: "30d" }]);
});

it("shows plain dollars in the bar, cents under ten", () => {
  expect(formatAzureCost(0)).toBe("$0.00");
  expect(formatAzureCost(0.004)).toBe("$0.00");
  expect(formatAzureCost(9.126)).toBe("$9.13");
  // Rounded first, then the form is chosen: never "$10.00" from the cents form.
  expect(formatAzureCost(9.995)).toBe("$10");
  expect(formatAzureCost(9.999)).toBe("$10");
  expect(formatAzureCost(20.5)).toBe("$21");
  expect(formatAzureCost(49.5927)).toBe("$50");
  expect(formatAzureCost(1234.5)).toBe("$1,235");
  expect(formatAzureCostExact(0.004)).toBe("$0.0040");
  expect(formatAzureCostExact(210.125)).toBe("$210.13");
});

it("rethrows every failure, a refused request included", async () => {
  let answer: Promise<unknown> = Promise.reject(refusal());
  const daemon = { connected: () => true, getAzureCosts: () => answer as Promise<never> };
  await expect(readAzureCosts(daemon, "24h")).rejects.toThrow("unknown_schema");
  answer = Promise.reject(new Error("socket closed"));
  await expect(readAzureCosts(daemon, "24h")).rejects.toThrow("socket closed");
});

it("refuses an offline host without a request, and passes the refresh flag", async () => {
  const calls: unknown[][] = [];
  const daemon = {
    connected: () => false,
    getAzureCosts: (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve(null);
    },
  };
  await expect(readAzureCosts(daemon, "24h")).rejects.toThrow("Host is offline");
  expect(calls).toEqual([]);
  const online = { connected: () => true, getAzureCosts: daemon.getAzureCosts };
  await readAzureCosts(online, "30d", { refresh: true });
  expect(calls).toEqual([["30d", { refresh: true }]]);
});

it("collects each window's report and says whether the host offers Azure costs", () => {
  const reports = reportsFrom([ready(report("24h", 49.59)), { phase: "error", data: report("7d", 210.125), error: new Error("down") }, ready(null)]);
  expect(Object.keys(reports).sort()).toEqual(["24h", "7d"]);
  expect(reports["7d"]!.totals.cost_usd).toBe(210.125);
  // Once a window has a report; a host still on its first read shows nothing yet.
  expect(showsAzureCosts([ready(report("24h", 1)), { phase: "loading", data: undefined }, ready(null)])).toBe(true);
  expect(showsAzureCosts([{ phase: "loading", data: undefined }, ready(null), ready(null)])).toBe(false);
  expect(showsAzureCosts([ready(null), ready(null), ready(null)])).toBe(false);
  // A read that failed without ever answering hides the card; a failure after a report keeps it, with its figures.
  const failed = (data?: AzureCostReport): AzureCostsState => ({ phase: "error", data, error: new Error("down") }) as AzureCostsState;
  expect(showsAzureCosts([failed(), failed(), failed()])).toBe(false);
  expect(showsAzureCosts([failed(report("24h", 1)), failed(), failed()])).toBe(true);
  expect(AZURE_COST_WINDOWS.map((window) => window.id)).toEqual(["24h", "7d", "30d"]);
});

it("the source reads while retained, refreshes past the cache on request, and stops when released", async () => {
  const calls: unknown[][] = [];
  let next: AzureCostReport | null = report("24h", 1);
  const daemon: Pick<ExtDaemon, "connected" | "getAzureCosts"> = {
    connected: () => true,
    getAzureCosts: (...args) => {
      calls.push(args);
      return Promise.resolve(next);
    },
  };
  const source = createAzureCostsSource(fakeHost().host, () => daemon, "24h");
  const release = source.retain();
  await settled(source);
  expect(calls).toEqual([["24h", { refresh: false }]]);
  expect(source.source.state()).toMatchObject({ phase: "ready", data: { window: "24h" } });
  await source.refresh();
  expect(calls.at(-1)).toEqual(["24h", { refresh: true }]);
  // A plain re-read (the interval's) doesn't bypass the cache.
  source.source.invalidate();
  await settled(source);
  expect(calls.at(-1)).toEqual(["24h", { refresh: false }]);
  release();
  source.source.dispose();
});

it("keeps its last report through a failed read and recovers in place", async () => {
  let next: AzureCostReport | null = report("24h", 5);
  const daemon: Pick<ExtDaemon, "connected" | "getAzureCosts"> = {
    connected: () => true,
    getAzureCosts: () => Promise.resolve(next),
  };
  const failing = { ...daemon, getAzureCosts: () => Promise.reject(new Error("proxy down")) };
  let current = daemon;
  const source = createAzureCostsSource(fakeHost().host, () => current, "24h");
  const release = source.retain();
  await settled(source);
  current = failing;
  await source.refresh();
  expect(source.source.state()).toMatchObject({ phase: "error", data: { totals: { cost_usd: 5 } } });
  current = daemon;
  next = report("24h", 6);
  await source.refresh();
  expect(source.source.state()).toMatchObject({ phase: "ready", data: { totals: { cost_usd: 6 } } });
  release();
  source.source.dispose();
});

it("a refused first read is an error with no report, not a host without a proxy", async () => {
  const refusedDaemon: Pick<ExtDaemon, "connected" | "getAzureCosts"> = { connected: () => true, getAzureCosts: () => Promise.reject(refusal()) };
  const source = createAzureCostsSource(fakeHost().host, () => refusedDaemon, "7d");
  const release = source.retain();
  await settled(source);
  expect(source.source.state().phase).toBe("error");
  expect(source.source.state().data).toBeUndefined();
  release();
  source.source.dispose();
});

it("a source retained while the host is offline reads when the host comes online, and again after another drop", async () => {
  const fake = fakeHost(false);
  const host = fake.host;
  let next: AzureCostReport | null = report("24h", 1);
  const calls: unknown[][] = [];
  const daemon: Pick<ExtDaemon, "connected" | "getAzureCosts"> = {
    connected: () => host.connected(),
    getAzureCosts: (...args) => {
      calls.push(args);
      return Promise.resolve(next);
    },
  };
  const source = azureCostsSource(host, () => daemon, "24h");
  const release = source.retain();
  try {
    // No read while the host is offline: the source waits for the connection instead of failing it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toEqual([]);
    // The host coming online reads, with no second consumer, refresh or timer.
    fake.setOnline(true);
    await settled(source);
    expect(source.source.state()).toMatchObject({ phase: "ready", data: { totals: { cost_usd: 1 } } });
    expect(calls).toEqual([["24h", { refresh: false }]]);
    // Going offline and online again reads again.
    next = report("24h", 2);
    fake.setOnline(false);
    fake.setOnline(true);
    await settled(source);
    expect(source.source.state()).toMatchObject({ phase: "ready", data: { totals: { cost_usd: 2 } } });
    expect(calls.length).toBe(2);
  } finally {
    release();
    source.source.dispose();
  }
});
