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

// The stream answers its subscription with a `reset`, and a reset re-reads every snapshot. A host that
// had already read them when it came online read each twice, and the first reads' answers were dropped.
describe("first reads and the event stream", () => {
  const hiddenReads = (fake: FakeTransport) => fake.calls.filter((call) => call.path === RPC + "projects.hidden.list").length;
  const infoReads = (fake: FakeTransport) => fake.calls.filter((call) => call.path === RPC + "info.get").length;
  function connect(events: Parameters<FakeTransport["setEventsState"]>[0]) {
    const fake = new FakeTransport(buildFixture(1_700_000_000_000), { streamDelayMs: 1 });
    const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
    const link = new FakeLink(fake, { status: "offline", localServerId: fake.serverId });
    const host = new HostStore("local", () => entry, link);
    fake.setEventsState(events);
    return { fake, link, host };
  }

  test("a subscribing stream goes first: the reads wait for its reset and run once", async () => {
    const { fake, link, host } = connect({ status: "subscribing" });
    try {
      link.setStatus("online");
      await sleep(50);
      expect(infoReads(fake)).toBe(0);
      expect(hiddenReads(fake)).toBe(0);
      expect(fake.calls.some((call) => call.path === "/api/session")).toBe(false);
      expect(host.phase()).toBe("syncing");
      fake.setEventsState({ status: "live" });
      fake.frame({ type: "reset", reason: "reconnect" });
      await until(() => host.phase() === "ready", "the first sync", 2000);
      await sleep(50);
      expect(infoReads(fake)).toBe(1);
      expect(hiddenReads(fake)).toBe(1);
      expect(fake.calls.filter((call) => call.path === "/api/session" && call.query?.archived !== "true")).toHaveLength(1);
    } finally {
      host.dispose();
    }
  });

  test("a stream that fails or loses OpenCode leaves no frame to wait for: the reads go at once", async () => {
    for (const events of [{ status: "failed", error: { code: "bad_request", message: "refused" } }, { status: "upstream_down" }] as const) {
      const { fake, link, host } = connect({ status: "subscribing" });
      try {
        link.setStatus("online");
        await sleep(20);
        expect(infoReads(fake)).toBe(0);
        fake.setEventsState(events);
        await until(() => host.phase() === "ready", "the sync after the stream failed", 2000);
        expect(infoReads(fake)).toBe(1);
      } finally {
        host.dispose();
      }
    }
  });

  test("a live stream has no reset coming: the reads go at once, and a later reset reads again", async () => {
    const { fake, link, host } = connect({ status: "live" });
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      expect(infoReads(fake)).toBe(1);
      fake.frame({ type: "reset", reason: "reconnect" });
      await until(() => infoReads(fake) === 2, "the reset's read", 2000);
    } finally {
      host.dispose();
    }
  });

  test("after a drop the new stream's resumed frame releases the reads, once", async () => {
    const { fake, link, host } = connect({ status: "live" });
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      link.setStatus("offline");
      fake.setEventsState({ status: "disconnected" });
      link.setStatus("online");
      await sleep(50);
      expect(infoReads(fake)).toBe(1);
      fake.setEventsState({ status: "live" });
      fake.frame({ type: "resumed" });
      await until(() => infoReads(fake) === 2, "the read after the stream resumed", 2000);
      await sleep(50);
      expect(infoReads(fake)).toBe(2);
    } finally {
      host.dispose();
    }
  });
});
