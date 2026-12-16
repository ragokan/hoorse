// Round-trip depth: as soon as the session list names its sessions, wave-2 work that needs
// nothing else (pending inputs and one location.get per distinct directory) is issued, without
// waiting for the active list, worktrees, projects, hidden projects or info to answer.
import { describe, expect, test } from "nsh/test";
import { buildFixture, FakeLink, FakeTransport } from "../fixtures";
import { deferred, sleep, until } from "../fixtures/test-helpers";
import type { HostEntry } from "../hosts/registry";
import { HostStore } from "./host-store";

const RPC = "/api/rpc/opencode-improved/";

describe("startup round-trip depth", () => {
  test("location.get per distinct directory and sessions.pending.list start right after the session list", async () => {
    const fake = new FakeTransport(buildFixture(1_700_000_000_000), { streamDelayMs: 1 });
    const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
    const link = new FakeLink(fake, { status: "offline", localServerId: fake.serverId });
    const host = new HostStore("local", () => entry, link);
    const gate = deferred<void>();
    const held = () => gate.promise.then(() => undefined);
    fake.addRoute(async (call) => {
      if (call.method !== "GET") return undefined;
      if (call.path === "/api/session/active" || call.path === "/api/location" || call.path === "/api/worktree") {
        await held();
        return undefined;
      }
      return undefined;
    });
    fake.addRpcHandler(async (method) => {
      if (method === "projects.list" || method === "projects.hidden.list" || method === "info.get" || method === "sessions.pending.list") {
        await held();
        return undefined;
      }
      return undefined;
    });
    const expectedDirs = [...new Set([...fake.sessions.values()].filter((session) => !session.time.archived).map((session) => session.location.directory))].sort();
    try {
      link.setStatus("online");
      await until(() => {
        const calls = fake.calls;
        const listIndex = calls.findIndex((call) => call.method === "GET" && call.path === "/api/session");
        const locations = calls.filter((call) => call.method === "GET" && call.path === "/api/location");
        const pending = calls.filter((call) => call.method === "POST" && call.path === RPC + "sessions.pending.list");
        return listIndex >= 0 && locations.length === expectedDirs.length && pending.length === 1;
      }, "location and pending calls before any other reply", 500);

      const calls = fake.calls;
      const listIndex = calls.findIndex((call) => call.method === "GET" && call.path === "/api/session");
      const locations = calls.filter((call) => call.method === "GET" && call.path === "/api/location");
      const pending = calls.find((call) => call.method === "POST" && call.path === RPC + "sessions.pending.list")!;
      expect(expectedDirs.length).toBeGreaterThan(1);
      expect(locations.map((call) => call.query?.["location[directory]"]).sort()).toEqual(expectedDirs);
      expect([...new Set(locations.map((call) => call.query?.["location[directory]"]))].sort()).toEqual(expectedDirs);
      expect(calls.indexOf(locations[0]!)).toBeGreaterThan(listIndex);
      expect(calls.indexOf(pending)).toBeGreaterThan(listIndex);
      // Worktrees still wait for the project ids from projects.list (held here).
      expect(calls.some((call) => call.method === "GET" && call.path === "/api/worktree")).toBe(false);
      // None of the held replies has been delivered: the phase is still syncing and no project arrived.
      expect(host.projects()).toEqual([]);
      expect(host.phase()).not.toBe("ready");
    } finally {
      gate.resolve();
      await sleep(10);
      host.dispose();
    }
  });
});
