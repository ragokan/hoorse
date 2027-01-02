import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../shared/record.js";
import { readBoundedJson } from "../shared/http.js";

/** The only host the control key is ever sent to. */
const OPENDESIGN_API_HOST = "amr-api.open-design.ai";
const API_ORIGIN = `https://${OPENDESIGN_API_HOST}`;
// Issue #8674 says the edge blocks requests without a browser-like user agent. On 2026-12-08 from
// a desk Mac a bare request answered 200 too, so this is insurance, not a verified requirement.
const USER_AGENT = "vela-cli";
/** The desktop app's config holds two keys and a profile; anything larger is not that file. */
const CONFIG_CAP = 256 * 1024;

/** What a read needs from ~/.amr/config.json, which the OpenDesign desktop app owns. */
export interface OpenDesignConfig {
  controlKey: string;
  /** The account API's origin, once it has been checked against OPENDESIGN_API_HOST. */
  apiUrl: string;
}

/** The feature is hidden, not broken: this host has no OpenDesign account to read. */
export class OpenDesignUnavailable extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`OpenDesign quota unavailable: ${reason}`);
    this.name = "OpenDesignUnavailable";
    this.reason = reason;
  }
}

/** Reads the first profile that has a control key. The key is used in memory and never stored. */
export async function readOpenDesignConfig(
  path = join(homedir(), ".amr", "config.json"),
): Promise<OpenDesignConfig> {
  let text: string;
  try {
    text = await readSmallFile(path, CONFIG_CAP);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    // Unreadable for any reason (missing, or a permission OpenCode lacks) hides the feature.
    throw new OpenDesignUnavailable(
      code === "ENOENT" ? "no config" : `cannot read config (${String(code)})`,
    );
  }
  return parseOpenDesignConfig(text);
}

export function parseOpenDesignConfig(text: string): OpenDesignConfig {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new OpenDesignUnavailable("config is not JSON");
  }
  const profile = findProfile(json);
  if (profile) return profile;
  if (hasControlKey(json)) throw new OpenDesignUnavailable("no profile with a trusted apiUrl");
  throw new OpenDesignUnavailable("no profile with a control key");
}

interface Profile {
  controlKey: string;
  apiUrl: string;
}

/**
 * The profile to read: `prod` when it is usable, else the first other one that is. A profile
 * whose apiUrl is not the account API is skipped, not fatal: a dev profile that points at a
 * localhost API must not hide the account that `prod` describes. Only its key travels with it.
 */
function findProfile(json: unknown): Profile | null {
  if (!isRecord(json) || !isRecord(json.profiles)) return null;
  const entries = Object.entries(json.profiles);
  const ordered = entries.slice().sort(([name]) => (name === "prod" ? -1 : 1));
  for (const [, profile] of ordered) {
    if (!isRecord(profile)) continue;
    const controlKey = profile.controlKey;
    if (typeof controlKey !== "string" || !controlKey) continue;
    if (typeof profile.apiUrl !== "string") continue;
    const origin = trustedOriginOrNull(profile.apiUrl);
    if (origin) return { controlKey, apiUrl: origin };
  }
  return null;
}

/**
 * The key goes to OPENDESIGN_API_HOST and nowhere else. The URL parser decides the host, so
 * lookalikes (a suffix, userinfo, another port or scheme) are refused, and the request is built
 * from the constant origin rather than from the file.
 */
function trustedOriginOrNull(apiUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    return null;
  }
  const trusted =
    url.protocol === "https:" &&
    url.hostname === OPENDESIGN_API_HOST &&
    url.port === "" &&
    url.username === "" &&
    url.password === "";
  return trusted ? API_ORIGIN : null;
}

function hasControlKey(json: unknown): boolean {
  if (!isRecord(json) || !isRecord(json.profiles)) return false;
  return Object.values(json.profiles).some(
    (profile) => isRecord(profile) && typeof profile.controlKey === "string" && profile.controlKey,
  );
}

const CREDITS_PATTERN = /^[0-9]+(\.[0-9]+)?$/;

function credits(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || !CREDITS_PATTERN.test(value.trim())) return null;
  return Number(value.trim());
}

const FIVE_HOURS = 18_000;
const SEVEN_DAYS = 604_800;

type Duration = typeof FIVE_HOURS | typeof SEVEN_DAYS;

export interface OpenDesignWindow {
  durationSeconds: Duration;
  used: number;
  limit: number;
  remaining: number | null;
  resetsAt: number | null;
}

/** The current workspace's five-hour and seven-day quota. */
export interface OpenDesignQuota {
  plan: string;
  observedAt: number;
  windows: OpenDesignWindow[];
  stale: boolean;
}

/** The card needs complete windows; the sidebar needs only the first usable percentage. */
export function parseOpenDesignWindows(
  body: unknown,
  mode: "card" | "sidebar" = "card",
): OpenDesignWindow[] {
  const plan = isRecord(body) && isRecord(body.codingPlan) ? body.codingPlan : null;
  if (!plan || !Array.isArray(plan.windows)) return [];
  const seen = new Set<Duration>();
  const windows: OpenDesignWindow[] = [];
  for (const entry of plan.windows) {
    if (!isRecord(entry)) continue;
    const duration = entry.durationSeconds;
    if ((duration !== FIVE_HOURS && duration !== SEVEN_DAYS) || seen.has(duration)) continue;
    if (mode === "card") seen.add(duration);
    const used = credits(entry.usedCredits);
    const limit = credits(entry.limitCredits);
    const remaining = credits(entry.remainingCredits);
    const reset = typeof entry.resetsAt === "string" ? Date.parse(entry.resetsAt) : Number.NaN;
    const resetsAt = Number.isFinite(reset) ? reset : null;
    if (used === null || limit === null) continue;
    if (mode === "card" ? remaining === null || resetsAt === null : limit <= 0) continue;
    seen.add(duration);
    windows.push({ durationSeconds: duration, used, limit, remaining, resetsAt });
  }
  return windows;
}

export function toOpenDesignQuota(
  plan: string,
  body: unknown,
  mode: "card" | "sidebar" = "card",
): OpenDesignQuota {
  return {
    plan: plan.slice(0, 32),
    observedAt: Date.now(),
    windows: parseOpenDesignWindows(body, mode),
    stale: false,
  };
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 10_000;
const BODY_CAP = 256 * 1024;

/** GET only, to the origin selected by the config reader; a redirect never receives the key. */
export async function fetchOpenDesignQuota(
  config: OpenDesignConfig,
  { mode = "card", fetch: send = fetch }: { mode?: "card" | "sidebar"; fetch?: Fetch } = {},
): Promise<OpenDesignQuota> {
  const headers = { Authorization: `Bearer ${config.controlKey}`, "User-Agent": USER_AGENT };
  const get = async (path: string) => {
    const response = await send(`${config.apiUrl}${path}`, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`OpenDesign account API answered ${response.status}`);
    }
    return readBoundedJson(
      response,
      BODY_CAP,
      () => new Error("OpenDesign account API reply is too large"),
    );
  };

  const current = await get("/api/v1/workspaces/current");
  const workspace = isRecord(current) ? current.workspaceId : undefined;
  const plan = isRecord(current) && typeof current.planId === "string" ? current.planId : "";
  if (typeof workspace !== "string" || !workspace || (mode === "card" && !plan))
    throw new Error("OpenDesign account API sent no current workspace");
  const preflight = await get(
    `/api/v1/workspaces/${encodeURIComponent(workspace)}/billing/preflight`,
  );
  return toOpenDesignQuota(plan, preflight, mode);
}

/**
 * The Usage card's reading. `failed` says the account API could not be read: Hoorse's daemon then answers the
 * reading it stored, and hides the card when it has none.
 */
export async function readOpenDesignCard(
  warn: (message: string) => void,
  readConfig = readOpenDesignConfig,
): Promise<{ quota: OpenDesignQuota | null; failed?: true }> {
  const config = await readConfig().catch((error: unknown) => {
    if (error instanceof OpenDesignUnavailable) return null;
    throw error;
  });
  if (!config) return { quota: null };
  try {
    return { quota: await fetchOpenDesignQuota(config) };
  } catch (error) {
    // Only these messages are known not to carry the key.
    const known = /^OpenDesign account API (answered \d+|reply is too large)$/;
    const reason =
      error instanceof Error && known.test(error.message) ? error.message : "request failed";
    warn(`opendesign quota read failed (${reason})`);
    return { quota: null, failed: true };
  }
}

/** One account read at a time. Only the current account may update or reuse its cached quota. */
export function createOpenDesignReader<Quota extends { stale: boolean }>({
  readConfig = readOpenDesignConfig,
  fetchQuota,
  cacheMs,
  now = Date.now,
}: {
  readConfig?: () => Promise<OpenDesignConfig>;
  fetchQuota: (config: OpenDesignConfig) => Promise<Quota>;
  cacheMs: number;
  now?: () => number;
}) {
  let account: string | undefined;
  let last: { quota: Quota; at: number } | undefined;
  let inFlight: Promise<Quota | null> | undefined;

  return {
    async get(): Promise<Quota | null> {
      let config: OpenDesignConfig;
      try {
        config = await readConfig();
      } catch (error) {
        if (!(error instanceof OpenDesignUnavailable)) throw error;
        account = undefined;
        last = undefined;
        inFlight = undefined;
        return null;
      }
      const fingerprint = new Bun.CryptoHasher("sha256").update(config.controlKey).digest("hex");
      if (account !== fingerprint) {
        account = fingerprint;
        last = undefined;
        inFlight = undefined;
      }
      if (last && now() - last.at < cacheMs) return last.quota;
      if (inFlight) return inFlight;
      const task = fetchQuota(config)
        .then((quota) => {
          if (inFlight !== task) return null;
          last = { quota, at: now() };
          return quota;
        })
        .catch(() => {
          if (inFlight !== task) return null;
          return last ? { ...last.quota, stale: true } : null;
        })
        .finally(() => {
          if (inFlight === task) inFlight = undefined;
        });
      inFlight = task;
      return task;
    },
  };
}

/** A small regular file, read whole. A missing file is the caller's to classify. */
async function readSmallFile(path: string, cap: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw Object.assign(new Error("not a regular file"), { code: "EINVAL" });
    if (stat.size > cap) throw Object.assign(new Error("file too large"), { code: "EFBIG" });
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/** The sidebar's coding-plan percentages. */
export interface OpenDesignUsage {
  "5h": number | null;
  "7d": number | null;
}

function percentages(windows: readonly OpenDesignWindow[]): OpenDesignUsage {
  const result: OpenDesignUsage = { "5h": null, "7d": null };
  for (const { durationSeconds, used, limit } of windows)
    result[durationSeconds === FIVE_HOURS ? "5h" : "7d"] = (used / limit) * 100;
  return result;
}

export function createOpenDesignUsage(
  options: { readKey?: () => Promise<string>; fetch?: Fetch; now?: () => number } = {},
) {
  const { readKey } = options;
  const reader = createOpenDesignReader({
    cacheMs: 60_000,
    now: options.now,
    readConfig: readKey
      ? async () => ({ controlKey: await readKey(), apiUrl: API_ORIGIN })
      : undefined,
    fetchQuota: (config) => fetchOpenDesignQuota(config, { mode: "sidebar", fetch: options.fetch }),
  });
  return {
    async get(): Promise<OpenDesignUsage | null> {
      const quota = await reader.get();
      return quota && percentages(quota.windows);
    },
  };
}
