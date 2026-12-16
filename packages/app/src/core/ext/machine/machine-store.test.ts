import { describe, expect, test } from "nsh/test";
import { extReady, sleep, until } from "../test-support";
import { machineBytes, machineUptime } from "./format";
import { ownMac } from "./test-support";
import { MachineMonitor, visibleIconKeys, listHostMachines, machineListings, resetMachineListings, type MachineReading } from "./store";
import { createFixtureCore, fixtureLink } from "../../fixtures";
import { fixtureMachineSnapshot, withExtFixtures } from "../fixtures";
import { mergeMachines, type MachineRoute } from "./machines";

describe("machine store", () => {
  // A caller that reads once, when the monitor starts.
  const once = { poll: (read: () => Promise<boolean>) => void read() };

  describe("machine", () => {
    test("reads while started, loads the group icons, and re-reads on a sort change", async () => {
      const { core, host, ext } = await extReady();
      const monitor = ownMac(ext.daemon);
      const stop = monitor.start(once);
      await until(() => monitor.reading().kind === "live", "the first snapshot");
      const reading = monitor.reading() as Extract<ReturnType<typeof monitor.reading>, { kind: "live" }>;
      expect(reading.snapshot.groups[0]!.name).toBe("Safari");
      await until(() => monitor.icons().size === 3, "the icons");
      expect(ext.daemon.iconCalls).toBe(3);
      monitor.setSort("cpu");
      await until(
        () => monitor.reading().kind === "live" && (monitor.reading() as typeof reading).snapshot.groups[0]!.name === "opencode",
        "the cpu-sorted snapshot",
      );
      // Cached icons are not fetched again.
      expect(ext.daemon.iconCalls).toBe(3);
      stop();
      const calls = ext.daemon.machineCalls;
      await sleep(50);
      expect(ext.daemon.machineCalls).toBe(calls);
      core.dispose();
    });

    test("a refused snapshot read is an error reading; a failed read keeps the last snapshot", async () => {
      const { core, host, ext } = await extReady();
      // The read is refused by name (unknown_schema, thrown at the live boundary): an error
      // reading with no snapshot, the ordinary read-failure path.
      const snapshotRead = ext.daemon.getMachineSnapshot.bind(ext.daemon);
      ext.daemon.getMachineSnapshot = async () => {
        ext.daemon.machineCalls++;
        throw Object.assign(new Error("Unknown request type: machine.snapshot.request"), {
          name: "DaemonRpcError",
          code: "unknown_schema",
        });
      };
      const refusedMonitor = ownMac(ext.daemon);
      const stopRefused = refusedMonitor.start(once);
      await until(() => refusedMonitor.reading().kind === "error", "the error reading");
      expect((refusedMonitor.reading() as { snapshot: unknown }).snapshot).toBeNull();
      stopRefused();
      ext.daemon.getMachineSnapshot = snapshotRead;
      const monitor = ownMac(ext.daemon);
      const stop = monitor.start(once);
      await until(() => monitor.reading().kind === "live", "the first snapshot");
      ext.daemon.machineMode = "error";
      monitor.resume();
      await until(() => monitor.reading().kind === "error", "the failed read");
      expect((monitor.reading() as { snapshot: unknown }).snapshot).not.toBeNull();
      stop();
      core.dispose();
    });

    test("formats sizes, uptime and icon keys", () => {
      expect(machineBytes(1536)).toBe("2 KB");
      expect(machineBytes(1536, 1)).toBe("1.5 KB");
      expect(machineBytes(41_000_000_000)).toBe("38.2 GB");
      expect(machineUptime(3 * 86_400 + 4 * 3_600)).toBe("3 days, 04:00");
      expect(visibleIconKeys([{ iconKey: "b" }, { iconKey: null }, { iconKey: "a" }] as never)).toBe("a,b");
    });
  });
});

describe("machine routes", () => {
  const DEVBOX = "d".repeat(32);
  const LOCAL_ROUTE: MachineRoute = { serverId: "local", remote: "devbox" };
  const BOX_ROUTE: MachineRoute = { serverId: "buildbox", remote: "devbox" };
  const TIMED_OUT = "Cannot reach devbox: connection timed out";
  const REFUSED = "devbox refused this Mac's SSH key";

  async function twoHosts() {
    const core = createFixtureCore({ streamDelayMs: 1 });
    const fixtures = withExtFixtures(core);
    const boxLink = fixtureLink(core, "buildbox");
    // The fixture drops Build box once it has synced; bring it back online after that.
    await until(() => boxLink.status() === "offline", "Build box synced");
    boxLink.setStatus("online");
    const local = fixtures.get("local")!.daemon;
    const box = fixtures.get("buildbox")!.daemon;
    const daemons = (id: string) => (id === "local" ? local : id === "buildbox" ? box : null);
    const devbox = { ...fixtureMachineSnapshot("memory"), model: "Mac mini (M6)" };
    local.remoteMachines.set("devbox", { snapshot: null, reason: TIMED_OUT });
    box.remoteMachines.set("devbox", { snapshot: devbox, reason: null });
    return { core, local, box, boxLink, daemons };
  }

  /** A monitor the test drives (`start({ poll })`), reading only on `tick()`. */
  function driven(monitor: MachineMonitor) {
    return monitor.start({ poll: () => undefined });
  }

  function live(reading: MachineReading) {
    return reading.kind === "live" ? { model: reading.snapshot.model, route: reading.route } : reading;
  }

  describe("a Mac read through its routes", () => {
    test("reads through the first route that answers, then asks that route first", async () => {
      const { core, local, box, daemons } = await twoHosts();
      const monitor = new MachineMonitor("id:" + DEVBOX, [LOCAL_ROUTE, BOX_ROUTE], daemons);
      const stop = driven(monitor);
      expect(await monitor.tick()).toBe(true);
      expect(live(monitor.reading())).toEqual({ model: "Mac mini (M6)", route: BOX_ROUTE });
      expect([local.remoteCalls, box.remoteCalls]).toEqual([["devbox"], ["devbox"]]);
      // The host that can't reach it isn't asked again while the other answers.
      expect(await monitor.tick()).toBe(true);
      expect([local.remoteCalls.length, box.remoteCalls.length]).toEqual([1, 2]);
      // No own machine.snapshot reads: neither route is a host's own Mac.
      expect([local.machineCalls, box.machineCalls]).toEqual([0, 0]);
      stop();
      core.dispose();
    });

    test("is offline only when every connected route says why, each host's reason in the order asked", async () => {
      const { core, box, boxLink, daemons } = await twoHosts();
      const monitor = new MachineMonitor("id:" + DEVBOX, [LOCAL_ROUTE, BOX_ROUTE], daemons);
      const stop = driven(monitor);
      await monitor.tick();
      box.remoteMachines.set("devbox", { snapshot: null, reason: REFUSED });
      // Offline still polls: the Mac may come back.
      expect(await monitor.tick()).toBe(true);
      expect(monitor.reading()).toEqual({
        kind: "offline",
        reasons: [
          { route: BOX_ROUTE, reason: REFUSED },
          { route: LOCAL_ROUTE, reason: TIMED_OUT },
        ],
      });
      // A host that isn't connected is skipped: only the connected route's reason.
      boxLink.setStatus("offline");
      await monitor.tick();
      expect(monitor.reading()).toEqual({ kind: "offline", reasons: [{ route: LOCAL_ROUTE, reason: TIMED_OUT }] });
      stop();
      core.dispose();
    });

    test("a failed read shows the error with its route and keeps the last snapshot", async () => {
      const { core, box, daemons } = await twoHosts();
      const monitor = new MachineMonitor("id:" + DEVBOX, [BOX_ROUTE], daemons);
      const stop = driven(monitor);
      await monitor.tick();
      expect(monitor.reading().kind).toBe("live");
      box.remoteMachines.delete("devbox");
      expect(await monitor.tick()).toBe(true);
      const reading = monitor.reading();
      expect(reading.kind).toBe("error");
      expect(reading.kind === "error" && reading.route).toEqual(BOX_ROUTE);
      expect(reading.kind === "error" && reading.snapshot?.model).toBe("Mac mini (M6)");
      stop();
      core.dispose();
    });

    test("a read that never answers ends as an error reading, not a spinner, and the next read goes on", async () => {
      const { core, box, daemons } = await twoHosts();
      let calls = 0;
      box.getRemoteMachineSnapshot = () => (++calls === 1 ? new Promise(() => {}) : Promise.resolve({ snapshot: null, reason: REFUSED }));
      const monitor = new MachineMonitor("id:" + DEVBOX, [BOX_ROUTE], daemons, () => true, 30);
      const stop = driven(monitor);
      expect(monitor.reading().kind).toBe("loading");
      expect(await monitor.tick()).toBe(true);
      expect(monitor.reading()).toEqual({ kind: "error", snapshot: null, route: BOX_ROUTE });
      expect(await monitor.tick()).toBe(true);
      expect(monitor.reading().kind).toBe("offline");
      stop();
      core.dispose();
    });

    test("new routes start again from the first", async () => {
      const { core, local, box, daemons } = await twoHosts();
      const monitor = new MachineMonitor("id:" + DEVBOX, [LOCAL_ROUTE, BOX_ROUTE], daemons);
      const stop = driven(monitor);
      await monitor.tick();
      expect([local.remoteCalls.length, box.remoteCalls.length]).toEqual([1, 1]);
      // The same routes again change nothing; new ones read at once, from the first.
      monitor.setRoutes([LOCAL_ROUTE, BOX_ROUTE]);
      expect([local.remoteCalls.length, box.remoteCalls.length]).toEqual([1, 1]);
      monitor.setRoutes([LOCAL_ROUTE, { serverId: "buildbox", remote: "devbox" }, { serverId: "gone", remote: "devbox" }]);
      await until(() => box.remoteCalls.length === 2, "the read on the new routes");
      expect(local.remoteCalls.length).toBe(2);
      stop();
      core.dispose();
    });

    test("each connected host lists its Macs; a host whose list fails lists null (its own machine still shows)", async () => {
      resetMachineListings();
      const { core, local, box, boxLink, daemons } = await twoHosts();
      box.machines = "error";
      listHostMachines(["local", "buildbox"], daemons);
      await until(() => machineListings().has("local") && box.listCalls === 1, "the local list and the failed ask");
      expect(machineListings().get("local")).toEqual(local.machines as never);
      expect(machineListings().get("buildbox")).toBeNull();
      // A null listing synthesizes the host's own machine under its saved label (mergeMachines).
      expect(
        mergeMachines([{ serverId: "buildbox", label: "Build box", machines: machineListings().get("buildbox") ?? null }]),
      ).toMatchObject([{ key: "host:buildbox", label: "Build box", routes: [{ serverId: "buildbox", remote: null }] }]);
      // A host that isn't connected isn't asked, and keeps its last list (here: still null).
      boxLink.setStatus("offline");
      listHostMachines(["local", "buildbox"], daemons);
      await until(() => local.listCalls === 2, "the local host asked again");
      expect(box.listCalls).toBe(1);
      expect(machineListings().get("buildbox")).toBeNull();
      resetMachineListings();
      core.dispose();
    });
  });
});
