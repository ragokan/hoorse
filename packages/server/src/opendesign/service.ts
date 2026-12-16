import type { OpenDesignQuota } from "@hoorse/protocol/opendesign";
import type { Logger } from "../server/logger.js";
import { createOpenDesignReader } from "hoorse-oc-plugin/opendesign-usage";
import type { UsageCache } from "../utils/usage-cache.js";
import { fetchOpenDesignQuota, OpenDesignUnavailable, readOpenDesignConfig } from "./quota.js";

/** Answer is hidden for hosts that have no readable quota. */
export type OpenDesignReading = { kind: "hidden" } | { kind: "ready"; quota: OpenDesignQuota };

export class OpenDesignQuotaService {
  private readonly reader: ReturnType<typeof createOpenDesignReader<OpenDesignQuota>>;
  private config?: Awaited<ReturnType<typeof readOpenDesignConfig>>;

  constructor(
    logger: Logger,
    private readonly cache: UsageCache,
    fetchQuota = fetchOpenDesignQuota,
    private readonly readConfig = readOpenDesignConfig,
  ) {
    // The usage cache decides when the account API is called; the reader logs a failure and keeps
    // the last quota in memory for a failed call. It reads the config that `read` just read.
    this.reader = createOpenDesignReader({
      logger,
      fetchQuota,
      readConfig: async () => this.config!,
      cacheMs: 0,
    });
  }

  /** `refresh` (a card's Refresh) accepts a stored quota over a minute old, not five. */
  async read(refresh = false): Promise<OpenDesignReading> {
    const config = await this.readConfig().catch((error: unknown) => {
      if (error instanceof OpenDesignUnavailable) return null;
      throw error;
    });
    if (!config) return { kind: "hidden" };
    this.config = config;
    // A row per account, named by a hash of its control key, which is never stored.
    const account = new Bun.CryptoHasher("sha256").update(config.controlKey).digest("hex");
    const reading = await this.cache
      .read(
        `opendesign:${account.slice(0, 16)}`,
        // A failed call has no quota: the cache answers its stored one as stale, or the card hides.
        async () => (await this.reader.get()) ?? Promise.reject(new Error("No OpenDesign quota")),
        { refresh, keep: (quota) => !quota.stale },
      )
      .catch(() => null);
    if (!reading) return { kind: "hidden" };
    return {
      kind: "ready",
      quota: reading.stale ? { ...reading.value, stale: true } : reading.value,
    };
  }
}
