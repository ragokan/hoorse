import { afterEach, beforeEach, expect, test, vi } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { verifyClaudeCatalog } from "./catalog";
import { captureProblems, captureDiagnostics } from "../../runtime/fixtures/problems";
import type { Diagnostic } from "../../runtime/diagnostics";
import { memoryContext } from "../../runtime/fixtures/storage";

const catalogKey = Symbol.for("opencode-improved.claude-catalog.v1");
interface CatalogState {
  done: boolean;
  running?: Promise<void>;
  switched?: unknown;
  observation?: string;
  cancelled?: number;
}
const processState = () => Reflect.get(globalThis, catalogKey) as CatalogState;
// The check is process-wide: every test starts and ends without one.
beforeEach(() => Reflect.deleteProperty(globalThis, catalogKey));
afterEach(() => Reflect.deleteProperty(globalThis, catalogKey));

test("native failed Claude probes retain uncertainty and observe recovery without retrying the connection", async () => {
  const problems = captureProblems();
  const diagnostics = captureDiagnostics();
  const data = new Map<string, unknown>();
  let healthy = false;
  let reads = 0;
  let switches = 0;
  const ctx = {
    ...memoryContext(data),
    model: {
      list: async () => {
        reads++;
        return {
          data: healthy
            ? [{ providerID: "claude-agent", id: "fixture", limit: { context: 1_000_000 } }]
            : [],
        };
      },
    },
    integration: {
      connection: { active: async () => ({ type: "credential", id: "fixture" }) },
      get: async () => ({
        data: {
          connections: [
            {
              type: "credential",
              id: "fixture",
              ...(!healthy ? { status: { message: "SENTINEL_NATIVE_PROBE" } } : {}),
            },
          ],
        },
      }),
      connect: {
        external: async () => {
          switches++;
        },
      },
    },
  } as unknown as Plugin.Context;
  const check = async () => {
    verifyClaudeCatalog(ctx, new AbortController().signal, { diagnostic: () => {} });
    await processState().running;
  };
  await check();
  expect(problems().map((entry) => entry.code)).toEqual(["claude.catalog"]);
  await check();
  healthy = true;
  const before = reads;
  await check();
  expect(reads).toBeGreaterThan(before);
  expect(
    diagnostics().map(({ state, attempts, reason }) => ({
      state,
      attempts,
      reason,
    })),
  ).toEqual([
    { state: "failed", attempts: 1, reason: "native_probe_failed" },
    { state: "recovered", attempts: 2, reason: "native_probe_failed" },
  ]);
  expect(switches).toBe(0);
  expect(JSON.stringify([...data])).not.toContain("SENTINEL_NATIVE_PROBE");
});

test("a list that fills while the check waits for the first native probe is recorded without a switch", async () => {
  const data = new Map<string, unknown>();
  let reads = 0;
  let switches = 0;
  const ctx = {
    ...memoryContext(data),
    model: {
      list: async () => ({
        data:
          ++reads === 1
            ? []
            : [
                { providerID: "claude-agent", id: "old", limit: { context: 1_000_000 } },
                { providerID: "claude-agent", id: "new", limit: { context: 200_000 } },
              ],
      }),
    },
    integration: {
      connection: { active: async () => ({ type: "credential", id: "fixture" }) },
      get: async () => ({ data: { connections: [{ type: "credential", id: "fixture" }] } }),
      connect: {
        external: async () => {
          switches++;
        },
      },
    },
  } as unknown as Plugin.Context;
  await verifyClaudeCatalog(ctx, new AbortController().signal, { diagnostic: () => {} });
  // No window value says "not learned" (a model's real window can be 200k or 1M), so a list that
  // appeared on its own is the probe's: native learns the rest after the next chat.
  expect(switches).toBe(0);
  expect(data.get("claude.catalog.v1")).toBe(
    JSON.stringify([
      ["new", 200_000],
      ["old", 1_000_000],
    ]),
  );
});

test("Claude catalog failures are retained once with a safe reason and recover with the failed-attempt count", async () => {
  const problems = captureProblems();
  const retained = captureDiagnostics();
  const data = new Map<string, unknown>([
    ["claude.catalog.v1", JSON.stringify([["fixture", 1_000_000]])],
  ]);
  const diagnostics: Diagnostic[] = [];
  let calls = 0;
  const ctx = {
    ...memoryContext(data),
    model: {
      list: async () => {
        if (++calls <= 3)
          throw Object.assign(new Error("SENTINEL_CATALOG_SECRET"), { code: "EACCES" });
        return {
          data: [{ providerID: "claude-agent", id: "fixture", limit: { context: 1_000_000 } }],
        };
      },
    },
  } as unknown as Plugin.Context;
  const raw = vi.spyOn(console, "error").mockImplementation(() => {});
  const check = async () => {
    verifyClaudeCatalog(ctx, new AbortController().signal, {
      diagnostic: (entry) => {
        diagnostics.push(entry);
      },
    });
    await processState().running;
  };
  try {
    for (let attempt = 0; attempt < 3; attempt++) await check();
    expect(problems()).toMatchObject([
      { code: "claude.catalog", message: expect.stringContaining("stage=catalog, reason=EACCES") },
    ]);
    expect(problems().length).toBe(1);
    await check();
    expect(retained().map(({ state, attempts }) => ({ state, attempts }))).toEqual([
      { state: "failed", attempts: 1 },
      { state: "recovered", attempts: 3 },
    ]);
    expect(diagnostics.map((entry) => entry.state)).toEqual(["failed", "recovered"]);
    expect(raw).not.toHaveBeenCalled();
    expect(JSON.stringify([...data, problems(), retained()])).not.toContain(
      "SENTINEL_CATALOG_SECRET",
    );
  } finally {
    raw.mockRestore();
  }
});

test("a verification aborted before its mutation neither switches the connection nor records the catalog", async () => {
  const data = new Map<string, unknown>();
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const mutations: string[] = [];
  const ctx = {
    storage: {
      get: async (name: string) => structuredClone(data.get(name)),
      set: async (name: string, value: unknown) => {
        mutations.push(`storage:${name}`);
        data.set(name, structuredClone(value));
      },
    },
    model: {
      // A saved list that no probe through cc-proxy produced: the check must switch.
      list: async () => ({
        data: [{ providerID: "claude-agent", id: "fixture", limit: { context: 200_000 } }],
      }),
    },
    integration: {
      connection: {
        active: async () => {
          entered.resolve();
          await gate.promise;
          return { type: "credential", id: "fixture" };
        },
      },
      get: async () => ({ data: { connections: [{ type: "credential", id: "fixture" }] } }),
      connect: {
        external: async () => {
          mutations.push("connect");
        },
      },
    },
    credential: {
      activate: async () => {
        mutations.push("activate");
      },
    },
  } as unknown as Plugin.Context;
  const controller = new AbortController();
  verifyClaudeCatalog(ctx, controller.signal, { diagnostic: () => {} });
  const running = processState().running;
  await entered.promise;
  // The Location closes while the check is between reading the connection and switching it.
  controller.abort();
  gate.resolve();
  await running;
  expect(mutations).toEqual([]);
});

// Two Locations share one process-wide check. `gate` holds the first model read of the Location
// that owns it, so the other can join while that check is still running.
function location(options: { gate?: Promise<void>; entered?: () => void; probeFails?: boolean }) {
  const mutations: string[] = [];
  let reads = 0;
  let switched = false;
  const ctx = {
    storage: { get: async () => undefined, set: async () => {} },
    model: {
      list: async () => {
        if (++reads === 1) {
          options.entered?.();
          await options.gate;
        }
        // A saved list no probe through cc-proxy produced: the check switches, then sees a new one.
        const context = switched ? 1_000_000 : 200_000;
        return {
          data: options.probeFails
            ? []
            : [{ providerID: "claude-agent", id: "fixture", limit: { context } }],
        };
      },
    },
    integration: {
      connection: { active: async () => ({ type: "credential", id: "fixture" }) },
      get: async () => ({
        data: {
          connections: [
            {
              type: "credential",
              id: "fixture",
              ...(options.probeFails ? { status: { message: "probe failed" } } : {}),
            },
          ],
        },
      }),
      connect: {
        external: async () => {
          mutations.push("connect");
          switched = true;
        },
      },
    },
    credential: { activate: async () => mutations.push("activate") },
  } as unknown as Plugin.Context;
  return { ctx, mutations, reads: () => reads };
}

test("a Location that joined a running verification takes it over when the owner is cancelled", async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const owner = location({ gate: gate.promise, entered: entered.resolve });
  const joined = location({});
  const first = new AbortController();
  const second = new AbortController();
  const running = verifyClaudeCatalog(owner.ctx, first.signal, { diagnostic: () => {} });
  await entered.promise;
  const waiting = verifyClaudeCatalog(joined.ctx, second.signal, { diagnostic: () => {} });
  // The owning Location closes before it switched anything.
  first.abort();
  gate.resolve();
  await Promise.all([running, waiting]);
  expect(owner.mutations).toEqual([]);
  // The Location still open has its check, instead of neither being done nor running.
  expect(joined.mutations).toEqual(["connect"]);
  expect(processState().done).toBe(true);
});

test("a joined Location does not repeat a check the owner completed, whatever its outcome", async () => {
  for (const probeFails of [false, true]) {
    Reflect.deleteProperty(globalThis, catalogKey);
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const owner = location({ gate: gate.promise, entered: entered.resolve, probeFails });
    const joined = location({ probeFails });
    const running = verifyClaudeCatalog(owner.ctx, new AbortController().signal, {
      diagnostic: () => {},
    });
    await entered.promise;
    const waiting = verifyClaudeCatalog(joined.ctx, new AbortController().signal, {
      diagnostic: () => {},
    });
    gate.resolve();
    await Promise.all([running, waiting]);
    expect({ probeFails, reads: joined.reads(), mutations: joined.mutations }).toEqual({
      probeFails,
      reads: 0,
      mutations: [],
    });
  }
});

test("a joined Location that closes stops waiting at once and never starts a check", async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const owner = location({ gate: gate.promise, entered: entered.resolve });
  const joined = location({});
  const second = new AbortController();
  try {
    const running = verifyClaudeCatalog(owner.ctx, new AbortController().signal, {
      diagnostic: () => {},
    });
    await entered.promise;
    const waiting = verifyClaudeCatalog(joined.ctx, second.signal, { diagnostic: () => {} });
    second.abort();
    // The owner is still held at its gate: the closing Location does not wait for it.
    await waiting;
    expect(joined.reads()).toBe(0);
    gate.resolve();
    await running;
    expect(joined.mutations).toEqual([]);
  } finally {
    gate.resolve();
  }
});

// Locations of one OpenCode process share its native connection and model list, and one plugin
// storage: the native side lives here, every Location's context is a view of it.
function sharedNative(options: {
  spare: boolean;
  /** Holds the first switch after it started, until released. */
  gate?: Promise<void>;
  entered?: () => void;
  /** The first switch fails after its gate. */
  failFirst?: boolean;
  /** The probe through cc-proxy finishes only when this is called. */
  slowProbe?: boolean;
  /** Model-list reads that fail once a switch has started. */
  listFailures?: number;
  /** The first write of the verified catalog fails. */
  failStorageOnce?: boolean;
}) {
  const native = { started: 0, context: 200_000, listFailures: options.listFailures ?? 0 };
  let storageFailed = !options.failStorageOnce;
  const data = new Map<string, unknown>();
  // Every switch changes the list the probe learns, so a repeated switch is also observable.
  const finish = () => {
    native.context = 1_000_000 + native.started;
  };
  async function switchConnection() {
    const attempt = ++native.started;
    if (attempt === 1) options.entered?.();
    if (attempt === 1) await options.gate;
    if (attempt === 1 && options.failFirst) throw new Error("native switch failed");
    if (!options.slowProbe) finish();
  }
  const view = () =>
    ({
      storage: {
        get: async (name: string) => structuredClone(data.get(name)),
        set: async (name: string, value: unknown) => {
          if (name === "claude.catalog.v1" && !storageFailed) {
            storageFailed = true;
            throw new Error("transient storage failure");
          }
          data.set(name, structuredClone(value));
        },
      },
      model: {
        list: async () => {
          if (native.started > 0 && native.listFailures > 0) {
            native.listFailures--;
            throw new Error("transient model list failure");
          }
          return {
            data: [
              { providerID: "claude-agent", id: "fixture", limit: { context: native.context } },
            ],
          };
        },
      },
      integration: {
        connection: { active: async () => ({ type: "credential", id: "one" }) },
        get: async () => ({
          data: {
            connections: [
              { type: "credential", id: "one" },
              ...(options.spare ? [{ type: "credential", method: "external", id: "two" }] : []),
            ],
          },
        }),
        connect: { external: switchConnection },
      },
      credential: { activate: switchConnection },
    }) as unknown as Plugin.Context;
  return { native, view, finish };
}

test.each([false, true])(
  "an owner that closes mid-switch leaves exactly one switch for the Location that takes over (spare connection: %p)",
  async (spare) => {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const shared = sharedNative({ spare, gate: gate.promise, entered: entered.resolve });
    const first = new AbortController();
    try {
      const owner = verifyClaudeCatalog(shared.view(), first.signal, { diagnostic: () => {} });
      await entered.promise;
      const joined = verifyClaudeCatalog(shared.view(), new AbortController().signal, {
        diagnostic: () => {},
      });
      // The Location closes with its switch started and no outcome recorded.
      first.abort();
      gate.resolve();
      await Promise.all([owner, joined]);
      expect(shared.native.started).toBe(1);
      expect(processState().done).toBe(true);
    } finally {
      gate.resolve();
    }
  },
);

test("an owner that closes after its switch finished, before the probe did, is not switched again", async () => {
  const shared = sharedNative({ spare: false, slowProbe: true });
  const first = new AbortController();
  const owner = verifyClaudeCatalog(shared.view(), first.signal, { diagnostic: () => {} });
  for (let wait = 0; shared.native.started === 0 && wait < 200; wait++) await Bun.sleep(5);
  const joined = verifyClaudeCatalog(shared.view(), new AbortController().signal, {
    diagnostic: () => {},
  });
  // The owner is now waiting for the native probe to learn the models.
  await Bun.sleep(50);
  first.abort();
  await owner;
  // The successor observes the switch already made, and the probe finishing, instead of redoing it.
  setTimeout(shared.finish, 100);
  await joined;
  expect(shared.native.started).toBe(1);
  expect(processState().done).toBe(true);
});

test("a switch that failed is not remembered: the Location that takes over tries it once more", async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const shared = sharedNative({
    spare: false,
    gate: gate.promise,
    entered: entered.resolve,
    failFirst: true,
  });
  const first = new AbortController();
  try {
    const owner = verifyClaudeCatalog(shared.view(), first.signal, { diagnostic: () => {} });
    await entered.promise;
    const joined = verifyClaudeCatalog(shared.view(), new AbortController().signal, {
      diagnostic: () => {},
    });
    first.abort();
    gate.resolve();
    await Promise.all([owner, joined]);
    expect(shared.native.started).toBe(2);
    expect(processState().done).toBe(true);
  } finally {
    gate.resolve();
  }
});

const verifyOnce = (ctx: Plugin.Context) =>
  verifyClaudeCatalog(ctx, new AbortController().signal, { diagnostic: () => {} });

test.each([
  ["a transient model-list error", { listFailures: 1 }],
  ["a failed write of the verified catalog", { failStorageOnce: true }],
] as const)(
  "after a successful switch, %s is retried by observing the probe, never by switching again",
  async (_, failure) => {
    const shared = sharedNative({ spare: false, ...failure });
    // The check fails after the switch...
    await verifyOnce(shared.view());
    expect(shared.native.started).toBe(1);
    expect(processState().done).toBe(false);
    // ...and the next Location observes the probe that switch started.
    await verifyOnce(shared.view());
    expect(shared.native.started).toBe(1);
    expect(processState().done).toBe(true);
  },
);

test("a model list that keeps failing after the switch gives up as unverified, still without a second switch", async () => {
  const shared = sharedNative({ spare: false, listFailures: Number.POSITIVE_INFINITY });
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(processState()?.observation).toBeUndefined();
    await verifyOnce(shared.view());
  }
  // Enough failed observations: an unverified outcome is recorded and the switch is forgotten,
  // so the state cannot hold a Location in "observe" forever.
  expect(processState().observation).toBe("catalog_unverified");
  expect(processState().switched).toBeUndefined();
  expect(shared.native.started).toBe(1);
  // Later checks are read-only observations: once the list reads again, it is verified.
  shared.native.listFailures = 0;
  await verifyOnce(shared.view());
  expect(shared.native.started).toBe(1);
  expect(processState().done).toBe(true);
});

// A saved list that stays empty and a connection OpenCode never marked as failed: the check can
// only wait for the probe to fill the list, and the deadline decides when it gives up.
function silentProbe(onRead: () => void | Promise<void>) {
  const data = new Map<string, unknown>();
  const ctx = {
    ...memoryContext(data),
    model: {
      list: async () => {
        await onRead();
        return { data: [] };
      },
    },
    integration: {
      connection: { active: async () => ({ type: "credential", id: "fixture" }) },
      get: async () => ({ data: { connections: [{ type: "credential", id: "fixture" }] } }),
    },
  } as unknown as Plugin.Context;
  return ctx;
}

test("an empty saved list is re-read every 250 ms until the one-minute deadline, then unverified", async () => {
  const problems = captureProblems();
  let reads = 0;
  const ctx = silentProbe(() => {
    reads++;
  });
  // Each clock read moves a minute-sized step, so the deadline passes within a few polls.
  const real = Date.now();
  let offset = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => real + (offset += 20_000));
  const started = performance.now();
  try {
    await verifyClaudeCatalog(ctx, new AbortController().signal, { diagnostic: () => {} });
  } finally {
    clock.mockRestore();
  }
  const waited = performance.now() - started;
  // The initial read, then at least one poll of the wait, each after the first paced by 250 ms.
  expect(reads).toBeGreaterThanOrEqual(3);
  expect(reads).toBeLessThanOrEqual(6);
  expect(waited).toBeGreaterThanOrEqual(240 * (reads - 2));
  expect(waited).toBeLessThan(3000);
  expect(problems()).toMatchObject([
    { code: "claude.catalog", message: expect.stringContaining("reason=catalog_unverified") },
  ]);
});

test("aborting the wait for the probe ends it at once, after joining a read already in flight", async () => {
  const problems = captureProblems();
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let reads = 0;
  const ctx = silentProbe(async () => {
    // The first read finishes at once; the second is held until released.
    if (++reads === 2) {
      entered.resolve();
      await gate.promise;
    }
  });
  const controller = new AbortController();
  try {
    const running = verifyClaudeCatalog(ctx, controller.signal, { diagnostic: () => {} });
    await entered.promise;
    controller.abort();
    let settled = false;
    void running.finally(() => {
      settled = true;
    });
    await Bun.sleep(50);
    // The held read is joined: the check has not stopped while it is still running.
    expect(settled).toBe(false);
    gate.resolve();
    await running;
    expect(reads).toBe(2);
    expect(problems()).toEqual([]);
    expect(processState().cancelled).toBe(1);
  } finally {
    gate.resolve();
  }
});
