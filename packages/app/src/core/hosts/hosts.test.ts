// Add host (probe + upsert by serverId, docs/connected-hosts.md), removing the local host, backup
// addresses, and the auth failure reason: HostRegistry over a fake prober, probeHost over a
// fake client, FakeLink.
import { describe, expect, test } from "nsh/test";
import { Storage } from "nsh";
import { DaemonAuthenticationError, RouteDialError } from "../client/daemon-client";
import { activeConnection, HostIdentityClaimRefusedError, HostRegistry, hostRoutes, LOCAL_HOST_ID } from "./registry";
import { HostConnection } from "./connection";
import { createEncryptedRoute } from "./routes";
import { HostProbeError, probeHost, type HostProbeResult, type ProbeClient } from "./probe";

const LOCAL_SERVER = "srv_local";

function prober(answers: Record<string, HostProbeResult>) {
  const calls: { url: string; password?: string }[] = [];
  const probe = async (input: { url: string; password?: string }) => {
    calls.push({ url: input.url, ...(input.password ? { password: input.password } : {}) });
    const answer = answers[input.url];
    if (!answer) throw new HostProbeError("Connection refused", { reason: "Connection refused", lastError: null });
    return answer;
  };
  return { probe, calls };
}

describe("probe and upsert by serverId", () => {
  test("a new address is a new host named after the daemon; the same daemon elsewhere moves it", async () => {
    const registry = new HostRegistry({ persist: false });
    const moved: string[] = [];
    registry.onConnectionChange((id) => moved.push(id));
    const { probe, calls } = prober({
      "ws://10.0.0.2:3737/ws": { serverId: "srv_box", hostname: "buildbox", version: "0.9.0" },
      "ws://box.tail.ts.net:3737/ws": { serverId: "srv_box", hostname: "buildbox", version: "0.9.0" },
    });
    const added = await registry.probeAndUpsert({ url: "10.0.0.2:3737", password: " secret " }, { probe, localServerId: LOCAL_SERVER });
    expect(calls[0]).toEqual({ url: "ws://10.0.0.2:3737/ws", password: "secret" });
    expect(added.isNewHost).toBe(true);
    expect(added.entry).toMatchObject({ kind: "remote", label: "buildbox", url: "ws://10.0.0.2:3737/ws", serverId: "srv_box", password: "secret" });
    await registry.setHostColor(added.entry.id, "blue");
    await registry.renameHost(added.entry.id, "Build box");

    const again = await registry.probeAndUpsert({ url: "box.tail.ts.net:3737" }, { probe, localServerId: LOCAL_SERVER });
    expect(again.isNewHost).toBe(false);
    expect(again.entry.id).toBe(added.entry.id);
    // Moved: the label and appearance stay; the password stays with the old address.
    expect(registry.entry(added.entry.id)).toMatchObject({ label: "Build box", url: "ws://box.tail.ts.net:3737/ws", serverId: "srv_box" });
    expect(registry.entry(added.entry.id)?.password).toBe(undefined);
    expect(registry.appearance(added.entry.id).color).toBe("blue");
    expect(moved).toEqual([added.entry.id]);
    expect(registry.entries().filter((entry) => entry.kind === "remote")).toHaveLength(1);
    await expect(registry.probeAndUpsert({ url: "10.0.0.9:3737" }, { probe, localServerId: LOCAL_SERVER })).rejects.toThrow("Connection refused");
  });

  test("another daemon at a saved address takes the host over; an address nobody typed can't move a host", async () => {
    const registry = new HostRegistry({ persist: false });
    const first = await registry.upsertHost({ serverId: "srv_a", url: "10.0.0.2:3737", hostname: "alpha" }, { localServerId: LOCAL_SERVER });
    const replaced = await registry.upsertHost({ serverId: "srv_b", url: "10.0.0.2:3737", hostname: "beta" }, { moveSavedHost: true, localServerId: LOCAL_SERVER });
    expect(replaced.entry.id).toBe(first.entry.id);
    expect(replaced.entry).toMatchObject({ serverId: "srv_b", label: "alpha" });
    const refused = await registry
      .upsertHost({ serverId: "srv_b", url: "localhost:3737" }, { localServerId: LOCAL_SERVER })
      .catch((error) => error);
    expect(refused instanceof HostIdentityClaimRefusedError).toBe(true);
    expect(refused.message).toBe("This address reports the server id of alpha.");
    expect(registry.entries().map((entry) => entry.url)).toEqual(["", "ws://10.0.0.2:3737/ws"]);
    // A label that is only the serverId takes the daemon's name.
    const bare = await registry.upsertHost({ serverId: "srv_c", url: "10.0.0.3:3737" }, { localServerId: LOCAL_SERVER });
    expect(bare.entry.label).toBe("srv_c");
    expect((await registry.upsertHost({ serverId: "srv_c", url: "10.0.0.3:3737", hostname: "gamma" }, { localServerId: LOCAL_SERVER })).entry.label).toBe("gamma");
  });

  test("this machine's daemon is the local host: removing it hides it, adding it back restores it", async () => {
    await Storage.clear();
    const registry = new HostRegistry();
    await registry.ready;
    await registry.setHostColor(LOCAL_HOST_ID, "violet");
    await registry.renameHost(LOCAL_HOST_ID, "Studio");
    const twin = await registry.upsertHost({ serverId: LOCAL_SERVER, url: "studio.tail.ts.net:3737" }, { localServerId: null });
    expect(twin.entry.kind).toBe("remote");
    await registry.removeHost(LOCAL_HOST_ID);
    expect(registry.localRemoved()).toBe(true);
    expect(registry.entries().map((entry) => entry.id)).toEqual([twin.entry.id]);
    // Saved: a new registry (a restart) keeps it removed.
    const restarted = new HostRegistry();
    await restarted.ready;
    expect(restarted.entries().map((entry) => entry.id)).toEqual([twin.entry.id]);
    expect(restarted.entry(twin.entry.id)?.serverId).toBe(LOCAL_SERVER);
    // Add host reaching this Mac's daemon: the local host comes back (fresh name and color), and
    // the remote saved for the same daemon merges into it.
    const back = await restarted.upsertHost({ serverId: LOCAL_SERVER, url: "localhost:3737" }, { localServerId: LOCAL_SERVER });
    expect(back).toMatchObject({ isNewHost: true, entry: { id: LOCAL_HOST_ID, label: "" } });
    expect(restarted.appearance(LOCAL_HOST_ID).color).not.toBe("violet");
    expect(restarted.entries().map((entry) => entry.id)).toEqual([LOCAL_HOST_ID]);
    await restarted.removeHost(LOCAL_HOST_ID);
    await restarted.restoreLocal();
    expect(restarted.entries().map((entry) => entry.id)).toEqual([LOCAL_HOST_ID]);
    await Storage.clear();
  });

  test("a host is restored to the list when saving its removal fails", async () => {
    await Storage.clear();
    const registry = new HostRegistry();
    await registry.ready;
    const added = await registry.upsertHost({ serverId: "srv_gone", url: "10.0.0.9:3737", hostname: "gonebox" }, { localServerId: LOCAL_SERVER });
    const id = added.entry.id;
    const clientId = await registry.clientId(id);
    const localClientId = await registry.clientId(LOCAL_HOST_ID);
    const originalSetItem = Storage.setItem;
    const mutable = Storage as unknown as { setItem: typeof Storage.setItem };
    mutable.setItem = async (key: string, value: string) => {
      if (key === "core.hosts.v1") throw new Error("disk full (probe)");
      return originalSetItem(key, value);
    };
    try {
      await expect(registry.removeHost(id)).rejects.toThrow("disk full (probe)");
      expect(registry.entries().map((entry) => entry.id)).toContain(id);
      await expect(registry.removeHost(LOCAL_HOST_ID)).rejects.toThrow("disk full (probe)");
    } finally {
      mutable.setItem = originalSetItem;
    }
    // Untouched on disk too: a restart still lists it, and the removal then succeeds.
    const restarted = new HostRegistry();
    await restarted.ready;
    expect(restarted.entries().map((entry) => entry.id)).toContain(id);
    expect(await registry.clientId(id)).toBe(clientId);
    expect(await registry.clientId(LOCAL_HOST_ID)).toBe(localClientId);
    expect(await restarted.clientId(id)).toBe(clientId);
    await registry.removeHost(id);
    expect(registry.entries().map((entry) => entry.id)).not.toContain(id);
    await Storage.clear();
  });

  test("a new host gets its client id when the disk refuses to save it", async () => {
    await Storage.clear();
    const registry = new HostRegistry();
    await registry.ready;
    const originalSetItem = Storage.setItem;
    const mutable = Storage as unknown as { setItem: typeof Storage.setItem };
    mutable.setItem = async () => {
      throw new Error("disk full (probe)");
    };
    try {
      expect(await registry.clientId(LOCAL_HOST_ID)).toMatch(/^cid_/);
    } finally {
      mutable.setItem = originalSetItem;
      await Storage.clear();
    }
  });

  test("reverting an interrupted removal preserves a concurrent rename on another host", async () => {
    await Storage.clear();
    const registry = new HostRegistry({ includeLocal: false });
    const { entry: a } = await registry.upsertHost({ serverId: "srv_a", url: "10.0.0.8:3737" }, { localServerId: null });
    const { entry: b } = await registry.upsertHost({ serverId: "srv_b", url: "10.0.0.9:3737" }, { localServerId: null });
    const originalSetItem = Storage.setItem;
    let entered!: () => void;
    let reject!: (error: Error) => void;
    const writing = new Promise<void>((resolve) => { entered = resolve; });
    const mutable = Storage as unknown as { setItem: typeof Storage.setItem };
    mutable.setItem = async (key, value) => {
      if (key !== "core.hosts.v1") return originalSetItem(key, value);
      mutable.setItem = originalSetItem;
      return new Promise<void>((_, fail) => {
        reject = fail;
        entered();
      });
    };
    try {
      const removing = expect(registry.removeHost(a.id)).rejects.toThrow("removal write failed");
      await writing;
      const renaming = registry.renameHost(b.id, "Renamed");
      await Promise.resolve();
      reject(new Error("removal write failed"));
      await Promise.all([removing, renaming]);
      expect(registry.entries().map(({ label }) => label)).toEqual(["srv_a", "Renamed"]);
      const reloaded = new HostRegistry({ includeLocal: false });
      await reloaded.ready;
      expect(reloaded.entries().map(({ label }) => label)).toEqual(["srv_a", "Renamed"]);
    } finally {
      mutable.setItem = originalSetItem;
      await Storage.clear();
    }
  });
  test("a saved host this build cannot read stays hidden, is written back unchanged, and a new save under its serverId takes its place", async () => {
    await Storage.clear();
    const hiddenRow = {
      id: "host_hidden",
      kind: "remote",
      label: "hidden host",
      serverId: "srv_hidden",
      createdAt: "2026-01-02T03:04:05.000Z",
    };
    const plain = { id: "host_mini", kind: "remote", label: "mini", url: "ws://100.64.0.1:3737/ws", serverId: "srv_mini" };
    await Storage.setItem("core.hosts.v1", JSON.stringify({ remotes: [hiddenRow, plain] }));
    await Storage.setItem("core.hostAppearance.v1", JSON.stringify({ host_hidden: { color: "violet", badgeDisplay: null } }));
    const registry = new HostRegistry({ includeLocal: false });
    await registry.ready;
    expect(registry.entries().map((entry) => entry.id)).toEqual(["host_mini"]);
    // Any save writes the hidden row back as it was.
    await registry.renameHost("host_mini", "Mini");
    const saved = JSON.parse((await Storage.getItem("core.hosts.v1"))!) as { remotes: unknown[] };
    expect(saved.remotes).toContainEqual(hiddenRow);

    // The same daemon added again: a new host with the hidden row's name, color and age.
    const added = await registry.upsertHost({ serverId: "srv_hidden", url: "devbox.tail.ts.net:3737", hostname: "devbox" }, { localServerId: null });
    expect(added.isNewHost).toBe(true);
    expect(added.entry).toMatchObject({ label: "hidden host", createdAt: "2026-01-02T03:04:05.000Z", url: "ws://devbox.tail.ts.net:3737/ws" });
    expect(registry.appearance(added.entry.id).color).toBe("violet");
    const after = JSON.parse((await Storage.getItem("core.hosts.v1"))!) as { remotes: { id: string }[] };
    expect(after.remotes.map((row) => row.id)).toEqual(["host_mini", added.entry.id]);
    await Storage.clear();
  });

  test("an edit to one of two saved hosts changes only it, and removing one keeps the other", async () => {
    const registry = new HostRegistry({ persist: false });
    const a = await registry.addRemote({ url: "10.0.0.2:3737", label: "A" });
    const b = await registry.addRemote({ url: "10.0.0.3:3737", label: "B" });
    await registry.updateRemote(b.id, { label: "Bee", password: "pw" });
    await registry.updateRoutes(b.id, (host) => ({ ...host, routes: [host.routes[0]!, createEncryptedRoute({ endpoint: "b.tail.ts.net:3737", useTls: false, e2eePublicKey: "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY" })] }));
    expect(registry.entry(a.id)).toMatchObject({ label: "A", url: "ws://10.0.0.2:3737/ws" });
    expect(registry.entry(a.id)?.password).toBe(undefined);
    expect(hostRoutes(registry.entry(a.id)!)?.routes).toHaveLength(1);
    expect(registry.entry(b.id)).toMatchObject({ label: "Bee", password: "pw" });
    expect(hostRoutes(registry.entry(b.id)!)?.routes).toHaveLength(2);
    await registry.removeHost(b.id);
    expect(registry.entries().map((entry) => entry.label)).toContain("A");
    expect(registry.entry(b.id)).toBe(undefined);
  });

  test("a remote keeps the first serverId it reported", () => {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    return registry.addRemote({ url: "10.0.0.5:3737" }).then((entry) => {
      registry.recordServerId(entry.id, "srv_first");
      registry.recordServerId(entry.id, "srv_other");
      expect(registry.entry(entry.id)?.serverId).toBe("srv_first");
      registry.recordServerId(LOCAL_HOST_ID, "srv_ignored");
    });
  });
});

describe("backup addresses", () => {
  const KEY = "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY";
  const tunnel = createEncryptedRoute({ endpoint: "hoorse.example.com:443", useTls: true, e2eePublicKey: KEY });
  const encryptedLan = createEncryptedRoute({ endpoint: "192.168.0.211:3737", useTls: false, e2eePublicKey: KEY });
  const ACCESS = { "CF-Access-Client-Id": "id.access", "CF-Access-Client-Secret": "access-secret" };

  test("adds, moves up and removes a backup, rebuilding the host's client each time, and saves them", async () => {
    await Storage.clear();
    const registry = new HostRegistry({ includeLocal: false });
    await registry.ready;
    const changed: string[] = [];
    registry.onConnectionChange((id) => changed.push(id));
    const { entry } = await registry.upsertHost({ serverId: "srv_mini", url: "100.64.0.1:3737", password: "daemon-secret" }, { localServerId: null });
    await registry.saveBackupRoute(entry.id, tunnel, ACCESS);
    await registry.saveBackupRoute(entry.id, encryptedLan);
    // A LAN backup goes ahead of a tunnel.
    expect(hostRoutes(registry.entry(entry.id)!)?.routes.map((route) => route.id)).toEqual([
      "direct:100.64.0.1:3737",
      "e2ee:192.168.0.211:3737",
      "e2ee:hoorse.example.com:443",
    ]);
    await expect(
      registry.saveBackupRoute(entry.id, { id: "direct:192.168.0.9:3737", type: "directTcp", endpoint: "192.168.0.9:3737" }),
    ).rejects.toThrow("Only a Tailscale address can follow it unencrypted.");

    // Moved first, the encrypted LAN route is the primary: url and its pin follow, the password stays.
    await registry.moveRouteUp(entry.id, encryptedLan.id);
    expect(registry.entry(entry.id)).toMatchObject({
      url: "ws://192.168.0.211:3737/ws",
      e2eePublicKey: KEY,
      password: "daemon-secret",
      backups: [{ endpoint: "100.64.0.1:3737" }, { endpoint: "hoorse.example.com:443" }],
      routeHeaders: { [tunnel.id]: ACCESS },
    });
    expect(changed).toEqual([entry.id, entry.id, entry.id]);

    // Saved: a restart reads the same routes and token.
    const restarted = new HostRegistry({ includeLocal: false });
    await restarted.ready;
    expect(hostRoutes(restarted.entry(entry.id)!)).toEqual(hostRoutes(registry.entry(entry.id)!));
    expect(restarted.entry(entry.id)?.routeHeaders).toEqual({ [tunnel.id]: ACCESS });

    await restarted.removeBackupRoute(entry.id, tunnel.id);
    expect(restarted.entry(entry.id)?.backups?.map((route) => route.id)).toEqual(["direct:100.64.0.1:3737"]);
    expect(restarted.entry(entry.id)?.routeHeaders).toBe(undefined);
    await expect(restarted.saveBackupRoute(LOCAL_HOST_ID, tunnel)).rejects.toThrow("The local host has no backup addresses.");
    await Storage.clear();
  });

  test("Add host moving a host's primary keeps its backups; another daemon at the address drops them", async () => {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_mini", url: "100.64.0.1:3737" }, { localServerId: null });
    await registry.saveBackupRoute(entry.id, tunnel, ACCESS);
    const moved = await registry.upsertHost({ serverId: "srv_mini", url: "192.168.0.211:3737" }, { moveSavedHost: true, localServerId: null });
    expect(moved.entry).toMatchObject({ url: "ws://192.168.0.211:3737/ws", backups: [tunnel], routeHeaders: { [tunnel.id]: ACCESS } });
    const replaced = await registry.upsertHost({ serverId: "srv_other", url: "192.168.0.211:3737" }, { moveSavedHost: true, localServerId: null });
    expect(replaced.entry.serverId).toBe("srv_other");
    expect([replaced.entry.backups, replaced.entry.routeHeaders]).toEqual([undefined, undefined]);
  });

  test("reads an unreadable saved backup as none and the badge shows the route carrying the session", async () => {
    await Storage.clear();
    await Storage.setItem(
      "core.hosts.v1",
      JSON.stringify({
        remotes: [
          {
            id: "host_a",
            kind: "remote",
            label: "mini",
            url: "ws://100.64.0.1:3737/ws",
            backups: [tunnel, { type: "directTcp", endpoint: "bad host" }, { type: "remoteSsh", host: "x" }],
            routeHeaders: { [tunnel.id]: ACCESS, "e2ee:gone:443": ACCESS },
          },
        ],
      }),
    );
    const registry = new HostRegistry({ includeLocal: false });
    await registry.ready;
    const entry = registry.entry("host_a")!;
    expect([entry.backups, entry.routeHeaders]).toEqual([[tunnel], { [tunnel.id]: ACCESS }]);
    expect(activeConnection(entry)).toEqual({ type: "directTcp", endpoint: "100.64.0.1:3737", display: "100.64.0.1:3737" });
    expect(activeConnection(entry, tunnel)).toEqual({ type: "directTcp", endpoint: "hoorse.example.com:443", display: "hoorse.example.com:443" });
    await Storage.clear();
  });

  test("checking a backup needs the host online through a route that can vouch for its key", async () => {
    const registry = new HostRegistry({ persist: false, includeLocal: false });
    const { entry } = await registry.upsertHost({ serverId: "srv_mini", url: "100.64.0.1:3737" }, { localServerId: null });
    const connection = new HostConnection(() => registry.entry(entry.id)!, registry);
    let probed = 0;
    const probe = async () => {
      probed++;
      return { serverId: "srv_mini", hostname: null, version: null };
    };
    await expect(connection.addBackupRoute({ address: "wss://hoorse.example.com" }, { probe })).rejects.toThrow("Connect to the host first.");
    expect(probed).toBe(0);
    await connection.close();
  });
});

function fakeClient(options: {
  connect: () => Promise<void>;
  info?: { serverId: string; hostname?: string | null; version?: string | null } | null;
  authFailureReason?: "password_required" | "incorrect_password" | null;
  lastError?: string | null;
  lastCloseCode?: number | null;
  isAwaitingHello?: boolean;
}) {
  const state = { closed: 0 };
  const client: ProbeClient = {
    lastError: options.lastError ?? null,
    isAwaitingHello: options.isAwaitingHello ?? false,
    lastCloseCode: options.lastCloseCode ?? null,
    authFailureReason: options.authFailureReason ?? null,
    incompatibleProtocol: false,
    connect: options.connect,
    close: async () => {
      state.closed++;
    },
    getLastServerInfoMessage: () => options.info ?? null,
  };
  return { client, state };
}

describe("probeHost", () => {
  const url = "ws://10.0.0.2:3737/ws";

  test("reads who answered and closes", async () => {
    const { client, state } = fakeClient({ connect: async () => {}, info: { serverId: "srv_box", hostname: "buildbox", version: "0.9.0" } });
    expect(await probeHost({ url }, { createClient: () => client })).toEqual({ serverId: "srv_box", hostname: "buildbox", version: "0.9.0" });
    expect(state.closed).toBe(1);
    const missing = fakeClient({ connect: async () => {}, info: null });
    await expect(probeHost({ url }, { createClient: () => missing.client })).rejects.toThrow("Missing server info message");
  });

  test("keeps the auth failure, the best reason, and timeouts", async () => {
    const wrong = fakeClient({ connect: () => Promise.reject(new DaemonAuthenticationError("incorrect_password")) });
    const auth = await probeHost({ url, password: "x" }, { createClient: () => wrong.client }).catch((error) => error);
    expect(auth instanceof HostProbeError).toBe(true);
    expect([auth.message, auth.authFailureReason]).toEqual(["Incorrect password", "incorrect_password"]);
    const needed = fakeClient({ connect: () => Promise.reject(new Error("transport closed")), authFailureReason: "password_required" });
    expect((await probeHost({ url }, { createClient: () => needed.client }).catch((error) => error)).message).toBe("Password required");
    const refused = fakeClient({ connect: () => Promise.reject(new Error("transport error")), lastError: "connect ECONNREFUSED 10.0.0.2:3737" });
    const down = await probeHost({ url }, { createClient: () => refused.client }).catch((error) => error);
    expect([down.message, down.reason, down.authFailureReason]).toEqual(["connect ECONNREFUSED 10.0.0.2:3737", "transport error", null]);
    const slow = fakeClient({ connect: () => new Promise(() => {}), isAwaitingHello: true });
    const timedOut = await probeHost({ url, timeoutMs: 20 }, { createClient: () => slow.client }).catch((error) => error);
    expect([timedOut.message, timedOut.helloDelayed]).toEqual(["Connection timed out", true]);
    expect(slow.state.closed).toBe(1);
    const throttled = fakeClient({ connect: () => Promise.reject(new Error("transport closed")), lastCloseCode: 1013 });
    expect((await probeHost({ url }, { createClient: () => throttled.client }).catch((error) => error)).helloDelayed).toBe(true);
  });

  test("keeps a failed route dial's fixed code, never its text", async () => {
    const dial = fakeClient({ connect: () => Promise.reject(new RouteDialError("e2ee_handshake_failed", [])) });
    const failed = await probeHost({ url }, { createClient: () => dial.client }).catch((error) => error);
    expect([failed.message, failed.failureCode]).toEqual(["Every route failed", "e2ee_handshake_failed"]);
    const plain = fakeClient({ connect: () => Promise.reject(new Error("e2ee_handshake_failed")) });
    expect((await probeHost({ url }, { createClient: () => plain.client }).catch((error) => error)).failureCode).toBe(null);
  });
});

describe("names and addresses as Hoorse shows them", () => {
  test("a saved host record in today's format still loads: its label, address and appearance", async () => {
    await Storage.clear();
    await Storage.setItem(
      "core.hosts.v1",
      JSON.stringify({
        remotes: [{ id: "host_buildbox1", kind: "remote", label: "buildbox", url: "ws://buildbox.local:3737/ws", serverId: "srv_buildbox", createdAt: "2026-12-01T10:00:00.000Z" }],
      }),
    );
    await Storage.setItem("core.hostAppearance.v1", JSON.stringify({ local: { color: "violet", badgeDisplay: "name" } }));
    const registry = new HostRegistry();
    await registry.ready;
    const remote = registry.entry("host_buildbox1");
    expect(remote).toMatchObject({ label: "buildbox", url: "ws://buildbox.local:3737/ws", serverId: "srv_buildbox" });
    expect(activeConnection(remote!)).toEqual({ type: "directTcp", endpoint: "buildbox.local:3737", display: "buildbox.local:3737" });
    expect(registry.appearance(LOCAL_HOST_ID)).toEqual({ color: "violet", badgeDisplay: "name" });
    // The local host has no name of its own until its daemon reports one: no hard-coded label.
    expect(registry.entry(LOCAL_HOST_ID)?.label).toBe("");
    await Storage.clear();
  });

  test("a local rename is saved on this device; a blank one clears the saved name", async () => {
    await Storage.clear();
    const first = new HostRegistry();
    await first.ready;
    await first.renameHost(LOCAL_HOST_ID, "  Studio ");
    const restarted = new HostRegistry();
    await restarted.ready;
    expect(restarted.entry(LOCAL_HOST_ID)?.label).toBe("Studio");
    await restarted.renameHost(LOCAL_HOST_ID, "   ");
    const again = new HostRegistry();
    await again.ready;
    expect(again.entry(LOCAL_HOST_ID)?.label).toBe("");
    await Storage.clear();
  });

  test("a remote's rename is saved on that host and kept across a restart; the other host keeps its name", async () => {
    await Storage.clear();
    await Storage.setItem(
      "core.hosts.v1",
      JSON.stringify({
        remotes: [
          { id: "host_buildbox1", kind: "remote", label: "buildbox", url: "ws://buildbox.local:3737/ws", serverId: "srv_buildbox", createdAt: "2026-12-01T10:00:00.000Z" },
          { id: "host_laptop1", kind: "remote", label: "laptop", url: "ws://100.64.0.5:3737/ws", serverId: "srv_laptop", createdAt: "2026-12-01T11:00:00.000Z" },
        ],
      }),
    );
    const first = new HostRegistry();
    await first.ready;
    await first.renameHost("host_buildbox1", "Forge");
    const restarted = new HostRegistry();
    await restarted.ready;
    expect(restarted.entry("host_buildbox1")?.label).toBe("Forge");
    expect(restarted.entry("host_laptop1")?.label).toBe("laptop");
    await Storage.clear();
  });

  test("the local host takes the hostname its daemon reports on first connect; a name already saved is kept", async () => {
    await Storage.clear();
    const first = new HostRegistry();
    await first.ready;
    await first.recordHostname(LOCAL_HOST_ID, "laptop");
    const restarted = new HostRegistry();
    await restarted.ready;
    expect(restarted.entry(LOCAL_HOST_ID)?.label).toBe("laptop");
    await restarted.recordHostname(LOCAL_HOST_ID, "studio");
    await restarted.renameHost(LOCAL_HOST_ID, "Studio");
    await restarted.recordHostname(LOCAL_HOST_ID, "buildbox");
    const again = new HostRegistry();
    await again.ready;
    expect(again.entry(LOCAL_HOST_ID)?.label).toBe("Studio");
    await Storage.clear();
  });
});
