import { describe, expect, test } from "nsh/test";
import { extReady, until, sleep } from "../test-support";
import { createFixtureCore, fixtureTransport, FIXTURE_CONTROL } from "../../fixtures";
import { openCodeMeterUsed, openCodePinnedWindowId, openCodeShownPercent, openCodeUsage, parseOpenCodeUsage, pinnedOpenCodeWindow } from "./opencode";
import { usageTone } from "./averages";
import { DEFAULT_USAGE_PREFERENCES, parseUsagePreferences, type UsagePreferences } from "./preferences";
import { openDesignPinnedWindowId, openDesignUsage, openDesignWindowId, pinnedOpenDesignWindow } from "./opendesign";

describe("OpenCode usage", () => {
  function meter(percent: number, limited = false, resetsAt = 1) {
    return { percent, limited, resetsAt };
  }
  function goData(rolling = meter(23), weekly = meter(41)) {
    return {
      workspace: { id: "wrk_x", name: "X", usageURL: "https://example/usage" },
      budgets: [],
      go: { rolling, weekly, monthly: meter(68) },
    };
  }
  const prefs = (pins: UsagePreferences["pins"]): UsagePreferences => ({ ...DEFAULT_USAGE_PREFERENCES, pins });

  describe("OpenCode figures", () => {
    test("limited counts as spent in full", () => {
      expect(openCodeMeterUsed(meter(12, true))).toBe(100);
      expect(openCodeShownPercent(meter(12, true), "used")).toBe(100);
      expect(openCodeShownPercent(meter(12, true), "remaining")).toBe(0);
    });
    test("percent is clamped to 0-100", () => {
      expect(openCodeMeterUsed(meter(-5))).toBe(0);
      expect(openCodeMeterUsed(meter(140))).toBe(100);
      expect(openCodeMeterUsed(meter(23))).toBe(23);
    });
    test("remaining is 100 minus used", () => {
      expect(openCodeShownPercent(meter(23), "remaining")).toBe(77);
      expect(openCodeShownPercent(meter(23), "used")).toBe(23);
    });
    test("tones: warning from 60 through 85, strong over 85 and under 100, danger at 100 or limited", () => {
      for (const [used, tone] of [
        [0, "default"],
        [59, "default"],
        [60, "warning"],
        [85, "warning"],
        [86, "strong"],
        [99, "strong"],
        [100, "danger"],
      ] as const) {
        expect(usageTone(used)).toBe(tone);
      }
      expect(usageTone(null)).toBe("default");
      expect(usageTone(openCodeMeterUsed(meter(12, true)))).toBe("danger");
      // The tone follows the rounded percentage the figure shows: 85.4 shows 85% (warning), 85.5 shows 86% (strong).
      expect(usageTone(85.4)).toBe("warning");
      expect(usageTone(85.5)).toBe("strong");
      expect(usageTone(59.5)).toBe("warning");
      expect(usageTone(99.5)).toBe("danger");
    });
    test("pin 7d shows weekly, no pin shows weekly, a stored 5h pin shows rolling", () => {
      const g = goData().go;
      expect(openCodePinnedWindowId(prefs(null))).toBe("7d");
      expect(pinnedOpenCodeWindow(g, prefs(null))).toEqual({ meter: g.weekly, id: "7d" });
      expect(openCodePinnedWindowId(prefs([{ sourceId: "opencode", windowId: "7d" }]))).toBe("7d");
      expect(pinnedOpenCodeWindow(g, prefs([{ sourceId: "opencode", windowId: "7d" }]))).toEqual({ meter: g.weekly, id: "7d" });
      expect(openCodePinnedWindowId(prefs([{ sourceId: "opencode", windowId: "5h" }]))).toBe("5h");
      const stale = { ...DEFAULT_USAGE_PREFERENCES, pins: [{ sourceId: "opencode", windowId: "30d" }] as unknown as UsagePreferences["pins"] };
      expect(openCodePinnedWindowId(stale)).toBe("7d");
    });
    test("the preferences schema keeps an OpenCode pin and drops a window it does not name", () => {
      expect(parseUsagePreferences({ pins: [{ sourceId: "opencode", windowId: "7d" }] }).pins).toEqual([{ sourceId: "opencode", windowId: "7d" }]);
      expect(parseUsagePreferences({ pins: [{ sourceId: "opencode", windowId: "30d" }] }).pins).toEqual([]);
    });
    test("a pin saved for the removed Azure source is dropped, the other pins stay, and nothing throws", () => {
      const saved = { displayAs: "remaining", serverId: "s", pins: [{ sourceId: "azure", windowId: "7d" }, { sourceId: "claude", windowId: "5h" }, { sourceId: "azure", windowId: "24h" }] };
      expect(parseUsagePreferences(saved)).toEqual({ displayAs: "remaining", serverId: "s", pins: [{ sourceId: "claude", windowId: "5h" }] });
      expect(parseUsagePreferences({ pins: [{ sourceId: "azure", windowId: "30d" }] }).pins).toEqual([]);
    });
  });

  describe("OpenCode parse", () => {
    test("data null hides the source", () => {
      expect(parseOpenCodeUsage({ location: { directory: FIXTURE_CONTROL }, data: null })).toEqual({ kind: "hidden" });
    });
    test("no go hides the source", () => {
      expect(parseOpenCodeUsage({ location: { directory: FIXTURE_CONTROL }, data: { workspace: { id: "w", usageURL: "u" }, budgets: [] } })).toEqual({ kind: "hidden" });
    });
    test("a go reading parses, extra keys tolerated", () => {
      const parsed = parseOpenCodeUsage({ location: { directory: FIXTURE_CONTROL }, data: { ...goData(), extra: 1 }, extra: true });
      expect(parsed.kind).toBe("go");
      if (parsed.kind === "go") {
        expect(parsed.go.rolling.percent).toBe(23);
        expect(parsed.go.weekly.percent).toBe(41);
      }
    });
    test("a malformed body is a failed read (throws)", () => {
      expect(() => parseOpenCodeUsage({ location: { directory: FIXTURE_CONTROL }, data: { workspace: { id: "w" }, budgets: [], go: { rolling: { percent: "x" } } } })).toThrow();
      expect(() => parseOpenCodeUsage({})).toThrow();
      expect(() => parseOpenCodeUsage(null)).toThrow();
    });
  });

  describe("OpenCode source", () => {
    test("reads at the control folder and answers go", async () => {
      const { core, host, ext } = await extReady();
      ext.transport.openCodeUsageLimits = goData();
      const source = openCodeUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      expect(source.state().data?.kind).toBe("go");
      const call = ext.transport.calls.find((c) => c.path === "/api/experimental/usage/limits");
      expect(call?.method).toBe("GET");
      expect(call?.query?.["location[directory]"]).toBe(FIXTURE_CONTROL);
      release();
      core.dispose();
    });

    test("data null and no go answer hidden", async () => {
      const { core, host, ext } = await extReady();
      const source = openCodeUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      expect(source.state().data).toEqual({ kind: "hidden" });
      ext.transport.openCodeUsageLimits = { workspace: { id: "w", usageURL: "u" }, budgets: [] };
      await source.refresh();
      expect(source.state().data).toEqual({ kind: "hidden" });
      release();
      core.dispose();
    });

    test("one retain with the control folder known reads once", async () => {
      const { core, host, ext } = await extReady();
      ext.transport.openCodeUsageLimits = goData();
      const source = openCodeUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      await sleep(100);
      expect(ext.transport.openCodeUsageReads).toBe(1);
      release();
      core.dispose();
    });

    test("a card's Refresh asks the daemon to refresh; the first read and a plain refresh do not", async () => {
      const { core, host, ext } = await extReady();
      ext.transport.openCodeUsageLimits = goData();
      const source = openCodeUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      await source.refresh();
      await source.refresh(true);
      // The request is spent: the next read is plain again.
      await source.refresh();
      const asked = ext.transport.calls
        .filter((call) => call.path === "/api/experimental/usage/limits")
        .map((call) => call.refresh === true);
      expect(asked).toEqual([false, false, true, false]);
      release();
      core.dispose();
    });

    test("one consumer leaving keeps the value live for the other", async () => {
      const { core, host, ext } = await extReady();
      ext.transport.openCodeUsageLimits = goData();
      const source = openCodeUsage(host);
      const first = source.retain();
      const second = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      first();
      expect(source.state().phase).toBe("ready");
      second();
      core.dispose();
    });

    test("a reset of the event stream reads again", async () => {
      const { core, host, ext } = await extReady();
      ext.transport.openCodeUsageLimits = goData();
      const source = openCodeUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      const reads = ext.transport.openCodeUsageReads;
      ext.transport.frame({ type: "reset", reason: "reconnect" });
      await until(() => ext.transport.openCodeUsageReads === reads + 1, "the read after a reset");
      release();
      core.dispose();
    });

    test("an older daemon that answers 404 leaves the source hidden, with no reading", async () => {
      const { core, host, ext } = await extReady();
      ext.transport.addRoute((call) =>
        call.method === "GET" && call.path === "/api/experimental/usage/limits"
          ? { status: 404, headers: { "content-type": "application/json" }, body: { encoding: "json", data: { message: "Not found" } } }
          : undefined,
      );
      const source = openCodeUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "error", "the refused read");
      expect(source.state().data?.kind === "go").toBe(false);
      release();
      core.dispose();
    });

    test("location_not_ready keeps the last reading", async () => {
      const { core, host, ext } = await extReady();
      ext.transport.openCodeUsageLimits = goData();
      const source = openCodeUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      const good = source.state().data;
      ext.transport.openCodeUsageLimits = Object.assign(new Error("location is not ready"), { code: "location_not_ready" });
      await source.refresh();
      expect(source.state().phase).toBe("error");
      expect(source.state().data).toEqual(good);
      release();
      core.dispose();
    });

    test("no read while controlFolder() is null; reads once it is known", async () => {
      const core = createFixtureCore({ offlineHost: false });
      const host = core.host("local")!;
      const fake = fixtureTransport(core);
      fake.openCodeUsageLimits = goData();
      let releaseHold = () => {};
      const held = new Promise<void>((resolve) => (releaseHold = resolve));
      fake.addRpcHandler(async (name) => {
        if (name !== "info.get") return undefined;
        await held;
        return undefined;
      });
      expect(host.controlFolder()).toBe(null);
      const source = openCodeUsage(host);
      const release = source.retain();
      await sleep(60);
      expect(fake.openCodeUsageReads).toBe(0);
      releaseHold();
      await until(() => host.controlFolder() !== null, "the control folder");
      await until(() => source.state().phase === "ready", "the read once the folder is known");
      expect(fake.openCodeUsageReads).toBeGreaterThan(0);
      expect(source.state().data?.kind).toBe("go");
      release();
      core.dispose();
    });
  });
});

describe("OpenDesign usage", () => {
  describe("OpenDesign source", () => {
    test("drops the card when the daemon answers null on a later read, consumer still held", async () => {
      const { core, host, ext } = await extReady();
      ext.daemon.opendesign = { kind: "quota", quota: fixtureQuota() };
      const source = openDesignUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      expect(source.state().data).toEqual({ kind: "quota", quota: fixtureQuota() });
      // A refresh while the card is shown: the same consumer, a new answer.
      ext.daemon.opendesign = { kind: "quota", quota: null };
      await source.refresh();
      expect(source.state()).toEqual({ phase: "ready", data: { kind: "hidden" } });
      expect(ext.daemon.openDesignReads).toBe(2);
      release();
      core.dispose();
    });

    test("a card's Refresh asks the daemon to refresh; the first read and a plain refresh do not", async () => {
      const { core, host, ext } = await extReady();
      ext.daemon.opendesign = { kind: "quota", quota: fixtureQuota() };
      const source = openDesignUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      await source.refresh();
      expect(ext.daemon.openDesignRefreshes).toBe(0);
      await source.refresh(true);
      expect(ext.daemon.openDesignRefreshes).toBe(1);
      // The request is spent: the next read is plain again.
      await source.refresh();
      expect(ext.daemon.openDesignReads).toBe(4);
      expect(ext.daemon.openDesignRefreshes).toBe(1);
      release();
      core.dispose();
    });

    test("reads again when the card is reopened, after the last consumer left", async () => {
      const { core, host, ext } = await extReady();
      ext.daemon.opendesign = { kind: "quota", quota: fixtureQuota() };
      const source = openDesignUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      expect(source.state()).toEqual({ phase: "ready", data: { kind: "quota", quota: fixtureQuota() } });
      release();
      // The account is gone from the host; a reopened card must not keep showing the old figure.
      ext.daemon.opendesign = { kind: "quota", quota: null };
      const again = source.retain();
      await until(() => source.state().data?.kind === "hidden", "the read on reopening");
      expect(source.state()).toEqual({ phase: "ready", data: { kind: "hidden" } });
      again();
      expect(ext.daemon.openDesignReads).toBe(2);
      core.dispose();
    });

    test("answers hidden for a host without an account; a refused read is an error keeping the last reading", async () => {
      const { core, host, ext } = await extReady();
      const source = openDesignUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      // The fixture's default: a daemon with no OpenDesign account answers null.
      expect(source.state()).toEqual({ phase: "ready", data: { kind: "hidden" } });
      expect(ext.daemon.openDesignReads).toBe(1);
      // A read the daemon refuses by name (unknown_schema) is a failed read like any other: the last
      // reading stays, in the error phase, rather than a fresh ready answer.
      ext.daemon.getOpenDesignUsage = async () => {
        throw Object.assign(new Error("Unknown request type: usage.opendesign.get.request"), {
          name: "DaemonRpcError",
          code: "unknown_schema",
        });
      };
      await source.refresh();
      expect(source.state().phase).toBe("error");
      expect(source.state().data).toEqual({ kind: "hidden" });
      release();
      core.dispose();
    });

    test("keeps the last reading through a failed read, and reads once more when a consumer leaves", async () => {
      const { core, host, ext } = await extReady();
      ext.daemon.opendesign = { kind: "quota", quota: fixtureQuota() };
      const source = openDesignUsage(host);
      const release = source.retain();
      await until(() => source.state().phase === "ready", "the first read");
      // The daemon's read fails: the last reading stays, so the card keeps its "last known" note.
      ext.daemon.opendesign = "error";
      await source.refresh();
      expect(source.state().phase).toBe("error");
      expect(source.state().data).toEqual({ kind: "quota", quota: fixtureQuota() });
      expect(ext.daemon.openDesignReads).toBe(2);
      release();
      core.dispose();
    });
  });

  describe("the OpenDesign pin", () => {
    const quota = {
      plan: "go",
      observedAt: 1,
      stale: false,
      windows: [
        { durationSeconds: 18000, used: 1, limit: 10, remaining: 9, resetsAt: 1 },
        { durationSeconds: 604800, used: 2, limit: 10, remaining: 8, resetsAt: 1 },
        { durationSeconds: 3600, used: 3, limit: 10, remaining: 7, resetsAt: 1 },
      ],
    };
    const prefs = (pins: UsagePreferences["pins"]): UsagePreferences => ({ ...DEFAULT_USAGE_PREFERENCES, pins });

    test("window ids follow duration: 18000 s is 5h, 604800 s is 7d, anything else has no pin", () => {
      expect(openDesignWindowId(18000)).toBe("5h");
      expect(openDesignWindowId(604800)).toBe("7d");
      expect(openDesignWindowId(3600)).toBeNull();
    });

    test("the pinned id is the stored pin, else 7d when no pin is stored", () => {
      expect(openDesignPinnedWindowId(prefs(null))).toBe("7d");
      expect(openDesignPinnedWindowId(prefs([{ sourceId: "opendesign", windowId: "5h" }]))).toBe("5h");
      expect(openDesignPinnedWindowId(prefs([{ sourceId: "opendesign", windowId: "7d" }]))).toBe("7d");
    });
    test("the strip window is the pinned id's window, else the first the host reported", () => {
      const win = (durationSeconds: number, used = 1) => ({ durationSeconds, used, limit: 10, remaining: 9, resetsAt: 1 });
      const quotaOf = (windows: ReturnType<typeof win>[]) => ({ ...quota, windows });
      const pin7 = prefs([{ sourceId: "opendesign", windowId: "7d" }]);
      expect(pinnedOpenDesignWindow(quota, prefs(null))?.id).toBe("7d");
      expect(pinnedOpenDesignWindow(quota, pin7)?.id).toBe("7d");
      // 7d pinned but missing: the first window the host reported, standard or not.
      expect(pinnedOpenDesignWindow(quotaOf([win(18000), win(3600, 3)]), pin7)?.window.durationSeconds).toBe(18000);
      expect(pinnedOpenDesignWindow(quotaOf([win(3600, 3), win(18000)]), pin7)?.window.durationSeconds).toBe(3600);
      expect(pinnedOpenDesignWindow(quotaOf([win(3600, 3), win(18000)]), pin7)?.id).toBeNull();
      // No pin: the weekly window when the host reported one.
      expect(pinnedOpenDesignWindow(quotaOf([win(3600, 3), win(604800, 2)]), prefs(null))?.window.durationSeconds).toBe(604800);
      // Only non-standard windows: the first one.
      expect(pinnedOpenDesignWindow(quotaOf([win(3600), win(7200)]), prefs(null))?.window.durationSeconds).toBe(3600);
      expect(pinnedOpenDesignWindow(quotaOf([win(3600), win(7200)]), pin7)?.window.durationSeconds).toBe(3600);
      // Only the weekly window: it is the first reported.
      expect(pinnedOpenDesignWindow(quotaOf([win(604800, 2)]), prefs(null))?.id).toBe("7d");
      // No windows: nothing to show.
      expect(pinnedOpenDesignWindow(quotaOf([]), prefs(null))).toBeNull();
    });

    test("the preferences schema keeps an OpenDesign pin and drops a window it does not name", () => {
      const kept = parseUsagePreferences({ pins: [{ sourceId: "opendesign", windowId: "7d" }] });
      expect(kept.pins).toEqual([{ sourceId: "opendesign", windowId: "7d" }]);
      const dropped = parseUsagePreferences({ pins: [{ sourceId: "opendesign", windowId: "30d" }] });
      expect(dropped.pins).toEqual([]);
    });
  });

  function fixtureQuota() {
    return {
      plan: "go",
      observedAt: 1,
      stale: false,
      windows: [{ durationSeconds: 18000, used: 1, limit: 10, remaining: 9, resetsAt: 1 }],
    };
  }
});
