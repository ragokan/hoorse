import { expect, test, describe, beforeEach } from "nsh/test";
import { hostsByAge } from "../core";
import { createFixtureCore } from "../fixtures";
import { HostRegistry, LOCAL_HOST_CREATED_AT, LOCAL_HOST_ID, activeConnection, hostCreatedAt, sortHostsByAge, type HostEntry } from "./registry";
import { getAppClientReconnect } from "./offline-backoff";
import { Storage } from "nsh";
import { defaultHostAppearance, parseHostAppearance, resolveHostBadgeDisplay, selectHostBadges, type HostAppearance } from "./appearance";

describe("host order", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("saved hosts get a creation time; the local host is the oldest; entriesByAge sorts by it", async () => {
    const registry = new HostRegistry({ persist: false });
    const first = await registry.addRemote({ url: "10.0.0.2:3737" });
    await sleep(3);
    const { entry: second } = await registry.upsertHost({ serverId: "srv_b", url: "10.0.0.3:3737" }, { localServerId: null });
    expect(typeof first.createdAt).toBe("string");
    expect(second.createdAt! > first.createdAt!).toBe(true);
    expect(registry.entry(LOCAL_HOST_ID)?.createdAt).toBe(LOCAL_HOST_CREATED_AT);
    expect(registry.entriesByAge().map((entry) => entry.id)).toEqual([LOCAL_HOST_ID, first.id, second.id]);
    // Storage order and age order can differ: entries() keeps local first, then saved order.
    expect(registry.entries().map((entry) => entry.id)).toEqual([LOCAL_HOST_ID, first.id, second.id]);
  });

  test("a host merged from several keeps the earliest creation time", async () => {
    const registry = new HostRegistry({ persist: false });
    const older = await registry.addRemote({ url: "box.lan:3737" });
    await sleep(3);
    const newer = await registry.addRemote({ url: "10.0.0.9:3737" });
    registry.recordServerId(newer.id, "srv_box");
    // The daemon at box.lan reports srv_box: both rows are the same host, kept as the serverId's row.
    const { entry } = await registry.upsertHost({ serverId: "srv_box", url: "box.lan:3737" }, { moveSavedHost: true, localServerId: null });
    expect(entry.id).toBe(newer.id);
    expect(entry.createdAt).toBe(older.createdAt);
    expect(registry.entries().filter((candidate) => candidate.kind === "remote").length).toBe(1);
  });

  test("sortHostsByAge: oldest first, ties in order, a host without a time last", () => {
    const entries: Pick<HostEntry, "id" | "kind" | "createdAt">[] = [
      { id: "c", kind: "remote" },
      { id: "b", kind: "remote", createdAt: "2026-02-01T00:00:00.000Z" },
      { id: "a", kind: "remote", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "a2", kind: "remote", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "local", kind: "local" },
    ];
    expect(sortHostsByAge(entries, (entry) => entry).map((entry) => entry.id)).toEqual(["local", "a", "a2", "b", "c"]);
    expect(hostCreatedAt({ kind: "local" })).toBe(LOCAL_HOST_CREATED_AT);
  });

  test("hostsByAge(core) puts the default host first; activeConnection reads each kind", async () => {
    const core = createFixtureCore({ offlineHost: false });
    expect(hostsByAge(core).map((host) => host.id)).toEqual(core.hosts().map((host) => host.id));
    expect(hostsByAge(core)[0]!.id).toBe("local");
    // The local daemon reads as the address it is dialled at (127.0.0.1:3737), not its route's localhost name.
    expect(activeConnection({ kind: "local", url: "ws://127.0.0.1:3737/ws" })).toEqual({
      type: "directTcp",
      endpoint: "127.0.0.1:3737",
      display: "127.0.0.1:3737",
    });
    expect(activeConnection({ kind: "remote", url: "wss://box.tail.ts.net:3737/ws" })).toEqual({
      type: "directTcp",
      endpoint: "box.tail.ts.net:3737",
      display: "box.tail.ts.net:3737",
    });
    const local = core.host("local")!;
    const start = Date.now();
    while (!local.connected() && Date.now() - start < 3000) await sleep(5);
    expect(local.activeConnection()).toEqual({ type: "directTcp", endpoint: "127.0.0.1:3737", display: "127.0.0.1:3737" });
    core.dispose();
  });
});

describe("offline backoff", () => {
  describe("getAppClientReconnect", () => {
    test("a host away two minutes is retried at most every minute on the desktop, five on a phone", () => {
      expect(getAppClientReconnect(true)).toEqual({ prolongedOffline: { afterMs: 120_000, maxDelayMs: 60_000 } });
      expect(getAppClientReconnect(false)).toEqual({ prolongedOffline: { afterMs: 120_000, maxDelayMs: 300_000 } });
    });
  });
});

describe("host appearance", () => {
  function host(id: string, label: string, appearance: HostAppearance = defaultHostAppearance()) {
    return { id, label, appearance };
  }
  const none = () => false;

  describe("resolveHostBadgeDisplay", () => {
    test("hides the badge for the local host until the user chooses", () => {
      expect(resolveHostBadgeDisplay({ appearance: defaultHostAppearance(), isLocalHost: true })).toBe("hidden");
    });
    test("names a remote host until the user chooses", () => {
      expect(resolveHostBadgeDisplay({ appearance: defaultHostAppearance(), isLocalHost: false })).toBe("name");
    });
    test("prefers an explicit choice over either default", () => {
      expect(resolveHostBadgeDisplay({ appearance: { color: "none", badgeDisplay: "icon" }, isLocalHost: true })).toBe("icon");
      expect(resolveHostBadgeDisplay({ appearance: { color: "none", badgeDisplay: "hidden" }, isLocalHost: false })).toBe("hidden");
    });
    test("defers only the default while local-host detection is unresolved", () => {
      expect(
        resolveHostBadgeDisplay({ appearance: defaultHostAppearance(), isLocalHost: false, localHostResolutionPending: true }),
      ).toBe(null);
      expect(
        resolveHostBadgeDisplay({
          appearance: { color: "none", badgeDisplay: "icon" },
          isLocalHost: false,
          localHostResolutionPending: true,
        }),
      ).toBe("icon");
    });
  });

  describe("selectHostBadges", () => {
    test("shows no badges while the sidebar spans a single host", () => {
      expect(selectHostBadges({ hosts: [host("alpha", "Alpha"), host("beta", "Beta")], isLocalHost: none, enabled: false }).size).toBe(0);
    });
    test("omits a host the user hid and keeps its sibling", () => {
      const badges = selectHostBadges({
        hosts: [host("alpha", "Alpha", { color: "none", badgeDisplay: "hidden" }), host("beta", "Beta")],
        isLocalHost: none,
        enabled: true,
      });
      expect(badges.has("alpha")).toBe(false);
      expect(badges.get("beta")).toEqual({ hostId: "beta", label: "Beta", color: "none", showLabel: true });
    });
    test("keeps an icon-only host in the map without its label", () => {
      const badges = selectHostBadges({ hosts: [host("alpha", "Alpha", { color: "teal", badgeDisplay: "icon" })], isLocalHost: none, enabled: true });
      expect(badges.get("alpha")).toEqual({ hostId: "alpha", label: "Alpha", color: "teal", showLabel: false });
    });
    test("falls back to the host id when the label is blank", () => {
      expect(selectHostBadges({ hosts: [host("alpha", "   ")], isLocalHost: none, enabled: true }).get("alpha")?.label).toBe("alpha");
    });
    test("hides an untouched local host while its remote sibling shows", () => {
      const badges = selectHostBadges({
        hosts: [host("alpha", "Alpha"), host("beta", "Beta")],
        isLocalHost: (id) => id === "alpha",
        enabled: true,
      });
      expect(badges.has("alpha")).toBe(false);
      expect(badges.get("beta")?.label).toBe("Beta");
    });
    test("omits untouched badges while local-host detection is unresolved", () => {
      const badges = selectHostBadges({
        hosts: [host("alpha", "Alpha"), host("beta", "Beta")],
        isLocalHost: none,
        localHostResolutionPending: true,
        enabled: true,
      });
      expect(badges.size).toBe(0);
    });
    test("reads unknown stored values as the defaults", () => {
      expect(parseHostAppearance({ color: "chartreuse", badgeDisplay: "loud" })).toEqual(defaultHostAppearance());
      expect(parseHostAppearance("nope")).toBe(null);
    });
  });

  describe("HostRegistry appearance", () => {
    beforeEach(async () => {
      await Storage.clear();
    });

    test("sets color, badge and names in memory, local and remote", async () => {
      const registry = new HostRegistry({ persist: false });
      expect(registry.entry(LOCAL_HOST_ID)?.appearance).toEqual(defaultHostAppearance());
      const remote = await registry.addRemote({ label: "Build box", url: "buildbox.local:3737" });
      expect(remote.appearance).toEqual(defaultHostAppearance());
      await registry.setHostColor(remote.id, "teal");
      await registry.setHostBadgeDisplay(remote.id, "icon");
      expect(registry.appearance(remote.id)).toEqual({ color: "teal", badgeDisplay: "icon" });
      expect(registry.entry(remote.id)?.url).toBe("ws://buildbox.local:3737/ws");
      await registry.setHostBadgeDisplay(LOCAL_HOST_ID, "name");
      await registry.renameHost(LOCAL_HOST_ID, "  Studio  ");
      expect(registry.entry(LOCAL_HOST_ID)).toMatchObject({ label: "Studio", appearance: { color: "none", badgeDisplay: "name" } });
      await registry.renameHost(LOCAL_HOST_ID, "");
      expect(registry.entry(LOCAL_HOST_ID)?.label).toBe("");
      expect(registry.appearance(LOCAL_HOST_ID).badgeDisplay).toBe("name");
      await registry.renameHost(remote.id, "CI");
      expect(registry.entry(remote.id)?.label).toBe("CI");
      await expect(registry.setHostColor("nope", "red")).rejects.toThrow("Unknown host.");
    });

    test("keeps them on this device across launches and forgets a removed host's", async () => {
      const first = new HostRegistry();
      await first.ready;
      const remote = await first.addRemote({ url: "10.0.0.7:3737", label: "Lab" });
      await first.setHostColor(remote.id, "amber");
      await first.renameHost(LOCAL_HOST_ID, "Desk");
      await first.setHostColor(LOCAL_HOST_ID, "violet");
      const second = new HostRegistry();
      await second.ready;
      expect(second.entry(remote.id)).toMatchObject({ label: "Lab", appearance: { color: "amber", badgeDisplay: null } });
      expect(second.entry(LOCAL_HOST_ID)).toMatchObject({ label: "Desk", appearance: { color: "violet", badgeDisplay: null } });
      await second.removeRemote(remote.id);
      expect(JSON.parse((await Storage.getItem("core.hostAppearance.v1"))!)[remote.id]).toBe(undefined);
    });
  });
});
