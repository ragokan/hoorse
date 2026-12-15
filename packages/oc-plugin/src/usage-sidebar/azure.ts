import { readBoundedJson } from "../shared/http.js";
import { isRecord } from "../shared/record.js";

// The one reader of azure-usage-proxy's cost estimate: the plugin's usage sidebar and Hoorse's
// daemon (which imports it as "opencode-improved/azure-costs") both use it, with their own cache
// ages. It imports nothing beyond node builtins and two shared helpers.

const FETCH_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 1024 * 1024;

/** A window's totals over every proxy. `readAt` is when the oldest figure in it was read. */
export interface AzureCostReport<W extends string = string> {
  window: W;
  totals: { requests: number; errors: number; cost_usd: number };
  readAt: number;
}

export interface AzureCostsOptions {
  /** The base URLs of the providers that go through the proxy; any that is not http(s) is skipped. */
  baseURLs(): Promise<readonly (string | null | undefined)[]>;
  /** The sidebar consumes cost-only replies and resolves providers when its figure expires. */
  sidebar?: boolean;
  /** How long a round in which every proxy answered stays fresh. */
  cacheMs: number;
  /** A refresh cannot read the proxies more often than this. */
  refreshFloorMs?: number;
  /** How long a provider list is reused; 0 asks for it on every read that misses the cache. */
  configTtlMs?: number;
  /** A proxy that failed a window is not asked for it again for this long. */
  failureMs?: number;
  fetch?: (input: URL, init: RequestInit) => Promise<Response>;
  now?: () => number;
  /** One line per origin at the edge from reachable to unreachable; nothing per failed read after it. */
  onOutage?: (message: string) => void;
}

/** What the reader failed to learn from the provider config, while no earlier read named a proxy. */
export class AzureConfigUnavailable extends Error {
  constructor() {
    super("OpenCode could not report its providers");
  }
}

/** The proxy's own answer for one window. */
interface ProxyStats {
  host: string;
  db_path: string;
  totals: { requests: number; errors: number; cost_usd: number };
}

type ProxyKey = string;

/**
 * Azure spend from azure-usage-proxy. The proxy origins come from the Azure providers' base URLs,
 * so no host is hardcoded; each origin answers `/stats.json?window=…` for every model the proxy
 * behind it served. Distinct proxies, by host and database, are summed, and two origins that reach
 * the same proxy count once. A read that fails keeps the last report. `get` answers null while no
 * proxy is configured or none has answered.
 */
export function createAzureCosts<W extends string>(options: AzureCostsOptions) {
  const fetchStats = options.fetch ?? ((input: URL, init: RequestInit) => fetch(input, init));
  const now = options.now ?? Date.now;
  const failureMs = options.failureMs ?? 60_000;
  const sidebar = options.sidebar === true;
  /** A window's combined report, cached from a round in which every proxy answered. */
  const cache = new Map<W, { report: AzureCostReport<W> | null; at: number }>();
  /** Each proxy's last answer per window, kept across outages. */
  const last = new Map<ProxyKey, Map<W, AzureCostReport<W>>>();
  /** Which proxy each origin reached on its last live read. */
  const proxyOf = new Map<string, ProxyKey>();
  /** When an origin last failed a window. */
  const failed = new Map<string, Map<W, number>>();
  const inFlight = new Map<W, Promise<AzureCostReport<W> | null>>();
  const outages = new Set<string>();
  let origins: { list: string[]; at: number } | undefined;
  let configRead: Promise<readonly (string | null | undefined)[]> | undefined;

  function toOrigins(baseURLs: readonly (string | null | undefined)[]): string[] {
    return [...new Set(baseURLs.flatMap((baseURL) => proxyOrigin(baseURL) ?? []))];
  }

  async function proxyOrigins(): Promise<string[]> {
    if (sidebar) return toOrigins(await options.baseURLs());
    const known = origins;
    if (known && now() - known.at < (options.configTtlMs ?? 0)) return known.list;
    // Callers that arrive during a read share it, so a slow OpenCode costs one request.
    configRead ??= options.baseURLs();
    let baseURLs: readonly (string | null | undefined)[];
    try {
      baseURLs = await configRead;
    } catch {
      // Not cached: a reader that started before OpenCode was ready must not remember "no proxy".
      if (known) return known.list;
      throw new AzureConfigUnavailable();
    } finally {
      configRead = undefined;
    }
    const list = toOrigins(baseURLs);
    origins = { list, at: now() };
    return list;
  }

  function unreachable(origin: string, window: W, reason: string): undefined {
    if (!outages.has(origin)) {
      options.onOutage?.(`Azure usage proxy at ${origin} is unreachable (${reason})`);
      outages.add(origin);
    }
    let byWindow = failed.get(origin);
    if (!byWindow) failed.set(origin, (byWindow = new Map()));
    byWindow.set(window, now());
    return undefined;
  }

  /** One proxy's live report, or undefined when it failed this read. */
  async function readStats(origin: string, window: W): Promise<AzureCostReport<W> | undefined> {
    const url = new URL("/stats.json", origin);
    url.searchParams.set("window", window);
    let json: unknown;
    try {
      const response = await fetchStats(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${response.status}`);
      }
      json = await readBoundedJson(response, MAX_BODY_BYTES, () => new Error("Response too large"));
    } catch (error) {
      return unreachable(origin, window, `no answer: ${describe(error)}`);
    }
    const stats = proxyStats(json, sidebar);
    if (!stats) return unreachable(origin, window, "malformed stats.json");
    outages.delete(origin);
    const report = { window, totals: stats.totals, readAt: now() };
    // Two origins reaching the same proxy answer with the same host and database.
    const key: ProxyKey = `${stats.host} ${stats.db_path}`;
    proxyOf.set(origin, key);
    let byWindow = last.get(key);
    if (!byWindow) last.set(key, (byWindow = new Map()));
    byWindow.set(window, report);
    failed.get(origin)?.delete(window);
    return report;
  }

  /**
   * One proxy at a time: an unreachable one costs its whole timeout, and they usually share a host.
   * Every proxy is summed once, however many origins reach it.
   */
  async function readAll(list: readonly string[], window: W) {
    const live = new Map<ProxyKey, AzureCostReport<W>>();
    const reached = new Set<ProxyKey>();
    let allAnswered = true;
    for (const origin of list) {
      const key = proxyOf.get(origin);
      if (!sidebar && key) {
        reached.add(key);
        if (live.has(key)) continue;
      }
      const failedAt = failed.get(origin)?.get(window);
      const skipped = failedAt !== undefined && now() - failedAt < failureMs;
      const report = skipped ? undefined : await readStats(origin, window);
      const keyNow = proxyOf.get(origin);
      if (report && keyNow) live.set(keyNow, report);
      else {
        allAnswered = false;
        if (keyNow) reached.add(keyNow);
      }
    }
    const entries = new Map<ProxyKey, { report: AzureCostReport<W>; live: boolean }>();
    for (const [key, report] of live) entries.set(key, { report, live: true });
    for (const key of reached)
      if (!entries.has(key)) {
        const kept = last.get(key)?.get(window);
        if (kept) entries.set(key, { report: kept, live: false });
      }
    return { reports: [...entries.values()], allAnswered };
  }

  return {
    /**
     * The report for a window, or null when no proxy is configured or none has answered. `refresh`
     * reads the proxies again unless a read finished within `refreshFloorMs`. Throws
     * AzureConfigUnavailable when the provider list cannot be read and no earlier read named a proxy.
     */
    async get(window: W, { refresh = false } = {}): Promise<AzureCostReport<W> | null> {
      // The sidebar caches the figure before doing provider discovery. The daemon checks its
      // provider config even when the figure is fresh, so a removed provider hides the card.
      const daemonOrigins = sidebar ? undefined : await proxyOrigins();
      if (daemonOrigins?.length === 0) return null;
      const at = now();
      const cached = cache.get(window);
      const fresh = cached && at - cached.at < options.cacheMs;
      const forced =
        refresh && (!cached || at - cached.at >= (options.refreshFloorMs ?? options.cacheMs));
      if (!forced && fresh) return cached.report;
      const pending = inFlight.get(window);
      if (pending) return pending;
      const task = (async () => {
        const { reports, allAnswered } = await readAll(
          daemonOrigins ?? (await proxyOrigins()),
          window,
        );
        const report = combine(window, reports);
        if (sidebar ? allAnswered : report && reports.every((entry) => entry.live))
          cache.set(window, { report, at: sidebar ? now() : at });
        return report;
      })().finally(() => inFlight.delete(window));
      inFlight.set(window, task);
      return task;
    },
  };
}

/** The proxy's origin from a provider base URL such as `http://host:7475/resource`; null when it isn't one. */
export function proxyOrigin(baseURL: string | null | undefined): string | null {
  if (!baseURL) return null;
  try {
    const url = new URL(baseURL);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** A failure's reason for the log. A parse error can quote the remote body, so it is not repeated. */
function describe(error: unknown): string {
  if (error instanceof SyntaxError) return "malformed JSON";
  return isRecord(error) && typeof error.message === "string" ? error.message : "unknown error";
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isCost = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** `{ host, db_path, totals: { requests, errors, cost_usd } }`: the proxy's identity and its figures. */
export function proxyStats(json: unknown, costOnly = false): ProxyStats | null {
  if (!isRecord(json) || !isRecord(json.totals)) return null;
  const { host, db_path: dbPath, totals } = json;
  if (typeof host !== "string" || typeof dbPath !== "string") return null;
  const { requests, errors, cost_usd: cost } = totals;
  if (!isCost(cost)) return null;
  if (
    !costOnly &&
    (host.length > 256 || dbPath.length > 1024 || !isCount(requests) || !isCount(errors))
  )
    return null;
  return {
    host,
    db_path: dbPath,
    totals: {
      requests: isCount(requests) ? requests : 0,
      errors: isCount(errors) ? errors : 0,
      cost_usd: cost,
    },
  };
}

/** One window over every proxy: each is summed once, and `readAt` is the oldest figure it holds. */
export function combine<W extends string>(
  window: W,
  reports: readonly { report: AzureCostReport<W>; live: boolean }[],
): AzureCostReport<W> | null {
  if (!reports.length) return null;
  const totals = { cost_usd: 0, requests: 0, errors: 0 };
  let readAt = Number.MAX_SAFE_INTEGER;
  for (const { report } of reports) {
    totals.cost_usd += report.totals.cost_usd;
    totals.requests += report.totals.requests;
    totals.errors += report.totals.errors;
    readAt = Math.min(readAt, report.readAt);
  }
  return { window, totals, readAt };
}
