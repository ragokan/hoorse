import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../server/logger.js";
import type { PushNotifications } from "../server/push/index.js";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { Session } from "../server/session.js";
import { DaemonConfigStore } from "../server/daemon-config-store.js";
import { DownloadTokenStore } from "../server/file-download/token-store.js";
import { OpenDesignQuotaService } from "./service.js";
import { OpenDesignUnavailable } from "./quota.js";
import { UsageCache } from "../utils/usage-cache.js";

// A fake control key, shaped like the real prefix. No fixture holds a real key.
const KEY = "vela_ctrl_fixture0123456789abcdef0123456789";

describe("usage.opendesign.get over the daemon socket", () => {
  const dirs: string[] = [];
  const caches: UsageCache[] = [];
  afterEach(async () => {
    for (const cache of caches.splice(0)) cache.close();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function openCache() {
    const dir = await mkdtemp(join(tmpdir(), "opendesign-cache-"));
    dirs.push(dir);
    const usage = new UsageCache(join(dir, "usage-cache.sqlite"));
    caches.push(usage);
    return usage;
  }

  /** A session whose OpenDesign reader is the given service, with every log line kept. */
  async function sessionWith(service: OpenDesignQuotaService) {
    const home = await mkdtemp(join(tmpdir(), "opendesign-session-"));
    dirs.push(home);
    const lines: unknown[] = [];
    const logger = createLogger(
      { level: "trace" },
      { write: (line) => lines.push(JSON.parse(line)) },
    );
    const outbound: SessionOutboundMessage[] = [];
    const session = new Session({
      clientId: "opendesign-wire-test",
      hoorseHome: home,
      logger,
      downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
      daemonConfigStore: new DaemonConfigStore(home, {}),
      pushNotifications: {
        renew() {},
        revoke() {},
        send: async () => {},
        close: async () => {},
        heartbeat() {},
        detach() {},
      } satisfies PushNotifications,
      openDesignQuota: service,
      onMessage(message) {
        outbound.push(message);
      },
    });
    return { session, outbound, lines };
  }

  async function ask(session: Session, refresh?: boolean) {
    const source = {};
    session.attachClientSource(source);
    await session.handleMessage(
      { type: "usage.opendesign.get.request", requestId: "opendesign-1", refresh },
      source,
    );
    session.detachClientSource(source);
  }

  test("answers with credits and reset times, and nothing that names the account or key", async () => {
    const quota = {
      plan: "go",
      observedAt: 1_765_210_000_000,
      stale: false,
      windows: [
        {
          durationSeconds: 18_000,
          used: 3379,
          limit: 50_000,
          remaining: 46_621,
          resetsAt: Date.parse("2026-12-08T17:57:39.000Z"),
        },
      ],
    };
    // The service is asked for a reading that, if the reader leaked, could carry the key.
    let configReads = 0;
    const service = new OpenDesignQuotaService(
      createLogger({ level: "silent" }),
      await openCache(),
      async (config) => {
        expect(config.controlKey).toBe(KEY);
        return { ...quota, windows: quota.windows.map((window) => ({ ...window })) };
      },
      async () => {
        configReads++;
        return { controlKey: KEY, apiUrl: "https://amr-api.open-design.ai" };
      },
    );
    const { session, outbound, lines } = await sessionWith(service);
    await ask(session);
    expect(configReads).toBe(1);
    expect(outbound).toEqual([
      {
        type: "usage.opendesign.get.response",
        payload: { requestId: "opendesign-1", quota },
      },
    ]);
    // Everything the daemon wrote, on the wire and in the log, is free of the key.
    expect(JSON.stringify(outbound)).not.toContain(KEY);
    expect(JSON.stringify(lines)).not.toContain(KEY);
  });

  test("answers null, without a warning, on a host without an OpenDesign config", async () => {
    const service = new OpenDesignQuotaService(
      createLogger({ level: "silent" }),
      await openCache(),
      async () => {
        throw new Error("must not fetch without a config");
      },
      async () => {
        throw new OpenDesignUnavailable("no config");
      },
    );
    const { session, outbound, lines } = await sessionWith(service);
    await ask(session);
    expect(outbound).toEqual([
      {
        type: "usage.opendesign.get.response",
        payload: { requestId: "opendesign-1", quota: null },
      },
    ]);
    // A missing config is every machine but one, so it is not a problem to report.
    expect(lines.filter((line) => String(line).includes("opendesign quota"))).toEqual([]);
  });
  test("a refresh request reaches the service, and a request without the field is a plain read", async () => {
    const asked: (boolean | undefined)[] = [];
    const service = new OpenDesignQuotaService(
      createLogger({ level: "silent" }),
      await openCache(),
    );
    spyOn(service, "read").mockImplementation(async (refresh) => {
      asked.push(refresh);
      return { kind: "hidden" as const };
    });
    const { session } = await sessionWith(service);
    await ask(session, true);
    await ask(session);
    expect(asked).toEqual([true, undefined]);
  });
});
