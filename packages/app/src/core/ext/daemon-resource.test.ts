import { describe, expect, test } from "nsh/test";
import type { DaemonClient } from "../client/daemon-client";
import { liveExtDaemon } from "./daemon";
import { ExtResource, HostResources } from "./resource";
import { deferred, extReady, sleep, until } from "./test-support";

describe("ext daemon", () => {
  /** The refusal a daemon that does not know a request answers (unknown_schema). */
  const refused = () =>
    Object.assign(new Error("Unknown request type"), { name: "DaemonRpcError", code: "unknown_schema" });

  function daemonWith(replies: { snapshot: unknown; list: unknown; opendesign: unknown }) {
    const client = {
      isConnected: true,
      getMachineSnapshot: async () => replies.snapshot as never,
      listMachines: async () => replies.list as never,
      getOpenDesignUsage: async () => replies.opendesign as never,
    };
    return liveExtDaemon(() => client as unknown as DaemonClient);
  }

  async function thrownCode(read: Promise<unknown>): Promise<unknown> {
    try {
      await read;
    } catch (error) {
      return (error as { code?: unknown }).code;
    }
    return null;
  }

  describe("liveExtDaemon", () => {
    test("lets a client refusal propagate for snapshot, list and quota", async () => {
      const client = {
        isConnected: true,
        getMachineSnapshot: async () => { throw refused(); },
        listMachines: async () => { throw refused(); },
        getOpenDesignUsage: async () => { throw refused(); },
      };
      const daemon = liveExtDaemon(() => client as unknown as DaemonClient);
      expect(await thrownCode(daemon.getMachineSnapshot("memory"))).toBe("unknown_schema");
      expect(await thrownCode(daemon.listMachines())).toBe("unknown_schema");
      expect(await thrownCode(daemon.getOpenDesignUsage())).toBe("unknown_schema");
    });

    test("passes the current replies through, a null snapshot and a null quota included", async () => {
      const daemon = daemonWith({
        snapshot: { kind: "snapshot", snapshot: null },
        list: { kind: "machines", machines: [] },
        opendesign: { kind: "quota", quota: null },
      });
      expect(await daemon.getMachineSnapshot("memory")).toEqual({ kind: "snapshot", snapshot: null });
      expect(await daemon.listMachines()).toEqual({ kind: "machines", machines: [] });
      expect(await daemon.getOpenDesignUsage()).toEqual({ kind: "quota", quota: null });
    });
  });
});

describe("ext resource", () => {
  describe("ExtResource", () => {
    test("reads only while retained and connected, and keeps its value across a disconnect", async () => {
      let reads = 0;
      const resource = new ExtResource("probe", async () => ++reads);
      resource.setConnected(true);
      expect(reads).toBe(0);
      const release = resource.retain();
      await until(() => resource.phase() === "ready", "the first read");
      expect(resource.data()).toBe(1);
      resource.setConnected(false);
      expect(resource.state()).toEqual({ phase: "disconnected", data: 1 });
      resource.setConnected(true);
      await until(() => resource.data() === 2, "a read after reconnecting");
      release();
      resource.invalidate();
      await sleep(20);
      expect(reads).toBe(2);
    });

    test("a kept value shows at once, even while the host is away, and the first answer replaces and keeps it", async () => {
      const saved: number[] = [];
      let dropped: (() => void) | undefined;
      const kept = {
        load: async () => 7,
        save: (value: number) => void saved.push(value),
        dropped: (listener: () => void) => ((dropped = listener), () => {}),
      };
      let reads = 0;
      const resource = new ExtResource("probe", async () => 100 + ++reads, kept);
      await until(() => resource.data() === 7, "the kept value");
      // Offline: shown, not current, never read.
      expect(resource.state()).toEqual({ phase: "disconnected", data: 7 });
      resource.setConnected(true);
      const release = resource.retain();
      await until(() => resource.phase() === "ready", "the first answer");
      expect(resource.data()).toBe(101);
      expect(saved).toEqual([101]);
      // An answer is not taken back when the cache is dropped.
      dropped!();
      expect(resource.data()).toBe(101);
      release();
    });

    test("a warm start shows the kept value while the read is still pending, then reconciles to the answer", async () => {
      const reply = deferred<string>();
      const resource = new ExtResource<string>("probe", () => reply.promise, { load: async () => "kept", save: () => {} });
      resource.setConnected(true);
      const release = resource.retain();
      await until(() => resource.data() === "kept", "the kept value");
      // The host has not answered: the value is on screen and a read is running.
      expect(resource.phase()).toBe("loading");
      reply.resolve("fresh");
      await until(() => resource.phase() === "ready", "the answer");
      expect(resource.data()).toBe("fresh");
      release();
    });

    test("a kept value nobody has answered for is taken off the screen when the cache is dropped", async () => {
      let dropped: (() => void) | undefined;
      const resource = new ExtResource<string>("probe", async () => "fresh", {
        load: async () => "alex's",
        save: () => {},
        dropped: (listener) => ((dropped = listener), () => {}),
      });
      await until(() => resource.data() === "alex's", "the kept value");
      dropped!();
      expect(resource.data()).toBeUndefined();
    });

    test("an invalidation during a read runs it again instead of publishing a stale value", async () => {
      const replies = [deferred<string>(), deferred<string>()];
      let call = 0;
      const resource = new ExtResource("probe", () => replies[call++]!.promise);
      resource.setConnected(true);
      const release = resource.retain();
      resource.invalidate();
      replies[0]!.resolve("stale");
      await until(() => call === 2, "the second read");
      expect(resource.phase()).toBe("loading");
      replies[1]!.resolve("fresh");
      await until(() => resource.phase() === "ready", "the settled read");
      expect(resource.data()).toBe("fresh");
      release();
    });

    test("a read that fails after an invalidation during it runs again instead of reporting the failure", async () => {
      // A todo scan of a rewind: the stage's read finds no boundary once the commit cut it, and the commit's event came
      // while that read ran.
      const replies = [deferred<string>(), deferred<string>()];
      let call = 0;
      const resource = new ExtResource("probe", () => replies[call++]!.promise);
      resource.setConnected(true);
      const release = resource.retain();
      resource.invalidate();
      replies[0]!.reject(new Error("Could not locate the session rewind boundary."));
      await until(() => call === 2, "the second read");
      expect(resource.phase()).toBe("loading");
      replies[1]!.resolve("fresh");
      await until(() => resource.phase() === "ready", "the settled read");
      expect(resource.data()).toBe("fresh");
      release();
    });

    test("overlapping changes with no value yet keep the read pending, not failed", async () => {
      // Each of the three attempts is invalidated while it is in flight: an overlap is not a failure.
      const replies: ReturnType<typeof deferred<string>>[] = [];
      const resource = new ExtResource("probe", () => {
        replies.push(deferred<string>());
        return replies[replies.length - 1]!.promise;
      });
      resource.setConnected(true);
      const release = resource.retain();
      for (let attempt = 1; attempt <= 3; attempt++) {
        await until(() => replies.length === attempt, `read ${attempt}`);
        resource.invalidate();
        replies[attempt - 1]!.resolve("stale");
      }
      await sleep(20);
      expect(resource.phase()).toBe("loading");
      release();
    });

    test("keeps the data and reports the failure; load() rejects with it", async () => {
      let fail = false;
      const resource = new ExtResource("probe", async () => {
        if (fail) throw Object.assign(new Error("refused"), { code: "access_denied" });
        return "ok";
      });
      resource.setConnected(true);
      expect(await resource.load()).toBe("ok");
      fail = true;
      const release = resource.retain();
      await resource.refresh();
      expect(resource.phase()).toBe("error");
      expect(resource.data()).toBe("ok");
      expect((resource.error() as Error).message).toBe("refused");
      await expect(resource.load()).rejects.toThrow("refused");
      release();
    });

    test("a resumed stream keeps a current value; a seed shows until the first read", async () => {
      let reads = 0;
      const resource = new ExtResource("probe", async () => ++reads);
      resource.seed(41);
      expect(resource.state()).toEqual({ phase: "ready", data: 41 });
      resource.setConnected(true);
      const release = resource.retain();
      await until(() => resource.data() === 1, "the first read replacing the seed");
      resource.setConnected(false);
      resource.resume();
      expect(resource.state()).toEqual({ phase: "ready", data: 1 });
      expect(reads).toBe(1);
      release();
    });
  });

  describe("HostResources", () => {
    test("follows the link, reads again on matching events and resets, and leases folders", async () => {
      const { core, host, ext, link } = await extReady();
      let reads = 0;
      const resource = new ExtResource("probe", async () => ++reads);
      const binding = new HostResources(host, [resource], { events: new Set(["probe.changed"]), folders: () => ["/tmp/probe"] });
      const release = binding.retain();
      await until(() => resource.data() === 1, "the first read");
      expect(host.events.demand().folders).toContain("/tmp/probe");
      ext.emit("unrelated.event");
      ext.emit("probe.changed");
      await until(() => resource.data() === 2, "a read after the event");
      ext.transport.frame({ type: "reset", reason: "restart" });
      await until(() => resource.data() === 3, "a read after a reset");
      link.setStatus("offline");
      expect(resource.phase()).toBe("disconnected");
      link.setStatus("online");
      await until(() => resource.data() === 4, "a read after reconnecting");
      release();
      expect(host.events.demand().folders).not.toContain("/tmp/probe");
      core.dispose();
    });
  });
});
