import { afterEach, describe, expect, test as it, test } from "nsh/test";
import type { ProblemEntry } from "@hoorse/protocol/problem-log";
import { clearTargets, describeOccurrences, describeRetention, filterEntries, formatGroupsAsText, hostProblemGroup, sourceShowsHost, type HostLogsListing } from "./model";
import { extReady, until } from "../test-support";
import { clearProblems, hostLogs } from "./store";
import { disposeFixtureCores } from "../../fixtures";

afterEach(disposeFixtureCores);

describe("logs model", () => {
  function entry(overrides: Partial<ProblemEntry>): ProblemEntry {
    return {
      id: "p1",
      level: "error",
      source: "daemon",
      message: "Agent persistence failed",
      stack: "Error: ENOSPC\n    at save (agent-storage.ts:10:3)",
      count: 1,
      firstSeenAt: "2026-10-30T10:00:00.000Z",
      lastSeenAt: "2026-10-30T10:00:00.000Z",
      contexts: [{ at: "2026-10-30T10:00:00.000Z", fields: { agentId: "a1" } }],
      ...overrides,
    };
  }

  function listing(
    entries: ProblemEntry[] = [entry({ id: "e1" }), entry({ id: "w1", level: "warn" })],
  ): HostLogsListing {
    return { daemon: { entries, refused: 0, bytes: 0, maxBytes: 1 } };
  }

  describe("logs page model", () => {
    it("shows a host's daemon log as one group", () => {
      expect(
        hostProblemGroup({ serverId: "srv_mini", hostLabel: "studio", listing: listing() }),
      ).toMatchObject({ key: "srv_mini:daemon", title: "studio daemon", serverId: "srv_mini" });
    });

    it("filters by level", () => {
      const entries = [entry({ id: "e" }), entry({ id: "w", level: "warn" })];
      expect(filterEntries(entries, "all").map((item) => item.id)).toEqual(["e", "w"]);
      expect(filterEntries(entries, "warn").map((item) => item.id)).toEqual(["w"]);
    });

    it("reads the source filter", () => {
      expect(sourceShowsHost("all", "srv_one")).toBe(true);
      expect(sourceShowsHost("host:srv_one", "srv_one")).toBe(true);
      expect(sourceShowsHost("host:srv_one", "srv_two")).toBe(false);
    });

    it("clears a whole host, skips one whose logs aren't loaded, and deletes exact IDs under a level", () => {
      const shown = ["srv_mini", "srv_box"].map((serverId) => ({
        serverId,
        group: hostProblemGroup({ serverId, hostLabel: serverId, listing: listing() }),
      }));
      expect(clearTargets(shown)).toEqual([{ serverId: "srv_mini" }, { serverId: "srv_box" }]);
      expect(clearTargets([{ serverId: "srv_mini", group: null }])).toEqual([]);
      expect(clearTargets(shown, "warn")).toEqual([
        { serverId: "srv_mini", ids: ["w1"] },
        { serverId: "srv_box", ids: ["w1"] },
      ]);
      const errorsOnly = [
        {
          serverId: "srv_one",
          group: hostProblemGroup({
            serverId: "srv_one",
            hostLabel: "one",
            listing: listing([entry({ id: "e1" })]),
          }),
        },
      ];
      expect(clearTargets(errorsOnly, "warn")).toEqual([]);
    });

    it("copies every shown group with titles, stacks and contexts", () => {
      const text = formatGroupsAsText(
        [
          hostProblemGroup({
            serverId: "srv_mini",
            hostLabel: "studio",
            listing: listing([entry({})]),
          }),
          hostProblemGroup({ serverId: "srv_box", hostLabel: "ragbox", listing: listing([]) }),
        ],
        new Date("2026-10-30T12:00:00Z"),
      );
      expect(text).toContain("Hoorse problem log, copied 2026-10-30T12:00:00.000Z");
      expect(text).toContain("== studio daemon ==\n\n[error] daemon: Agent persistence failed");
      expect(text).toContain("Error: ENOSPC\n    at save (agent-storage.ts:10:3)");
      expect(text).toContain("agentId=a1");
      expect(text).not.toContain("ragbox daemon");
    });

    it("says how often a problem happened", () => {
      const now = new Date("2026-10-30T12:00:00Z");
      expect(describeOccurrences(entry({}), now)).toMatch(/^Once, /);
      expect(describeOccurrences(entry({ count: 4 }), now)).toMatch(/^4 times, last .+, first .+$/);
    });
  });

  describe("describeRetention", () => {
    it("states the retention the hosts apply and does not claim nothing expires", () => {
      const text = describeRetention();
      expect(text).toContain("A warning goes 7 days after it last happened, an error 30 days after;");
      expect(text).not.toMatch(/nothing expires/i);
    });
  });
});

describe("logs store", () => {
  describe("logs", () => {
    test("lists the daemon's own log, deletes and clears it", async () => {
      const { core, host, ext } = await extReady();
      const logs = hostLogs(host);
      const release = logs.retain();
      await until(() => logs.fresh(), "the logs read");
      const listing = logs.state().data!;
      expect(listing.daemon.entries.map((entry) => entry.id)).toEqual(["prb_daemon_1", "prb_daemon_2"]);
      const group = hostProblemGroup({ serverId: host.id, hostLabel: "studio", listing });
      expect(group.title).toBe("studio daemon");
      await logs.delete(["prb_daemon_1"]);
      expect(logs.state().data!.daemon.entries.map((entry) => entry.id)).toEqual(["prb_daemon_2"]);
      await logs.delete(["prb_daemon_2"]);
      expect(logs.state().data!.daemon.entries).toEqual([]);
      ext.daemon.logs.daemon.entries = [...ext.daemon.logs.daemon.entries];
      await logs.clear({});
      expect(logs.state().data!.daemon.entries).toEqual([]);
      release();
    });

    test("a level clear deletes the shown ids from the daemon's log", async () => {
      const { core, host, ext } = await extReady();
      const logs = hostLogs(host);
      const listing = await logs.load();
      const [target] = clearTargets([{ serverId: host.id, group: hostProblemGroup({ serverId: host.id, hostLabel: "x", listing }) }], "warn");
      expect(target).toEqual({ serverId: host.id, ids: ["prb_daemon_2"] });
      await logs.clear(target!);
      expect(ext.daemon.logs.daemon.entries.map((entry) => entry.id)).toEqual(["prb_daemon_1"]);
    });

    test("clears across hosts and reports the failures by host label", async () => {
      const { core, host } = await extReady();
      const logs = hostLogs(host);
      await clearProblems([{ serverId: "local" }], () => ({ logs, label: "studio" }));
      expect((await logs.load()).daemon.entries).toEqual([]);
      await expect(
        clearProblems([{ serverId: "local" }, { serverId: "gone" }], (serverId) =>
          serverId === "local" ? { logs, label: "studio" } : undefined,
        ),
      ).rejects.toThrow("gone: Host is not connected. Other selected logs were still processed.");
    });

    test("reload re-reads an already-loaded host and a failure marks it stale (not clearable)", async () => {
      const { core, host, ext } = await extReady();
      const logs = hostLogs(host);
      const release = logs.retain();
      await until(() => logs.fresh(), "the logs read");
      let reads = 0;
      const list = ext.daemon.listDaemonLogs.bind(ext.daemon);
      ext.daemon.listDaemonLogs = async () => {
        reads += 1;
        return list();
      };
      await logs.reload();
      expect(reads).toBe(1);
      expect(logs.fresh()).toBe(true);

      ext.daemon.listDaemonLogs = async () => {
        reads += 1;
        throw new Error("daemon logs offline");
      };
      await expect(logs.reload()).rejects.toThrow("daemon logs offline");
      expect(logs.fresh()).toBe(false);
      expect(logs.state().phase).toBe("error");
      // The shown entries are kept for display, but the host no longer reads clearable.
      expect(logs.state().data!.daemon.entries.map((entry) => entry.id)).toEqual(["prb_daemon_1", "prb_daemon_2"]);
      const [target] = clearTargets(
        [{ serverId: host.id, group: logs.fresh() ? hostProblemGroup({ serverId: host.id, hostLabel: "x", listing: logs.state().data! }) : null }],
        "all",
      );
      expect(target).toBeUndefined();
      release();
    });
  });
});
