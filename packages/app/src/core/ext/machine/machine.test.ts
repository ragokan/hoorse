import { describe, expect, test } from "nsh/test";
import { mergeMachines, type HostListing } from "./machines";
import { fn, deferred, extReady, sleep, until } from "../test-support";
import { MachineIconCache } from "./icon-cache";
import { ownMac } from "./test-support";
import { SNAPSHOT_INTERVAL_MS, type MachineReading } from "./store";

describe("machines", () => {
  const devbox = "d".repeat(32);
  const mini = "a".repeat(32);
  const air = "b".repeat(32);

  function host(serverId: string, label: string, machines: HostListing["machines"]): HostListing {
    return { serverId, label, machines };
  }

  describe("mergeMachines", () => {
    test("shows a machine two hosts read once, through the first host in saved order", () => {
      const machines = mergeMachines([
        host("mini", "studio", [
          { id: mini, name: "studio", remote: null },
          { id: devbox, name: "buildbox", remote: "buildbox" },
        ]),
        host("air", "laptop", [
          { id: air, name: "Laptop", remote: null },
          { id: devbox, name: "devbox", remote: "devbox" },
        ]),
      ]);
      expect(machines.map(({ label, routes }) => [label, routes])).toEqual([
        ["studio", [{ serverId: "mini", remote: null }]],
        ["laptop", [{ serverId: "air", remote: null }]],
        [
          "buildbox",
          [
            { serverId: "mini", remote: "buildbox" },
            { serverId: "air", remote: "devbox" },
          ],
        ],
      ]);
      expect(machines[2]!.key).toBe("id:" + devbox);
    });

    test("prefers the machine's own daemon over a host that reads it over SSH", () => {
      const machines = mergeMachines([
        host("air", "laptop", [
          { id: air, name: "laptop", remote: null },
          { id: devbox, name: "buildbox", remote: "buildbox" },
        ]),
        host("box", "Dev box", [{ id: devbox, name: "buildbox", remote: null }]),
      ]);
      expect(machines).toHaveLength(2);
      expect(machines[1]).toMatchObject({
        key: "host:box",
        label: "Dev box",
        routes: [
          { serverId: "box", remote: null },
          { serverId: "air", remote: "buildbox" },
        ],
      });
      expect(machines[1]!.keys).toContain("ssh:air/buildbox");
    });

    test("matches by name only where an ID is missing", () => {
      const machines = mergeMachines([
        // Not listed yet, or its list failed: its own machine under its saved label.
        host("mini", "studio", null),
        host("air", "laptop", [
          { id: air, name: "laptop", remote: null },
          { id: mini, name: "dev@studio", remote: "dev@studio" },
          // Unreachable when listed: no ID yet.
          { id: null, name: "buildbox", remote: "buildbox" },
        ]),
        host("box", "other", [{ id: devbox, name: "buildbox.local", remote: null }]),
      ]);
      expect(machines.map(({ label, routes }) => [label, routes.length])).toEqual([
        ["studio", 2],
        ["laptop", 1],
        ["other", 2],
      ]);
      const twins = mergeMachines([
        host("one", "one", [{ id: mini, name: "box", remote: null }]),
        host("two", "two", [{ id: air, name: "box", remote: null }]),
      ]);
      expect(twins).toHaveLength(2);
    });

    test("keeps a selection key when a later list adds the machine's ID", () => {
      const before = mergeMachines([host("mini", "studio", null)]);
      const after = mergeMachines([host("mini", "studio", [{ id: mini, name: "x", remote: null }])]);
      expect(after[0]!.key).toBe(before[0]!.key);
      expect(after[0]!.keys).toContain("id:" + mini);
    });
  });
});

describe("machine icon cache", () => {
  test("reuses unchanged icons, then evicts by host and within each host", async () => {
    const cache = new MachineIconCache(2, 2);
    const fetch = fn(async () => ({ png: "cached" }));
    await cache.read("a", "1", fetch);
    await cache.read("a", "2", fetch);
    await cache.read("a", "1", fetch);
    expect(fetch.calls.length).toBe(2);
    await cache.read("a", "3", fetch);
    expect(cache.peek("a", "2")).toBeUndefined();
    await cache.read("b", "1", fetch);
    await cache.read("c", "1", fetch);
    expect(cache.peek("a", "1")).toBeUndefined();
    expect(cache.peek("b", "1")).toBe("cached");
  });

  test("shares a pending request and does not retain a temporary miss", async () => {
    const cache = new MachineIconCache();
    const result = deferred<{ png: null; retryable: true }>();
    const fetch = fn(() => result.promise);
    const a = cache.read("host", "key", fetch);
    const b = cache.read("host", "key", fetch);
    expect(a).toBe(b);
    expect(fetch.calls.length).toBe(1);
    result.resolve({ png: null, retryable: true });
    expect(await a).toBeUndefined();
    await expect(cache.read("host", "key", async () => ({ png: "available" }))).resolves.toBe(
      "available",
    );
    const missing = fn(async () => ({ png: null }));
    await cache.read("host", "missing", missing);
    await cache.read("host", "missing", missing);
    expect(missing.calls.length).toBe(1);
  });
});

describe("driven machine reads", () => {
  function firstGroup(reading: MachineReading) {
    return "snapshot" in reading ? reading.snapshot?.groups[0]?.name : undefined;
  }

  describe("machine, caller-driven", () => {
    test("start({ poll }) reads only on the caller's ticks; ticks join, follow the sort, and stop with it", async () => {
      const { core, ext } = await extReady();
      const monitor = ownMac(ext.daemon);
      const driven = { read: null as null | (() => Promise<boolean>), interval: 0, stops: 0 };
      const stop = monitor.start({
        poll: (read, intervalMs) => {
          driven.read = read;
          driven.interval = intervalMs;
          return () => driven.stops++;
        },
      });
      expect(driven.interval).toBe(SNAPSHOT_INTERVAL_MS);
      // No read of its own: the monitor's timer reads at once when it runs.
      await sleep(50);
      expect(ext.daemon.machineCalls).toBe(0);
      expect(monitor.reading().kind).toBe("loading");

      expect(await Promise.all([driven.read!(), monitor.tick()])).toEqual([true, true]);
      expect(ext.daemon.machineCalls).toBe(1);
      expect(firstGroup(monitor.reading())).toBe("Safari");
      await until(() => monitor.icons().size === 3, "the icons");

      // A new sort reads at once, without waiting for the caller.
      monitor.setSort("cpu");
      await until(() => firstGroup(monitor.reading()) === "opencode", "the cpu-sorted snapshot");
      expect(ext.daemon.machineCalls).toBe(2);

      stop();
      expect(driven.stops).toBe(1);
      expect(await driven.read!()).toBe(false);
      expect(ext.daemon.machineCalls).toBe(2);
      core.dispose();
    });

    test("a refused snapshot read is an error the caller's polling goes on from", async () => {
      const { core, ext } = await extReady();
      // The read is refused by name (unknown_schema): a thrown error at the daemon, not a
      // reading of its own, so the caller's polling goes on.
      const snapshotRead = ext.daemon.getMachineSnapshot.bind(ext.daemon);
      ext.daemon.getMachineSnapshot = async () => {
        ext.daemon.machineCalls++;
        throw Object.assign(new Error("Unknown request type: machine.snapshot.request"), {
          name: "DaemonRpcError",
          code: "unknown_schema",
        });
      };
      const monitor = ownMac(ext.daemon);
      const driven = { read: null as null | (() => Promise<boolean>) };
      const stop = monitor.start({ poll: (read) => void (driven.read = read) });
      expect(await driven.read!()).toBe(true);
      expect(monitor.reading().kind).toBe("error");
      expect((monitor.reading() as { snapshot: unknown }).snapshot).toBeNull();
      const calls = ext.daemon.machineCalls;
      expect(await driven.read!()).toBe(true);
      expect(ext.daemon.machineCalls).toBe(calls + 1);
      expect(monitor.reading().kind).toBe("error");

      ext.daemon.getMachineSnapshot = snapshotRead;
      monitor.resume();
      await until(() => monitor.reading().kind === "live", "the snapshot after resume");
      expect(await driven.read!()).toBe(true);
      stop();
      core.dispose();
    });
  });
});
