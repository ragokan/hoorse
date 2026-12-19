// OpenKodo's quota, for Hoorse's usage strip and the TUI's Usage section: GET USAGE_URL with the API key
// in ~/.config/opencode-improved/openkodo-key (the key alone, which the user writes, mode 0600). A host
// without the file has no OpenKodo source. The windows take OpenCode Go's meter shape (percent used,
// limited, resetsAt in epoch ms), so Hoorse draws them with OpenCode's card.
import { homedir } from "node:os";
import { join } from "node:path";
import { readBoundedJson } from "../shared/http.js";
import { isRecord } from "../shared/record.js";
import { createOpenDesignReader, OpenDesignUnavailable } from "./opendesign";

/** The only URL the key is ever sent to. */
const USAGE_URL = "https://api.openkodo.ai/api/plugin/usage";
const REQUEST_TIMEOUT_MS = 10_000;
/** The reply is a few hundred bytes plus a list per model. */
const BODY_CAP = 64 * 1024;

export interface OpenKodoMeter {
  percent: number;
  limited: boolean;
  resetsAt: number;
}

/** The 5-hour window is OpenCode's `rolling`, the 7-day one its `weekly`. */
export interface OpenKodoQuota {
  rolling: OpenKodoMeter;
  weekly: OpenKodoMeter;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export function openKodoKeyPath(): string {
  const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(config, "opencode-improved", "openkodo-key");
}

function meter(body: Record<string, unknown>, window: "5h" | "7d"): OpenKodoMeter {
  const percent = body[`window_${window}_used_pct`];
  const reset = body[`resets_${window}_at`];
  const resetsAt = typeof reset === "string" ? Date.parse(reset) : Number.NaN;
  if (typeof percent !== "number" || !Number.isFinite(percent) || !Number.isFinite(resetsAt))
    throw new Error(`OpenKodo usage API sent no ${window} window`);
  return { percent, limited: percent >= 100, resetsAt };
}

export function parseOpenKodoUsage(body: unknown): OpenKodoQuota {
  if (!isRecord(body)) throw new Error("OpenKodo usage API sent no usage");
  return { rolling: meter(body, "5h"), weekly: meter(body, "7d") };
}

/** GET only; a redirect never receives the key. */
export async function fetchOpenKodoUsage(key: string, send: Fetch = fetch): Promise<OpenKodoQuota> {
  const response = await send(USAGE_URL, {
    method: "GET",
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenKodo usage API answered ${response.status}`);
  }
  const body = await readBoundedJson(
    response,
    BODY_CAP,
    () => new Error("OpenKodo usage API reply is too large"),
  );
  return parseOpenKodoUsage(body);
}

/**
 * The quota, cached for a minute and kept through a failed read (OpenDesign's reader: one read at a
 * time, reset when the key changes). Null without a key, or before a first read has succeeded.
 */
export function createOpenKodoUsage(
  options: { keyPath?: string; fetch?: Fetch; now?: () => number } = {},
) {
  const reader = createOpenDesignReader({
    cacheMs: 60_000,
    now: options.now,
    readConfig: async () => {
      const path = options.keyPath ?? openKodoKeyPath();
      const key = await Bun.file(path)
        .text()
        .then((text) => text.trim())
        .catch(() => "");
      // OpenDesign's "unavailable" hides the source, as a host without an OpenDesign account.
      if (!key || /\s/.test(key)) throw new OpenDesignUnavailable("no OpenKodo key");
      return { controlKey: key, apiUrl: USAGE_URL };
    },
    fetchQuota: async (config) => ({
      ...(await fetchOpenKodoUsage(config.controlKey, options.fetch)),
      stale: false,
    }),
  });
  return {
    async get(): Promise<OpenKodoQuota | null> {
      const quota = await reader.get();
      return quota && { rolling: quota.rolling, weekly: quota.weekly };
    },
  };
}
