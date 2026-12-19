import { afterEach, expect, test } from "bun:test";
import { CcProxyQuotaSchema } from "#aot/src/accounts/claude/ccproxy.schema.js";
import type { Plugin, Rpc } from "@opencode/plugin";
import type { RpcRegistration } from "@opencode/plugin/promise/rpc";
import { fakePool as ccProxyPool } from "cc-proxy/testing";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { standIn } from "../../../test-utils/stand-in";
import { createCcProxyRpc, type ProxyPoolSource } from "./proxy-rpc";
import {
  followRemotePlacement,
  followRemotePool,
  followRemoteStatus,
  remotePlacement,
} from "./remote";

type Pool = NonNullable<ReturnType<ProxyPoolSource["active"]>>;
type PoolEvent = Parameters<Parameters<Pool["subscribe"]>[0]>[0];

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for("opencode-improved.cc-proxy.events.v1")
  ];
});

const quota: ReturnType<Pool["quota"]> = {
  at: "2026-12-04T00:00:00.000Z",
  accounts: [
    {
      id: "a1",
      label: "One",
      email: null,
      plan: null,
      accountUuid: null,
      enabled: true,
      state: "ok",
      reason: null,
      eligible: true,
      windows: [],
      cooldowns: [],
      activeSessions: 0,
    },
  ],
  pool: { accounts: 1, eligible: 1, activeSessions: 0, nextResetAt: null },
};
function fakePool() {
  const listeners = new Set<(event: PoolEvent) => void>();
  const pool = {
    checks: [] as string[],
    quota: () => quota,
    async check(id: string) {
      pool.checks.push(id);
      return { accountId: id, ok: true, steps: [], account: null };
    },
    subscribe(listener: (event: PoolEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (event: PoolEvent) => listeners.forEach((listener) => listener(event)),
    listeners,
  };
  return pool;
}
function source(initial: Pool | "off" | "failed") {
  let current = initial;
  const observers = new Set<() => void>();
  return {
    active: () => (typeof current === "string" ? undefined : current),
    ready: async () => current,
    observe(listener: () => void) {
      observers.add(listener);
      return () => observers.delete(listener);
    },
    set(next: Pool | "off" | "failed") {
      current = next;
      observers.forEach((listener) => listener());
    },
  } satisfies ProxyPoolSource & { set(next: Pool | "off" | "failed"): void };
}
const ctx = (options: Plugin.Context["options"] = { ccProxyRoot: "/private/cc" }) => ({
  options,
});
const call = standIn<
  Parameters<ReturnType<typeof createCcProxyRpc>["handlers"]["ccproxy.quota.get"]>[1]
>({
  signal: new AbortController().signal,
  error: (type: string, message: string, data: unknown) => ({ failed: { type, message, data } }),
});
function registration() {
  const emitted: unknown[] = [];
  return {
    emitted,
    registration: {
      dispose: async () => {},
      events: {
        emit: async (name: string, data: unknown) => {
          emitted.push([name, data]);
        },
      },
    } satisfies RpcRegistration<Rpc.PortableDefinition>,
  };
}

test("quota and Check answer from the in-process pool", async () => {
  const pool = fakePool();
  const rpc = createCcProxyRpc(ctx(), source(pool));
  expect(await rpc.handlers["ccproxy.quota.get"]({}, call)).toEqual(quota);
  expect(await rpc.handlers["ccproxy.accounts.check"]({ accountID: "a1" }, call)).toEqual({
    accountId: "a1",
    ok: true,
    steps: [],
    account: null,
  });
  expect(await rpc.handlers["ccproxy.accounts.check"]({ accountID: "nope" }, call)).toEqual({
    failed: {
      type: "ccproxy.unavailable",
      message: "Unknown cc-proxy account",
      data: { code: "not_found" },
    },
  });
  expect(pool.checks).toEqual(["a1"]);
});

test("a pool in another process is read again before each answer, and one that cannot be is unavailable", async () => {
  let reads = 0;
  let up = true;
  const external = {
    ...fakePool(),
    async refresh() {
      reads++;
      if (!up) throw new Error("the pool host did not answer");
    },
  };
  const rpc = createCcProxyRpc(ctx(), source(external));
  expect(await rpc.handlers["ccproxy.quota.get"]({}, call)).toEqual(quota);
  expect(await rpc.handlers["ccproxy.accounts.check"]({ accountID: "a1" }, call)).toMatchObject({
    accountId: "a1",
  });
  expect(reads).toBe(2);
  up = false;
  expect(await rpc.handlers["ccproxy.quota.get"]({}, call)).toMatchObject({
    failed: { data: { code: "unavailable" } },
  });
  expect(await rpc.handlers["ccproxy.accounts.check"]({ accountID: "a1" }, call)).toMatchObject({
    failed: { data: { code: "unavailable" } },
  });
});

test("a host without cc-proxy, and a proxy that is not running, are told apart", async () => {
  const off = createCcProxyRpc(ctx({}), source(fakePool()));
  expect(await off.handlers["ccproxy.quota.get"]({}, call)).toMatchObject({
    failed: { data: { code: "not_configured" } },
  });
  for (const state of ["off", "failed"] as const) {
    const down = createCcProxyRpc(ctx(), source(state));
    expect(await down.handlers["ccproxy.quota.get"]({}, call)).toMatchObject({
      failed: { message: "cc-proxy is unavailable on this host", data: { code: "unavailable" } },
    });
    expect(await down.handlers["ccproxy.accounts.check"]({ accountID: "a1" }, call)).toMatchObject({
      failed: { data: { code: "unavailable" } },
    });
  }
});

test("on a remote pool host, each read asks the pool host instead of the in-process pool", async () => {
  const reads: string[] = [];
  const remote = fakePool();
  const rpc = createCcProxyRpc(ctx(), {
    ...source("off"),
    remote(root) {
      reads.push(root);
      return Promise.resolve(remote);
    },
  });
  expect(await rpc.handlers["ccproxy.quota.get"]({}, call)).toEqual(quota);
  expect(await rpc.handlers["ccproxy.accounts.check"]({ accountID: "a1" }, call)).toMatchObject({
    accountId: "a1",
    ok: true,
  });
  expect(reads).toEqual(["/private/cc", "/private/cc"]);
  const down = createCcProxyRpc(ctx(), {
    ...source(fakePool()),
    remote: () => Promise.resolve("failed" as const),
  });
  expect(await down.handlers["ccproxy.quota.get"]({}, call)).toMatchObject({
    failed: { data: { code: "unavailable" } },
  });
});

test("the owned source reads a real pool host's client listener", async () => {
  const pool = ccProxyPool({ accounts: 2 });
  const listener = await pool.client({ exposeLabels: true });
  const root = mkdtempSync(join(tmpdir(), "oi-remote-rpc-"));
  try {
    mkdirSync(join(root, "secrets"), { mode: 0o700 });
    writeFileSync(join(root, "secrets/pool-key"), listener.key, { mode: 0o600 });
    writeFileSync(join(root, "config.json"), JSON.stringify({ remotePool: { url: listener.url } }));
    const rpc = createCcProxyRpc(ctx({ ccProxyRoot: root }));
    const read = CcProxyQuotaSchema.assert(await rpc.handlers["ccproxy.quota.get"]({}, call));
    expect(read.accounts.map((account) => [account.label, account.email])).toEqual([
      ["a", null],
      ["b", null],
    ]);
    const id = read.accounts[0].id;
    expect(await rpc.handlers["ccproxy.accounts.check"]({ accountID: id }, call)).toMatchObject({
      accountId: id,
      ok: true,
    });
    await listener.cleanup();
    expect(await rpc.handlers["ccproxy.quota.get"]({}, call)).toMatchObject({
      failed: { data: { code: "unavailable" } },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
    await pool.cleanup();
  }
});

test("on a remote pool host, one registration relays each status change until the last closes", async () => {
  const follows: string[] = [];
  let changed: (() => void) | undefined;
  let stops = 0;
  const pools: ProxyPoolSource = {
    ...source("off"),
    followRemote(root, onChange) {
      follows.push(root);
      changed = onChange;
      return () => stops++;
    },
  };
  const a = createCcProxyRpc(ctx(), pools);
  const b = createCcProxyRpc(ctx(), pools);
  const ra = registration();
  const rb = registration();
  a.onRegistered(ra.registration);
  b.onRegistered(rb.registration);
  // One follower for the process, however many Locations register.
  expect(follows).toEqual(["/private/cc"]);
  changed!();
  expect(ra.emitted).toEqual([["ccproxy.event", { type: "quota", at: expect.any(Number) }]]);
  expect(rb.emitted).toEqual([]);
  a.close();
  changed!();
  expect(rb.emitted).toHaveLength(1);
  expect(stops).toBe(0);
  b.close();
  expect(stops).toBe(1);
  // A Location that registers later follows again.
  b.onRegistered(rb.registration);
  expect(follows).toHaveLength(2);
  b.close();
  expect(stops).toBe(2);
});

test("a host with its own pool follows no pool host", () => {
  let asked = 0;
  const rpc = createCcProxyRpc(ctx(), {
    ...source(fakePool()),
    followRemote: () => void asked++,
  });
  const r = registration();
  rpc.onRegistered(r.registration);
  // Asked once; the answer stays until the last registration closes.
  rpc.onRegistered(registration().registration);
  expect(asked).toBe(1);
  rpc.close();
});

test("following a pool host reports a status change, an outage and the return, not its clock", async () => {
  const at = () => new Date().toISOString();
  const replies: Array<() => { at: string; accounts: string[] }> = [
    () => ({ at: at(), accounts: ["ok"] }),
    () => ({ at: at(), accounts: ["ok"] }),
    () => ({ at: at(), accounts: ["limited"] }),
    () => {
      throw new Error("unreachable");
    },
    () => {
      throw new Error("unreachable");
    },
    () => ({ at: at(), accounts: ["limited"] }),
  ];
  let reads = 0;
  let changes = 0;
  const stop = followRemoteStatus({
    read: async () => replies[Math.min(reads++, replies.length - 1)](),
    changed: () => changes++,
    intervalMs: 5,
  });
  try {
    while (reads < replies.length + 1) await Bun.sleep(5);
  } finally {
    stop();
  }
  // ok → limited, limited → unavailable, unavailable → limited.
  expect(changes).toBe(3);
});

test("remote placement ignores window ticks but fires on placement, an outage and the return", async () => {
  const at = () => new Date().toISOString();
  type Status = Parameters<typeof remotePlacement>[0];
  const status = (
    utilization: number,
    state: Status["accounts"][number]["state"],
    eligible: boolean,
    spentUntil: string | null,
  ): Status => ({
    at: at(),
    accounts: [
      {
        id: "a",
        label: "Account 1",
        enabled: true,
        state,
        eligible,
        windows: [
          {
            key: "5h",
            utilization,
            resetAt: null,
            status: null,
            observedAt: at(),
            source: "header",
            fresh: true,
            threshold: 0.9,
          },
        ],
      },
    ],
    spentUntil,
  });
  const replies: Array<() => Status> = [
    () => status(0.1, "ok", true, null),
    // A window tick alone is not a placement change.
    () => status(0.9, "ok", true, null),
    () => status(0.9, "limited", false, at()),
    () => {
      throw new Error("unreachable");
    },
    () => status(0.9, "limited", false, at()),
  ];
  expect(remotePlacement(replies[1]())).toEqual(remotePlacement(replies[0]()));
  expect(remotePlacement(replies[2]())).not.toEqual(remotePlacement(replies[0]()));
  let reads = 0;
  let changes = 0;
  const stop = followRemoteStatus({
    read: async () => ({
      at: "",
      ...remotePlacement(replies[Math.min(reads++, replies.length - 1)]()),
    }),
    changed: () => changes++,
    intervalMs: 5,
  });
  try {
    while (reads < replies.length + 1) await Bun.sleep(5);
  } finally {
    stop();
  }
  // ok → spent, spent → unavailable, unavailable → spent. The tick fired nothing.
  expect(changes).toBe(3);
});

test("the owned follower reads a real pool host's client listener and sees it go away", async () => {
  const pool = ccProxyPool({ accounts: 1 });
  const listener = await pool.client({ exposeLabels: true });
  const root = mkdtempSync(join(tmpdir(), "oi-remote-follow-"));
  let changes = 0;
  let stop: (() => void) | undefined;
  try {
    mkdirSync(join(root, "secrets"), { mode: 0o700 });
    writeFileSync(join(root, "secrets/pool-key"), listener.key, { mode: 0o600 });
    stop = followRemotePool(root, { url: listener.url }, () => changes++, 10);
    await Bun.sleep(60);
    expect(changes).toBe(0);
    await listener.cleanup();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (changes > 0) break;
      await Bun.sleep(10);
    }
    expect(changes).toBe(1);
  } finally {
    stop?.();
    rmSync(root, { recursive: true, force: true });
    await pool.cleanup();
  }
});

test("following a real pool host's placement ignores window ticks and fires on disable, auth rejection, an outage and the return", async () => {
  const pool = ccProxyPool({ accounts: 2 });
  // Polling every 10 ms would exhaust the listener's default 30 requests/minute budget and read as an outage.
  const listener = await pool.client({ exposeLabels: true, requestsPerMinute: 1200 });
  const root = mkdtempSync(join(tmpdir(), "oi-remote-placement-"));
  const keyPath = join(root, "secrets/pool-key");
  const awayPath = join(root, "secrets/pool-key.away");
  let changes = 0;
  let stop: (() => void) | undefined;
  async function settled(expected: number) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (changes >= expected) break;
      await Bun.sleep(10);
    }
    // Let any further poll land before counting, so a second firing cannot hide.
    await Bun.sleep(60);
    expect(changes).toBe(expected);
  }
  try {
    mkdirSync(join(root, "secrets"), { mode: 0o700 });
    writeFileSync(keyPath, listener.key, { mode: 0o600 });
    stop = followRemotePlacement(root, { url: listener.url }, () => changes++, 10);
    await Bun.sleep(80);
    expect(changes).toBe(0);
    // A window utilization tick that stays eligible is not a placement change.
    const at = Date.now();
    pool.state.putWindow(pool.identities.get("a")!.accountUuid, {
      key: "5h",
      utilization: 0.5,
      resetAt: at + 3_600_000,
      status: "allowed",
      observedAt: at,
      source: "header",
    });
    await Bun.sleep(80);
    expect(changes).toBe(0);
    pool.store.update((config) => {
      config.accounts.find((account) => account.id === "a")!.enabled = false;
    });
    await settled(1);
    pool.state.setCooldown({
      accountId: "b",
      kind: "auth_rejected",
      until: null,
      reason: "synthetic auth rejection",
      since: Date.now(),
    });
    await settled(2);
    // Taking the pool key away fails every read; restoring it brings the host back.
    renameSync(keyPath, awayPath);
    await settled(3);
    renameSync(awayPath, keyPath);
    await settled(4);
  } finally {
    stop?.();
    rmSync(root, { recursive: true, force: true });
    await pool.cleanup();
  }
});

test("one registration relays each pool event, follows a restarted pool and hands over on close", async () => {
  const first = fakePool();
  const pools = source("failed");
  const a = createCcProxyRpc(ctx(), pools);
  const b = createCcProxyRpc(ctx(), pools);
  const ra = registration();
  const rb = registration();
  a.onRegistered(ra.registration);
  b.onRegistered(rb.registration);
  const started = ["ccproxy.event", { type: "quota", at: expect.any(Number) }];
  pools.set(first);
  // The new pool is news: one quota event, then its own events.
  expect(ra.emitted).toEqual([started]);
  const event = { type: "account", accountId: "a1", state: "ok", reason: "", at: 1 } as PoolEvent;
  first.emit(event);
  expect(ra.emitted).toEqual([started, ["ccproxy.event", event]]);
  expect(rb.emitted).toEqual([]);

  // A retried activation replaces the pool: the old one is released, the new one relayed.
  const second = fakePool();
  pools.set(second);
  expect(first.listeners.size).toBe(0);
  expect(ra.emitted).toHaveLength(3);
  a.close();
  second.emit(event);
  expect(ra.emitted).toHaveLength(3);
  expect(rb.emitted).toEqual([["ccproxy.event", event]]);

  b.close();
  expect(second.listeners.size).toBe(0);
});

test("a pool already running when the first Location registers sends one quota event", () => {
  const rpc = createCcProxyRpc(ctx(), source(fakePool()));
  const r = registration();
  rpc.onRegistered(r.registration);
  expect(r.emitted).toEqual([["ccproxy.event", { type: "quota", at: expect.any(Number) }]]);
  rpc.close();
});
