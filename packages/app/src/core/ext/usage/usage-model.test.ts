import { describe, expect, test, test as it } from "nsh/test";
import { extReady, until, each } from "../test-support";
import { claudePoolAccounts, claudePoolProblem, resolveClaudePoolAverage } from "./claude-pool";
import { claudePool } from "./store";
import { formatAmount, formatResetLabel, formatResetTime, formatAgo } from "./format";
import { formatResetAt } from "../../time";
import { formatDateTime, formatNumber, formatTimeOfDay } from "../format";
import { usageTone } from "./averages";
import { DEFAULT_USAGE_PREFERENCES, pinUsageWindow, parseUsagePreferences } from "./preferences";
import { CcProxyAccountSchema, type CcProxyAccount, type CcProxyQuota } from "@hoorse/protocol/cc-proxy";

/** Counts Intl formatter constructions while `run` executes. */
function countIntlFormatters(run: () => void): number {
  const realIntl = globalThis.Intl;
  let constructions = 0;
  const counting = {
    ...realIntl,
    DateTimeFormat: new Proxy(realIntl.DateTimeFormat, {
      construct(target, args) {
        constructions++;
        return Reflect.construct(target, args);
      },
    }),
    NumberFormat: new Proxy(realIntl.NumberFormat, {
      construct(target, args) {
        constructions++;
        return Reflect.construct(target, args);
      },
    }),
  };
  (globalThis as { Intl: typeof Intl }).Intl = counting as unknown as typeof Intl;
  try {
    run();
  } finally {
    (globalThis as { Intl: typeof Intl }).Intl = realIntl;
  }
  return constructions;
}

describe("usage store", () => {
  describe("Claude pool", () => {
    test("reads through the plugin, and re-reads on its cc-proxy events", async () => {
      const { core, host, ext } = await extReady();
      const pool = claudePool(host);
      const release = pool.retain();
      await until(() => pool.state().phase === "ready", "the quota read");
      expect(claudePoolAccounts(pool.state().data!).map((account) => account.id)).toEqual(["claude_a", "claude_b"]);
      const reads = ext.daemon.quotaReads;
      expect(reads).toBe(1);
      ext.emitCcProxy();
      await until(() => ext.daemon.quotaReads > reads, "a re-read on a cc-proxy event");
      release();
      const after = ext.daemon.quotaReads;
      ext.emitCcProxy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ext.daemon.quotaReads).toBe(after);
      core.dispose();
    });

    test("checks an account, and names an unavailable proxy", async () => {
      const { core, host, ext } = await extReady();
      const pool = claudePool(host);
      const release = pool.retain();
      await until(() => pool.state().phase === "ready", "the quota read");
      await pool.check("claude_b");
      await expect(pool.check("claude_missing")).rejects.toThrow("Account check did not succeed");
      ext.daemon.quotaError = { code: "unavailable", message: "cc-proxy is not running" };
      await pool.refresh();
      expect(pool.state().phase).toBe("error");
      expect(claudePoolProblem((pool.state() as { error: unknown }).error)).toBe("cc-proxy not running");
      release();
      core.dispose();
    });
  });

  describe("Claude pool problems (cc-proxy through the plugin)", () => {
    test("names a cc-proxy that isn't set up by the plugin's not_configured code", () => {
      const refusal = (code: string) => Object.assign(new Error("x"), { code });
      expect(claudePoolProblem(refusal("not_configured"))).toBe("cc-proxy is not set up");
      expect(claudePoolProblem(refusal("opencode_stopped"))).toBe("OpenCode stopped");
      // The daemon's old token codes are gone with its cc-proxy methods.
      expect(claudePoolProblem(refusal("token_missing"))).toBe("x");
    });
  });
});

describe("usage format", () => {
  const now = Date.UTC(2026, 10, 7, 12);
  it("floors reset countdowns to the two leading units", () => {
    expect(formatResetLabel(now + ((2 * 24 + 23) * 60 + 59) * 60_000, false, now)).toBe(
      "resets in 2d 23h",
    );
    expect(formatResetLabel(now + (4 * 60 + 59) * 60_000, false, now)).toBe("resets in 4h 59m");
    expect(formatResetLabel(now + 37 * 60_000, false, now)).toBe("resets in 37m");
    expect(formatResetLabel(now + 30_000, false, now)).toBe("resets in 0m");
  });
  it("distinguishes elapsed retained readings and omits missing reset times", () => {
    expect(formatResetLabel(now - 1, false, now)).toBe("resetting now");
    expect(formatResetLabel(now - 1, true, now)).toBe("Reset time passed");
    expect(formatResetLabel(undefined, false, now)).toBeNull();
    expect(formatResetTime(now, now)).toBeNull();
    expect(formatResetTime(undefined, now)).toBeNull();
  });
  it("uses clock, weekday and date labels as the reset gets farther away", () => {
    const at = new Date(now + 3600_000);
    expect(formatResetTime(at.getTime(), now)).toBe(formatTimeOfDay(at));
    expect(formatResetTime(now + 2 * 86400_000, now)).toMatch(/^Mon /);
    expect(formatResetTime(now + 30 * 86400_000, now)).toMatch(/^Dec 7, /);
  });
  it("shows the same concise freshness line as the reference", () => {
    expect(formatAgo(now, now)).toBe("just now");
    expect(formatAgo(now - 37 * 60_000, now)).toBe("37m ago");
    expect(formatAgo(now - 4 * 3600_000, now)).toBe("4h ago");
    expect(formatAgo(now - 3 * 86400_000, now)).toBe("3d ago");
  });
  it("keeps 0.7's localized counts for long reset and freshness labels", () => {
    expect(formatResetLabel(now + 1234 * 86400_000, false, now)).toBe("resets in 1,234d");
    expect(formatAgo(now - 1234 * 86400_000, now)).toBe("1,234d ago");
  });
  it("writes numbers and dates the en-US way", () => {
    const at = new Date(2026, 11, 7, 15, 0, 5);
    expect(formatDateTime(at, true)).toBe("Dec 7, 2026, 3:00:05 PM");
    expect(formatDateTime(at)).toBe("Dec 7, 2026, 3:00 PM");
    expect(formatResetAt(at)).toBe("Dec 7, 3:00 PM");
    expect(formatResetAt(at, at.getTime() - 3 * 86400_000)).toBe("Mon 3:00 PM");
    expect(formatResetAt(at, at.getTime())).toBeNull();
    expect(formatNumber(1234.5678)).toBe("1,234.568");
  });
  it("reuses cached Intl formatters across repeated labels", () => {
    const at = new Date(2026, 11, 7, 15, 0, 5);
    const render = () => {
      formatTimeOfDay(at);
      formatDateTime(at, true);
      formatDateTime(at);
      formatResetAt(at);
      formatResetAt(at, at.getTime() - 3 * 86400_000);
      formatNumber(1234.5678, 4);
    };
    render();
    const constructions = countIntlFormatters(() => {
      for (let index = 0; index < 20; index++) render();
    });
    expect(constructions).toBe(0);
    // A fresh fraction width builds its formatter once, then reuses it.
    const fresh = countIntlFormatters(() => {
      for (let index = 0; index < 20; index++) formatNumber(1234.5678, 5);
    });
    expect(fresh).toBe(1);
  });
  it("rounds a credit amount by its decimal value", () => {
    // 1.005 is stored a hair under itself: toFixed rounded that binary value down, Intl rounds the decimal.
    expect(formatAmount(1.005)).toBe("1.01");
  });
});

describe("usage averages", () => {
  each([
    [0, "default"],
    [59, "default"],
    [60, "warning"],
    [85, "warning"],
    [86, "strong"],
    [99, "strong"],
    [100, "danger"],
  ])("keeps the tone at %s percent used", (percent, tone) => {
    expect(usageTone(Number(percent))).toBe(tone);
  });

  it("pinning a window replaces the saved pin for the same source", () => {
    const weekly = pinUsageWindow({ preferences: DEFAULT_USAGE_PREFERENCES, pin: { sourceId: "claude", windowId: "7d" } });
    expect(weekly.pins).toEqual([{ sourceId: "claude", windowId: "7d" }]);
    const fiveHour = pinUsageWindow({ preferences: weekly, pin: { sourceId: "claude", windowId: "5h" } });
    expect(fiveHour.pins).toEqual([{ sourceId: "claude", windowId: "5h" }]);
  });

  it("drops a saved pin for a source that no longer exists, keeping the rest", () => {
    expect(
      parseUsagePreferences({
        pins: [
          { sourceId: "codex", windowId: "weekly" },
          { sourceId: "claude", windowId: "7d" },
        ],
      }).pins,
    ).toEqual([{ sourceId: "claude", windowId: "7d" }]);
  });

  function poolAccount(
    id: string,
    fiveHour: number | null,
    weekly: number | null,
    overrides: Partial<CcProxyAccount> = {},
  ): CcProxyAccount {
    const window = (key: string, utilization: number | null) => ({
      key,
      utilization,
      resetAt: "2999-01-01T00:00:00.000Z",
      status: "allowed",
      observedAt: "2026-11-10T12:00:00.000Z",
      source: "poll",
      fresh: true,
      threshold: 0.97,
    });
    return CcProxyAccountSchema.assert({
      id,
      label: id,
      email: null,
      plan: "max",
      accountUuid: `${id}-uuid`,
      enabled: true,
      state: "ok",
      reason: null,
      eligible: true,
      windows: [window("5h", fiveHour), window("7d", weekly)],
      cooldowns: [],
      activeSessions: 0,
      ...overrides,
    });
  }
  function pool(accounts: CcProxyAccount[]): CcProxyQuota {
    return {
      at: "2026-11-10T12:00:00.000Z",
      accounts,
      pool: {
        accounts: accounts.length,
        eligible: accounts.filter((entry) => entry.eligible).length,
        activeSessions: 0,
        nextResetAt: null,
      },
    };
  }
  const NOW = Date.parse("2026-11-10T12:00:00.000Z");

  it("averages the Claude pool's Weekly window by default and follows a stored 5-hour pin", () => {
    const quota = pool([
      poolAccount("alpha", 0.42, 0.67),
      poolAccount("alpha-dev", 0.2, 0.3),
      poolAccount("development", 0.98, 0.5, {
        state: "limited",
        eligible: false,
        reason: "5h>=0.97",
      }),
      poolAccount("retired", 0.01, 0.01, { enabled: false, eligible: false, reason: "disabled" }),
    ]);
    // No stored pin: Weekly is pinned (0.67, 0.30, 0.50 over the enabled accounts).
    expect(resolveClaudePoolAverage(quota, DEFAULT_USAGE_PREFERENCES, NOW)).toMatchObject({
      sourceId: "claude",
      percentText: "49%",
      windowLabel: "Weekly",
      accountCount: 3,
      tone: "warning",
      label: "Claude Weekly: 49% used (average of 3 accounts, 2 of 3 eligible)",
    });
    const fiveHour = parseUsagePreferences({ pins: [{ sourceId: "claude", windowId: "5h" }] });
    expect(resolveClaudePoolAverage(quota, fiveHour, NOW)).toMatchObject({
      percentText: "53%",
      windowLabel: "5-hour",
    });
    expect(
      resolveClaudePoolAverage(quota, { ...DEFAULT_USAGE_PREFERENCES, displayAs: "remaining" }, NOW)
        ?.label,
    ).toBe("Claude Weekly: 51% left (average of 3 accounts, 2 of 3 eligible)");
  });

  it("marks a Claude pool with no eligible account as danger and keeps overage unclamped", () => {
    const limited = { state: "limited" as const, eligible: false, reason: "7d:rejected" };
    const quota = pool([poolAccount("a", 1.04, 1, limited), poolAccount("b", 0.3, 0.98, limited)]);
    expect(resolveClaudePoolAverage(quota, DEFAULT_USAGE_PREFERENCES, NOW)).toMatchObject({
      percentText: "99%",
      tone: "danger",
      label: "Claude Weekly: 99% used (average of 2 accounts, 0 of 2 eligible)",
    });
    expect(
      resolveClaudePoolAverage(pool([poolAccount("a", 1.04, 1)]), DEFAULT_USAGE_PREFERENCES, NOW),
    ).toMatchObject({ percentText: "100%", tone: "danger", label: "Claude Weekly: 100% used" });
  });

  it("reads an elapsed Claude reset as unused and keeps a pool without readings as a placeholder", () => {
    const elapsed = poolAccount("a", 0.9, 0.5);
    elapsed.windows[1]!.resetAt = "2026-11-10T11:00:00.000Z";
    expect(
      resolveClaudePoolAverage(pool([elapsed]), DEFAULT_USAGE_PREFERENCES, NOW)?.percentText,
    ).toBe("0%");
    expect(
      resolveClaudePoolAverage(pool([poolAccount("a", null, null)]), DEFAULT_USAGE_PREFERENCES, NOW),
    ).toMatchObject({ percentText: "–%", tone: "default", label: "Claude: no usage reading" });
    expect(resolveClaudePoolAverage(pool([]), DEFAULT_USAGE_PREFERENCES, NOW)).toBeNull();
  });

  it("keeps Claude pool pins to cc-proxy's shared windows", () => {
    expect(
      parseUsagePreferences({
        pins: [
          { sourceId: "claude", windowId: "7d" },
          { sourceId: "claude", windowId: "7d_sonnet" },
        ],
      }).pins,
    ).toEqual([{ sourceId: "claude", windowId: "7d" }]);
  });
});
