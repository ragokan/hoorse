import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pino from "pino";
import { fetchOpenDesignQuota, OpenDesignUnavailable, readOpenDesignConfig } from "./quota.js";
import { OpenDesignQuotaService } from "./service.js";
import { UsageCache } from "../utils/usage-cache.js";

// A fake control key. The real one starts the same way; no fixture holds a real key.
const KEY = "vela_ctrl_0123456789abcdef0123456789abcdef";
const REAL_ORIGIN = "https://amr-api.open-design.ai";
const WORKSPACE = "/api/v1/workspaces/ws_1/billing/preflight";

// Each service gets its own usage cache file, in a temp dir that goes with the test.
const cacheDirs: string[] = [];
const openCaches: UsageCache[] = [];
function cacheIn(dir = mkdtempSync(join(tmpdir(), "opendesign-cache-"))) {
  cacheDirs.push(dir);
  const cache = new UsageCache(join(dir, "usage-cache.sqlite"));
  openCaches.push(cache);
  return cache;
}
afterEach(async () => {
  for (const cache of openCaches.splice(0)) await cache.close();
  for (const dir of cacheDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const WINDOWS = [
  {
    policyId: "model_limit_policy_5h",
    durationSeconds: 18000,
    resetMode: "anchored_recurring",
    usedCredits: "3379",
    limitCredits: "50000",
    remainingCredits: "46621",
    windowStart: "2026-12-08T12:57:39.000Z",
    resetsAt: "2026-12-08T17:57:39.000Z",
  },
  {
    policyId: "model_limit_policy_7d",
    durationSeconds: 604800,
    resetMode: "anchored_recurring",
    usedCredits: "3379",
    limitCredits: "150000",
    remainingCredits: "146621",
    windowStart: "2026-12-08T12:57:39.000Z",
    resetsAt: "2026-12-15T12:57:39.000Z",
  },
];
const CURRENT = {
  workspaceId: "ws_1",
  planId: "go",
  role: "owner",
  workspaceName: "A fixture workspace",
};
const PREFLIGHT = {
  schemaVersion: 1,
  workspaceId: "ws_1",
  balanceUsd: "1.0000",
  codingPlan: { eligible: true, tier: "go", windows: WINDOWS },
  fundingCheck: "available",
};

interface Seen {
  method: string;
  url: string;
  authorization: string | undefined;
  userAgent: string | undefined;
}

/** A local server standing in for the account API; it records every request it was asked. */
async function fakeAccountApi(
  respond: (seen: Seen, reply: (status: number, body: unknown) => void) => void,
) {
  const seen: Seen[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    const entry: Seen = {
      method: request.method ?? "",
      url: request.url ?? "",
      authorization: request.headers.authorization,
      userAgent: request.headers["user-agent"],
    };
    seen.push(entry);
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "POST") request.resume();
    respond(entry, reply);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    seen,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function okApi() {
  return fakeAccountApi((_seen, reply) =>
    reply(200, _seen.url.endsWith("/workspaces/current") ? CURRENT : PREFLIGHT),
  );
}

function configFile(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    profiles: {
      prod: {
        controlKey: KEY,
        runtimeKey: "sk-amr-runtime-fixture",
        apiUrl: `${REAL_ORIGIN}/`,
        ...overrides,
      },
    },
  });
}

describe("OpenDesign config", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  async function writeConfig(contents: string) {
    const dir = await mkdtemp(join(tmpdir(), "opendesign-config-"));
    dirs.push(dir);
    const path = join(dir, "config.json");
    await writeFile(path, contents);
    return { dir, path };
  }
  async function readContents(contents: string) {
    return readOpenDesignConfig((await writeConfig(contents)).path);
  }

  it("is hidden when the file is missing, not JSON, or has no profile with a control key", async () => {
    const { dir } = await writeConfig(configFile());
    await expect(readOpenDesignConfig(join(dir, "missing.json"))).rejects.toBeInstanceOf(
      OpenDesignUnavailable,
    );
    for (const contents of [
      "{not json",
      JSON.stringify({ profiles: { prod: { apiUrl: REAL_ORIGIN } } }),
    ]) {
      const { path } = await writeConfig(contents);
      await expect(readOpenDesignConfig(path)).rejects.toBeInstanceOf(OpenDesignUnavailable);
    }
  });

  it("prefers profiles.prod, and skips a profile whose apiUrl is not trusted", async () => {
    const devFirst = JSON.stringify({
      profiles: {
        dev: { controlKey: "vela_ctrl_dev", apiUrl: "http://localhost:4000/" },
        prod: { controlKey: KEY, apiUrl: `${REAL_ORIGIN}/` },
      },
    });
    expect(await readContents(devFirst)).toEqual({ controlKey: KEY, apiUrl: REAL_ORIGIN });
    // Without prod, the first trusted profile is used.
    const noProd = JSON.stringify({
      profiles: {
        dev: { controlKey: "vela_ctrl_dev", apiUrl: "http://localhost:4000/" },
        staging: { controlKey: "vela_ctrl_staging", apiUrl: REAL_ORIGIN },
      },
    });
    expect((await readContents(noProd)).controlKey).toBe("vela_ctrl_staging");
    // Every profile untrusted: hidden, and no key is picked up from any of them.
    const allUntrusted = JSON.stringify({
      profiles: { a: { controlKey: "vela_ctrl_a", apiUrl: "https://evil.example/" } },
    });
    await expect(readContents(allUntrusted)).rejects.toBeInstanceOf(OpenDesignUnavailable);
  });

  it("accepts the account API host however the URL spells its dots", async () => {
    // The URL parser normalises %2E and the fullwidth dot to the same hostname. The request is
    // built from the constant origin, so these send the key to the one trusted host.
    for (const apiUrl of [
      "https://amr-api.open-design%2Eai/",
      "https://amr-api.open-design。ai/",
    ]) {
      const config = await readContents(configFile({ apiUrl }));
      expect(config.apiUrl).toBe(REAL_ORIGIN);
    }
  });

  it("refuses a config whose API URL names another host", async () => {
    for (const apiUrl of [
      "https://evil.example/",
      "https://amr-api.open-design.ai.evil.example/",
      "https://amr-api.open-design.ai@evil.example/",
      "http://amr-api.open-design.ai/",
      "https://amr-api.open-design.ai:8443/",
      "https://amr-api.open-design.ai./",
      // A Cyrillic "а" (U+0430) in place of the Latin one.
      "https://amr-api.open-des\u0430ign.ai/",
      "https://user:p@amr-api.open-design.ai/",
      "not a url",
    ]) {
      await expect(readContents(configFile({ apiUrl }))).rejects.toBeInstanceOf(
        OpenDesignUnavailable,
      );
    }
  });
});

describe("fetchOpenDesignQuota against a fake account API", () => {
  it("returns the plan and the two windows as credits and epoch reset times", async () => {
    const api = await okApi();
    try {
      const quota = await fetchOpenDesignQuota({ controlKey: KEY, apiUrl: api.origin });
      expect(quota.windows).toEqual([
        {
          durationSeconds: 18000,
          used: 3379,
          limit: 50000,
          remaining: 46621,
          resetsAt: Date.parse("2026-12-08T17:57:39.000Z"),
        },
        {
          durationSeconds: 604800,
          used: 3379,
          limit: 150000,
          remaining: 146621,
          resetsAt: Date.parse("2026-12-15T12:57:39.000Z"),
        },
      ]);
    } finally {
      await api.close();
    }
  });

  it("sends only GETs, with the key as a bearer, and a User-Agent", async () => {
    const api = await okApi();
    try {
      await fetchOpenDesignQuota({ controlKey: KEY, apiUrl: api.origin });
      expect(api.seen.map(({ method, url }) => [method, url])).toEqual([
        ["GET", "/api/v1/workspaces/current"],
        ["GET", WORKSPACE],
      ]);
      expect(api.seen.every(({ authorization }) => authorization === `Bearer ${KEY}`)).toBe(true);
      expect(
        api.seen.every(({ userAgent }) => typeof userAgent === "string" && userAgent.length > 0),
      ).toBe(true);
    } finally {
      await api.close();
    }
  });

  it("leaves out a window it cannot read, and shows one window per duration", async () => {
    const window = WINDOWS[0]!;
    // The card keeps the first window it sees for a duration, so an unreadable 5-hour window hides the later one.
    const windows = [{ ...window, usedCredits: "abc" }, { ...window, policyId: "a" }, WINDOWS[1]!];
    const api = await fakeAccountApi((seen, reply) =>
      reply(
        200,
        seen.url.endsWith("/workspaces/current")
          ? CURRENT
          : { ...PREFLIGHT, codingPlan: { ...PREFLIGHT.codingPlan, windows } },
      ),
    );
    try {
      const quota = await fetchOpenDesignQuota({ controlKey: KEY, apiUrl: api.origin });
      expect(quota.windows.map((entry) => entry.durationSeconds)).toEqual([604800]);
    } finally {
      await api.close();
    }
  });

  it.each([
    ["remaining credits", { remainingCredits: undefined }],
    ["reset time", { resetsAt: undefined }],
  ])("leaves out a card window with no %s, and keeps the other duration", async (_, gap) => {
    const windows = [{ ...WINDOWS[0]!, ...gap }, WINDOWS[1]!];
    const api = await fakeAccountApi((seen, reply) =>
      reply(
        200,
        seen.url.endsWith("/workspaces/current")
          ? CURRENT
          : { ...PREFLIGHT, codingPlan: { ...PREFLIGHT.codingPlan, windows } },
      ),
    );
    try {
      const quota = await fetchOpenDesignQuota({ controlKey: KEY, apiUrl: api.origin });
      expect(quota.windows.map((entry) => entry.durationSeconds)).toEqual([604800]);
    } finally {
      await api.close();
    }
  });

  it("fails on a non-2xx reply", async () => {
    const api = await fakeAccountApi((_seen, reply) => reply(503, { error: "down" }));
    try {
      await expect(fetchOpenDesignQuota({ controlKey: KEY, apiUrl: api.origin })).rejects.toThrow(
        /answered 503/,
      );
    } finally {
      await api.close();
    }
  });

  it("fails when the current-workspace reply has no workspace", async () => {
    const api = await fakeAccountApi((_seen, reply) => reply(200, { planId: "go" }));
    try {
      await expect(fetchOpenDesignQuota({ controlKey: KEY, apiUrl: api.origin })).rejects.toThrow(
        /no current workspace/,
      );
      // The key was sent to one path only, and never on to a billing read.
      expect(api.seen).toHaveLength(1);
    } finally {
      await api.close();
    }
  });
});

/** The daemon requests with a string URL; anything else is a test bug, not a request to serve. */
function requestedUrl(input: string | URL | Request): string {
  if (typeof input !== "string") throw new Error("The daemon must request with a string URL");
  return input;
}

describe("the real chain: config file, host check and request", () => {
  const homes: string[] = [];
  afterEach(async () => {
    await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
  });
  async function privateHome() {
    const home = await mkdtemp(join(tmpdir(), "opendesign-home-"));
    homes.push(home);
    await mkdir(join(home, ".amr"));
    return join(home, ".amr", "config.json");
  }

  it("reads a config file in a private home and sends the key only to the account API host", async () => {
    const configPath = await privateHome();
    await writeFile(configPath, configFile());

    // Only the network is replaced. The request is inspected for where it goes and what it carries.
    const requests: {
      url: string;
      method: string;
      headers: Record<string, string>;
      redirect: RequestInit["redirect"];
    }[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestedUrl(input);
      const headers = Object.fromEntries(
        Object.entries((init?.headers as Record<string, string> | undefined) ?? {}),
      );
      requests.push({ url, method: init?.method ?? "GET", headers, redirect: init?.redirect });
      const body = url.endsWith("/workspaces/current") ? CURRENT : PREFLIGHT;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    try {
      const config = await readOpenDesignConfig(configPath);
      const quota = await fetchOpenDesignQuota(config);
      expect(quota).toEqual({
        plan: "go",
        observedAt: expect.any(Number),
        windows: expect.any(Array),
        stale: false,
      });
      expect(quota.windows.map((window) => window.durationSeconds)).toEqual([18000, 604800]);
      expect(requests.map(({ method, url }) => [method, new URL(url).host])).toEqual([
        ["GET", "amr-api.open-design.ai"],
        ["GET", "amr-api.open-design.ai"],
      ]);
      expect(requests.every(({ headers }) => headers.Authorization === `Bearer ${KEY}`)).toBe(true);
      // A redirect is refused rather than followed, so no other host can receive the key.
      expect(requests.every(({ redirect }) => redirect === "error")).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("never reaches the network when the config names another host", async () => {
    const configPath = await privateHome();
    await writeFile(configPath, configFile({ apiUrl: "https://evil.example/" }));
    let fetched = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetched++;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    try {
      await expect(readOpenDesignConfig(configPath)).rejects.toBeInstanceOf(OpenDesignUnavailable);
      expect(fetched).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

it("times out a server that never answers, without logging the key", async () => {
  const api = await fakeAccountApi(() => {});
  const lines: string[] = [];
  const logger = { warn: (line: string) => lines.push(line) } as unknown as pino.Logger;
  const service = new OpenDesignQuotaService(logger, cacheIn(), fetchOpenDesignQuota, async () => ({
    controlKey: KEY,
    apiUrl: api.origin,
  }));
  try {
    const started = Date.now();
    expect(await service.read()).toEqual({ kind: "hidden" });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(lines).toEqual(["opendesign quota read failed (request failed)"]);
    expect(lines.join()).not.toContain(KEY);
  } finally {
    await api.close();
  }
});

it("refuses a body over the size cap", async () => {
  const api = await fakeAccountApi((_seen, reply) =>
    reply(200, { workspaceId: "ws_1", planId: "go", padding: "x".repeat(300_000) }),
  );
  try {
    await expect(fetchOpenDesignQuota({ controlKey: KEY, apiUrl: api.origin })).rejects.toThrow(
      /too large/,
    );
  } finally {
    await api.close();
  }
});

it("refuses a body that lies about its size: no content-length, over the cap", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.write(`{"pad":"${"x".repeat(200_000)}"`);
    setTimeout(() => response.end(`,"more":"${"y".repeat(200_000)}"}`), 30);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    await expect(
      fetchOpenDesignQuota({ controlKey: KEY, apiUrl: `http://127.0.0.1:${port}` }),
    ).rejects.toThrow(/too large/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("follows no redirect: the second server gets nothing and the log stays free of the key", async () => {
  const second = await fakeAccountApi((_seen, reply) => reply(200, {}));
  const first = createServer((_request, response) => {
    response.writeHead(302, { location: `${second.origin}/elsewhere` });
    response.end();
  });
  await new Promise<void>((resolve) => first.listen(0, "127.0.0.1", resolve));
  const firstPort = (first.address() as { port: number }).port;
  const lines: string[] = [];
  const logger = { warn: (line: string) => lines.push(line) } as unknown as pino.Logger;
  const service = new OpenDesignQuotaService(logger, cacheIn(), fetchOpenDesignQuota, async () => ({
    controlKey: KEY,
    apiUrl: `http://127.0.0.1:${firstPort}`,
  }));
  try {
    expect(await service.read()).toEqual({ kind: "hidden" });
    expect(second.seen.length).toBe(0);
    expect(lines).toEqual(["opendesign quota read failed (request failed)"]);
    expect(lines.join()).not.toContain(KEY);
  } finally {
    await new Promise<void>((resolve) => first.close(() => resolve()));
    await second.close();
  }
});

const realNow = Date.now.bind(Date);

describe("OpenDesignQuotaService", () => {
  const quiet: pino.Logger = {
    warn() {},
    info() {},
    error() {},
    debug() {},
  } as unknown as pino.Logger;

  it("answers hidden, without asking the network, when the config is missing", async () => {
    const asked: string[] = [];
    const service = new OpenDesignQuotaService(
      quiet,
      cacheIn(),
      async () => {
        asked.push("fetched");
        throw new Error("must not run");
      },
      async () => {
        throw new OpenDesignUnavailable("no config");
      },
    );
    expect(await service.read()).toEqual({ kind: "hidden" });
    expect(asked).toEqual([]);
  });

  it("never writes the key to the log, even when an error message carries it", async () => {
    const lines: unknown[] = [];
    const logger = { warn: (value: unknown) => lines.push(value) } as unknown as pino.Logger;
    const service = new OpenDesignQuotaService(
      logger,
      cacheIn(),
      async () => {
        throw new Error(`request failed with Authorization: Bearer ${KEY}`);
      },
      async () => ({ controlKey: KEY, apiUrl: REAL_ORIGIN }),
    );
    await service.read();
    expect(lines).toEqual(["opendesign quota read failed (request failed)"]);
  });

  it("hides the feature while the config is missing, and serves the account's stored reading when it returns", async () => {
    let present = true;
    let fails = false;
    const service = new OpenDesignQuotaService(
      { warn() {} } as unknown as pino.Logger,
      cacheIn(),
      async () => {
        if (fails) throw new Error("down");
        return { plan: "go", observedAt: 1, windows: [], stale: false };
      },
      async () => {
        if (!present) throw new OpenDesignUnavailable("no config");
        return { controlKey: KEY, apiUrl: REAL_ORIGIN };
      },
    );
    await service.read();
    present = false;
    expect(await service.read()).toEqual({ kind: "hidden" });
    present = true;
    fails = true;
    // The account came back: the reading stored for it answers, and the API is not asked.
    expect(await service.read()).toMatchObject({
      kind: "ready",
      quota: { plan: "go", stale: false },
    });
  });

  it("never serves one account's windows after the control key changes", async () => {
    let key = KEY;
    let fails = false;
    const service = new OpenDesignQuotaService(
      { warn() {} } as unknown as pino.Logger,
      cacheIn(),
      async () => {
        if (fails) throw new Error("down");
        return { plan: "go", observedAt: 1, windows: [], stale: false };
      },
      async () => ({ controlKey: key, apiUrl: REAL_ORIGIN }),
    );
    await service.read();
    key = "vela_ctrl_someone_else";
    fails = true;
    expect(await service.read()).toEqual({ kind: "hidden" });
  });

  const account = { controlKey: KEY, apiUrl: REAL_ORIGIN };
  const quotaOf = (plan: string) => ({ plan, observedAt: 1, windows: [], stale: false });

  it("answers a card's Refresh from the store under a minute old, and a plain read under five", async () => {
    let fetches = 0;
    const service = new OpenDesignQuotaService(
      quiet,
      cacheIn(),
      async () => {
        fetches++;
        return quotaOf("go");
      },
      async () => account,
    );
    let offset = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => realNow() + offset);
    try {
      await service.read();
      offset = 59_000;
      await service.read(true);
      await service.read(true);
      expect(fetches).toBe(1);
      offset = 61_000;
      await service.read(true);
      expect(fetches).toBe(2);
      // The modal opening is a plain read: it waits for the stored reading to be five minutes old.
      offset = 61_000 + 4 * 60_000;
      await service.read();
      expect(fetches).toBe(2);
      offset = 61_000 + 5 * 60_000;
      await service.read();
      expect(fetches).toBe(3);
    } finally {
      clock.mockRestore();
    }
  });

  it("answers from the store after a daemon restart, and keeps the control key out of the file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opendesign-restart-"));
    const first = new OpenDesignQuotaService(
      quiet,
      cacheIn(dir),
      async () => quotaOf("go"),
      async () => account,
    );
    expect(await first.read()).toEqual({ kind: "ready", quota: quotaOf("go") });
    await openCaches.pop()!.close();
    const restarted = new OpenDesignQuotaService(
      quiet,
      cacheIn(dir),
      async () => {
        throw new Error("a stored reading under five minutes old needs no call");
      },
      async () => account,
    );
    expect(await restarted.read()).toEqual({ kind: "ready", quota: quotaOf("go") });
    await openCaches.pop()!.close();
    const db = new Database(join(dir, "usage-cache.sqlite"), { readonly: true });
    const rows = db.query("SELECT * FROM usage_cache").all();
    db.close();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(KEY);
  });
});
