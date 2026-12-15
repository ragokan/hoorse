// Reconnects that follow the app and the device (hosts/app-state.ts): what each change asks of the
// hosts, how a Core passes it on, and what a host's connection does with it.
import { describe, expect, test } from "nsh/test";
import { createCore } from "../core";
import { createFixtureCore } from "../fixtures";
import { until } from "../ext/test-support";
import { appStateActions, type AppState, type AppStateTarget } from "./app-state";
import { HostConnection } from "./connection";
import { HostRegistry } from "./registry";

const ACTIVE: AppState = { lifecycle: "active", online: true, networkKind: "wifi", wakeCount: 0 };
const at = (patch: Partial<AppState>): AppState => ({ ...ACTIVE, ...patch });

describe("what a change asks of the hosts", () => {
  test("a phone: hidden, then every host resumed on coming back", () => {
    expect(appStateActions(null, ACTIVE, true)).toEqual([{ kind: "visible", visible: true }, { kind: "opened" }]);
    expect(appStateActions(null, ACTIVE, false)).toEqual([{ kind: "visible", visible: true }, { kind: "opened" }]);
    expect(appStateActions(null, at({ lifecycle: "background" }), true)).toEqual([{ kind: "visible", visible: false }]);
    expect(appStateActions(ACTIVE, at({ lifecycle: "inactive" }), true)).toEqual([{ kind: "visible", visible: false }]);
    expect(appStateActions(at({ lifecycle: "background" }), ACTIVE, true)).toEqual([
      { kind: "visible", visible: true },
      { kind: "resume", reason: "foreground" },
    ]);
    // Coming back on another network is one resume, not a resume and a retry.
    expect(appStateActions(at({ lifecycle: "background", networkKind: "cellular" }), ACTIVE, true)).toEqual([
      { kind: "visible", visible: true },
      { kind: "resume", reason: "foreground" },
    ]);
  });

  test("the desktop keeps running hidden: coming back dials the offline hosts only", () => {
    expect(appStateActions(at({ lifecycle: "inactive" }), ACTIVE, false)).toEqual([
      { kind: "visible", visible: true },
      { kind: "retry_offline", reason: "foreground", verifyConnected: false },
    ]);
    // A wake from sleep with the app in front resumes every host.
    expect(appStateActions(ACTIVE, at({ wakeCount: 1 }), false)).toEqual([{ kind: "resume", reason: "system_resume" }]);
  });

  test("a network that comes back or moves: offline hosts dial, connected ones are checked", () => {
    const retry = { kind: "retry_offline", reason: "network_change", verifyConnected: true };
    expect(appStateActions(at({ online: false, networkKind: "none" }), ACTIVE, true)).toEqual([retry]);
    expect(appStateActions(ACTIVE, at({ networkKind: "cellular" }), true)).toEqual([retry]);
    // Going offline, or a change that keeps the route, asks nothing.
    expect(appStateActions(ACTIVE, at({ online: false, networkKind: "none" }), true)).toEqual([]);
    expect(appStateActions(ACTIVE, ACTIVE, true)).toEqual([]);
    // A hidden phone waits for the foreground; a hidden desktop app doesn't.
    const hidden = at({ lifecycle: "background", online: false, networkKind: "none" });
    expect(appStateActions(hidden, at({ lifecycle: "background" }), true)).toEqual([]);
    expect(appStateActions(hidden, at({ lifecycle: "background" }), false)).toEqual([retry]);
  });
});

describe("a Core passes app state to its hosts", () => {
  test("every host's link hears each change", () => {
    const core = createFixtureCore({ offlineHost: false });
    const heard: string[] = [];
    for (const host of core.hosts()) {
      const link = host.link as AppStateTarget;
      link.setVisible = (visible) => heard.push(`${host.id} visible ${visible}`);
      link.appOpened = () => heard.push(`${host.id} opened`);
      link.resume = (reason) => heard.push(`${host.id} resume ${reason}`);
      link.retryOffline = (reason) => heard.push(`${host.id} retry ${reason}`);
    }
    const ids = core.hosts().map((host) => host.id);
    core.setAppState(ACTIVE);
    core.setAppState(at({ lifecycle: "background" }));
    core.setAppState(ACTIVE);
    const native = appStateActions(at({ lifecycle: "background" }), ACTIVE).some((action) => action.kind === "resume");
    expect(heard).toEqual([
      ...ids.flatMap((id) => [`${id} visible true`, `${id} opened`]),
      ...ids.map((id) => `${id} visible false`),
      ...ids.flatMap((id) => [`${id} visible true`, native ? `${id} resume foreground` : `${id} retry foreground`]),
    ]);
    core.dispose();
  });
});

describe("a host's connection", () => {
  test("without app state, an unreachable remote reads offline; the app's opening makes it connecting", async () => {
    // As a dev entry's or a feature test's Core: no watchAppState, so no window.
    const core = createCore({ persist: false, includeLocal: false });
    try {
      const { entry } = await core.registry.upsertHost({ serverId: "srv_gone", url: "127.0.0.1:1" }, { localServerId: null });
      const link = core.host(entry.id)!.link as HostConnection;
      await until(() => link.error() !== null, "a failed dial");
      await until(() => link.status() === "offline", "offline");
      core.setAppState(ACTIVE);
      expect(link.status()).toBe("connecting");
    } finally {
      core.dispose();
    }
  });

  test("reads connecting for a while after the app opens, then offline; a resume or a retry dials at once", async () => {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    // Nothing listens on port 1: every dial fails at once.
    const { entry } = await registry.upsertHost({ serverId: "srv_gone", url: "127.0.0.1:1" }, { localServerId: null });
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, { connectingWindowMs: 300 });
    try {
      const dials: number[] = [];
      connection.appOpened();
      void connection.connect().catch(() => {});
      await until(() => connection.daemonClient() !== null, "the client");
      // The client's own redials (its 250 ms to 1.5 s ladder) don't count: these are the requested ones.
      connection.daemonClient()!.subscribeConnectionStatus((state) => {
        if (state.status === "connecting" && state.reason !== "backoff") dials.push(Date.now());
      });
      await until(() => connection.error() !== null, "a failed dial");
      expect(connection.status()).toBe("connecting");
      await until(() => connection.status() === "offline", "the window to end");

      // A resume and a network change dial at once.
      let before = dials.length;
      connection.resume("foreground");
      expect(connection.status()).toBe("connecting");
      await until(() => dials.length > before, "the resumed dial", 600);
      // Hiding the app ends the window.
      connection.setVisible(false);
      await until(() => connection.status() === "offline", "offline once hidden");
      connection.setVisible(true);
      before = dials.length;
      connection.retryOffline("network_change", { verifyConnected: true });
      await until(() => dials.length > before, "the network's dial", 600);
    } finally {
      await connection.close();
    }
  });

  test("reads offline through the client's own redials after a drop; a retry reads connecting", async () => {
    // The client redials on its 250 ms to 1.5 s ladder (daemon-client.ts `nextReconnectDelay`).
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_gone", url: "127.0.0.1:1" }, { localServerId: null });
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry);
    try {
      const statuses: string[] = [];
      connection.onStatus((status) => statuses.push(status));
      void connection.connect().catch(() => {});
      await until(() => connection.daemonClient() !== null, "the client");
      let redials = 0;
      let refused = 0;
      connection.daemonClient()!.subscribeConnectionStatus((state) => {
        if (state.status === "connecting" && state.reason === "backoff") redials += 1;
        if (state.status === "disconnected" && redials > 0) refused = redials;
      });
      await until(() => refused >= 3, "three redials refused", 5000);
      expect(statuses).toEqual(["connecting", "offline"]);

      const before = statuses.length;
      connection.retry();
      await until(() => statuses.slice(before).includes("connecting"), "the retry's dial");
    } finally {
      await connection.close();
    }
  });

  test("the connecting window opening or ending during a redial reads as it would after the drop", async () => {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_gone", url: "127.0.0.1:1" }, { localServerId: null });
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, { connectingWindowMs: 60_000 });
    try {
      connection.appOpened();
      void connection.connect().catch(() => {});
      await until(() => connection.daemonClient() !== null, "the client");
      const during: string[] = [];
      connection.daemonClient()!.subscribeConnectionStatus((state) => {
        if (state.status !== "connecting" || state.reason !== "backoff" || during.length) return;
        // Hidden in the middle of the client's own redial: the window ends, Offline shows.
        connection.setVisible(false);
        during.push(connection.status());
        connection.setVisible(true);
        connection.appOpened();
        during.push(connection.status());
      });
      await until(() => during.length > 0, "a redial", 3000);
      expect(during).toEqual(["offline", "connecting"]);
    } finally {
      await connection.close();
    }
  });

  test("does nothing before its first connect", async () => {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_idle", url: "127.0.0.1:1" }, { localServerId: null });
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry, { connectingWindowMs: 300 });
    connection.resume("foreground");
    connection.retryOffline("network_change");
    expect([connection.status(), connection.daemonClient()]).toEqual(["idle", null]);
    await connection.close();
  });
});
