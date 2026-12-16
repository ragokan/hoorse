// Session pins (client side): pinned chats lead in every
// grouping and sort, newest pin first, with the rest keeping their order; an archived chat is never pinned;
// Pin shows only once a pins snapshot has arrived, and a subscription error keeps the last pins; a reconnect
// re-subscribes and a removed host takes its pins with it. Runs the real HostStore over the in-memory FakeTransport.
import { describe, expect, test } from "nsh/test";
import type { SessionNode } from "../model/tree";
import { buildFixture, createFixtureCore, FakeCallError, FakeLink, FakeTransport, fixtureIds, fixtureLink, fixtureTransport } from "../fixtures";
import { testNode } from "../fixtures/test-helpers";
import { MAX_PINS } from "../fixtures/fake-transport";
import { buildSidebarProjects, buildStatusGroups, createSidebarModel, SidebarPrefs, splitPinned, type SidebarModel } from "./sidebar";
import { coreFromStores, type Core } from "../core";
import { HostStore } from "./host-store";
import { sessionDoneStay } from "../model/status";

async function until(condition: () => boolean, what: string, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const NOW = Date.now();
const ids = (nodes: readonly SessionNode[]) => nodes.map((node) => node.session.id);

describe("splitPinned", () => {
  test("pinned chats lead, newest pin first, and the rest keep their order", () => {
    // The split gets a list already sorted: a status group's rows and a project's rows both reach it in their
    // own order, and that order must survive below the pins.
    const running = testNode("running");
    const needsInput = testNode("needs-input");
    const idle = testNode("idle");
    const done = testNode("done");
    const failed = testNode("failed");
    const waiting = testNode("waiting");
    const list = [running, needsInput, idle, done, failed, waiting];
    const pins = new Map([
      ["needs-input", 30],
      ["done", 50],
      ["failed", 40],
    ]);
    const pinnedAt = (entry: SessionNode) => pins.get(entry.session.id) ?? null;
    const { pinned, rest } = splitPinned(list, pinnedAt);
    // Whatever their status, the pinned ones lead, by pin time rather than by status or list order.
    expect(ids(pinned)).toEqual(["done", "failed", "needs-input"]);
    expect(ids(rest)).toEqual(["running", "idle", "waiting"]);
    const none = splitPinned(list, () => null);
    expect(none.pinned).toEqual([]);
    expect(ids(none.rest)).toEqual(ids(list));
    // The manual sort hands over another order; only the rows below the pins follow it.
    const manual = [waiting, idle, running, failed, done, needsInput];
    expect(ids(splitPinned(manual, pinnedAt).rest)).toEqual(["waiting", "idle", "running"]);
    // The same pin time: the session ids settle it.
    expect(ids(splitPinned([testNode("b"), testNode("a")], () => 1).pinned)).toEqual(["a", "b"]);
  });
});

async function pinned(options: { pins?: { sessionID: string; pinnedAt: number }[]; version?: string } = {}) {
  const core = createFixtureCore({ now: NOW, streamDelayMs: 1, version: options.version });
  // The daemon's pins before the host subscribes (the subscription's snapshot reads them after a beat).
  fixtureTransport(core).pins = (options.pins ?? []);
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host to sync");
  await until(() => host.pinsSupported(), "the pins snapshot");
  return { core, host };
}

/** Every project's rows of a Core, as the model lists them without pins. */
function projectsOf(core: Core): SessionNode[] {
  return buildSidebarProjects(core.hosts()).projects.flatMap((project) => project.nodes);
}

/** The sidebar model over a Core, as the sidebar builds it. */
function model(core: Core): SidebarModel {
  return createSidebarModel(core);
}

describe("session pins", () => {
  test("a host's pins come from its daemon, and an archived chat is never pinned", async () => {
    const { core, host } = await pinned({ pins: [{ sessionID: fixtureIds.idle, pinnedAt: 5 }, { sessionID: fixtureIds.archived, pinnedAt: 6 }] });
    // The daemon clears a pin on the archive event; until that lands the row still must not pin.
    expect(host.sessionPinnedAt(fixtureIds.archived)).toBeNull();
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(5);
    expect(host.sessionPinnedAt(fixtureIds.working)).toBeNull();
    // Rows never list archived sessions (the tree hides them), so stand them in as nodes.
    const archived = testNode(fixtureIds.archived, [], { time: { created: 1, updated: 1, archived: 2 } });
    const live = testNode(fixtureIds.idle);
    const split = splitPinned([archived, live], (entry) => host.sessionPinnedAt(entry.session.id));
    expect(ids(split.pinned)).toEqual([fixtureIds.idle]);
    expect(ids(split.rest)).toEqual([fixtureIds.archived]);
    core.dispose();
  });

  test("pinned rows lead the status groups and the project rows, and the unpinned order is unchanged", async () => {
    // Idle and Working are of different statuses; the done chat is on the local host too, as the fixture
    // lists every session there. The buildbox host has no pins, so its rows stay below by their own order.
    const { core, host } = await pinned({
      pins: [{ sessionID: fixtureIds.idle, pinnedAt: 10 }, { sessionID: fixtureIds.working, pinnedAt: 20 }],
    });
    const model_ = model(core);
    await until(() => model_.statusGroups()[0]?.key === "pinned", "the pinned group");
    const groups = model_.statusGroups();
    expect(groups[0]).toMatchObject({ key: "pinned", label: "Pinned" });
    // Newest pin first, whatever the status: Working was pinned after Idle.
    expect(ids(groups[0]!.nodes)).toEqual([fixtureIds.working, fixtureIds.idle]);
    // The status groups below keep their rows and their order; neither pinned chat is in them.
    const rest = groups.slice(1).flatMap((group) => group.nodes);
    expect(rest.some((node) => node.session.id === fixtureIds.idle || node.session.id === fixtureIds.working)).toBe(false);
    // Unpinned, every row sits in its status group in the order it had before (the pure grouping without pins).
    await fixtureTransport(core).setPins([]);
    await until(() => model_.statusGroups()[0]?.key !== "pinned", "the pinned group to go");
    const plain = buildStatusGroups(
      projectsOf(core),
      (node) => model_.bucket(node),
    );
    expect(model_.statusGroups().map((group) => ({ key: group.key, ids: ids(group.nodes) }))).toEqual(
      plain.map((group) => ({ key: group.key, ids: ids(group.nodes) })),
    );
    expect(ids(model_.pinned())).toEqual([]);
    await fixtureTransport(core).setPins([
      { sessionID: fixtureIds.idle, pinnedAt: 10 },
      { sessionID: fixtureIds.working, pinnedAt: 20 },
    ]);
    await until(() => model_.pinned().length === 2, "the pins back");
    // Each project keeps its other rows in order, and the pinned list stands apart.
    const projects = model_.projects();
    expect(projects.flatMap((project) => project.nodes).some((node) => node.session.id === fixtureIds.idle || node.session.id === fixtureIds.working)).toBe(false);
    expect(ids(model_.pinned())).toEqual([fixtureIds.working, fixtureIds.idle]);
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(10);
    // Host grouping: the buildbox host's daemon keeps no pins here, and its rows stay where they were.
    const hosts = model_.pinned().map((node) => node.serverId);
    expect(hosts).toEqual(["local", "local"]);
    core.dispose();
  });

  test("pinning and unpinning go through the daemon, which publishes the change", async () => {
    const { core, host } = await pinned();
    const model_ = model(core);
    expect(ids(model_.pinned())).toEqual([]);
    await host.setPin(fixtureIds.needsAnswer, true);
    expect(fixtureTransport(core).pinRequests).toEqual([[fixtureIds.needsAnswer, true]]);
    expect(host.sessionPinnedAt(fixtureIds.needsAnswer)).toBe(1);
    await until(() => ids(model_.pinned()).join() === fixtureIds.needsAnswer, "the pinned row");
    await host.setPin(fixtureIds.needsAnswer, false);
    expect(host.sessionPinnedAt(fixtureIds.needsAnswer)).toBeNull();
    expect(fixtureTransport(core).pinRequests.at(-1)).toEqual([fixtureIds.needsAnswer, false]);
    await until(() => model_.pinned().length === 0, "the row to leave");
    core.dispose();
  });

  test("pinning a pinned chat keeps its place, and the daemon refuses a pin past its bound (45d49541c5)", async () => {
    const { core, host } = await pinned();
    const model_ = model(core);
    await host.setPin(fixtureIds.idle, true);
    await host.setPin(fixtureIds.working, true);
    await until(() => ids(model_.pinned()).length === 2, "both pins");
    expect(ids(model_.pinned())).toEqual([fixtureIds.working, fixtureIds.idle]);
    const idleAt = host.sessionPinnedAt(fixtureIds.idle);
    // A second device pins the older chat again: it stays where it was, not newest.
    await host.setPin(fixtureIds.idle, true);
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(idleAt);
    expect(ids(model_.pinned())).toEqual([fixtureIds.working, fixtureIds.idle]);
    // The daemon bounds the pins at MAX_PINS and answers a further one with an error; a pinned chat can still be pinned again.
    const transport = fixtureTransport(core);
    transport.setPins(Array.from({ length: MAX_PINS }, (_, index) => ({ sessionID: `ses_bound_${index}`, pinnedAt: 100 + index })));
    await expect(host.setPin(fixtureIds.needsAnswer, true)).rejects.toThrow("Pin at most 20 chats");
    await host.setPin("ses_bound_3", true);
    expect(transport.pins.length).toBe(MAX_PINS);
    core.dispose();
  });

  test("Move uses the merged order, even with tied pins on separate hosts and one legacy neighbour", async () => {
    const hosts = [fixtureIds.idle, fixtureIds.working, fixtureIds.needsAnswer].map((sessionID, i) => {
      const id = "host" + i;
      const transport = new FakeTransport(buildFixture(), { serverId: id });
      transport.pins = [{ sessionID, pinnedAt: 20 }];
      const entry = { id, kind: "local" as const, label: id, url: "ws://127.0.0.1:3737/ws" };
      const version = sessionID === fixtureIds.working ? "0.1.0-beta.1" : "0.1.0";
      return { transport, store: new HostStore(id, () => entry, new FakeLink(transport, { version })) };
    });
    const core = coreFromStores({ stores: hosts.map(h => h.store), sidebar: new SidebarPrefs(false), fixture: true });
    const sidebar = model(core);
    await until(() => sidebar.pinned().length === 3, "three hosts' pins");
    const [first, middle, last] = sidebar.pinned();
    expect(last!.session.id).toBe(fixtureIds.working);
    expect(sidebar.canMovePin(last!, "above")).toBe(false);
    expect(sidebar.canMovePin(first!, "above")).toBe(false);
    await sidebar.movePin(middle!, "below");
    await until(() => ids(sidebar.pinned()).join() === ids([first!, last!, middle!]).join(), "move across the old daemon");
    expect(hosts[1]!.transport.moveRequests).toEqual([]);
    await sidebar.movePin(middle!, "above");
    await until(() => ids(sidebar.pinned()).join() === ids([first!, middle!, last!]).join(), "split a tie across hosts");
    expect(hosts[1]!.transport.moveRequests).toEqual([]);
    core.dispose();
  });

  test("a move writes the selected pin's new key and consumes the daemon snapshot", async () => {
    const { core } = await pinned({ version: "0.1.0", pins: [
      { sessionID: fixtureIds.idle, pinnedAt: 10 },
      { sessionID: fixtureIds.working, pinnedAt: 20 },
      { sessionID: fixtureIds.needsAnswer, pinnedAt: 30 },
    ] });
    const sidebar = model(core);
    await until(() => sidebar.pinned().length === 3, "three pins");
    await sidebar.movePin(sidebar.pinned()[2]!, "above");
    expect(fixtureTransport(core).moveRequests).toEqual([[fixtureIds.idle, 25]]);
    expect(ids(sidebar.pinned())).toEqual([fixtureIds.needsAnswer, fixtureIds.idle, fixtureIds.working]);
    core.dispose();
  });

  test("a host still subscribes to pins and offers Pin once the snapshot lands", async () => {
    const transport = new FakeTransport(buildFixture());
    transport.pins = [{ sessionID: fixtureIds.idle, pinnedAt: 5 }];
    const entry = { id: "h", kind: "local" as const, label: "H", url: "ws://127.0.0.1:3737/ws" };
    const store = new HostStore("h", () => entry, new FakeLink(transport));
    const core = coreFromStores({ stores: [store], sidebar: new SidebarPrefs(false), fixture: true });
    // Pin stays hidden until the pins snapshot has arrived.
    expect(store.pinsSupported()).toBe(false);
    await until(() => store.pinsSupported(), "the pins snapshot");
    expect(transport.marksSnapshotReads).toBeGreaterThan(0);
    expect(store.sessionPinnedAt(fixtureIds.idle)).toBe(5);
    core.dispose();
  });

  test("the pinned rows keep their array across a catalog change that leaves them the same (3b21bdeae5)", async () => {
    const { core, host } = await pinned({ pins: [{ sessionID: fixtureIds.idle, pinnedAt: 5 }] });
    const model_ = model(core);
    await until(() => model_.pinned().length === 1, "the pinned row");
    const before = model_.pinned();
    const groupsBefore = model_.statusGroups();
    // Another chat changes (a rename event): the catalog re-projects, the pinned rows do not.
    fixtureTransport(core).emit("session.renamed", { sessionID: fixtureIds.working, title: "Renamed" });
    await until(() => host.session(fixtureIds.working)?.title === "Renamed", "the rename");
    await until(() => model_.projects().some((project) => project.nodes.some((node) => node.session.id === fixtureIds.working && node.session.title === "Renamed")), "the re-projected rows");
    expect(model_.pinned()).toBe(before);
    // A pin set from elsewhere changes the list itself.
    fixtureTransport(core).setPins([{ sessionID: fixtureIds.working, pinnedAt: 6 }]);
    await until(() => ids(model_.pinned()).join() === fixtureIds.working, "the new pinned row");
    core.dispose();
  });

  test("a refused snapshot leaves the native catalog ready and reconnect retries once", async () => {
    const core = createFixtureCore({ marksSnapshotError: new Error("Session marks are unavailable") });
    const host = core.host("local")!;
    const fake = fixtureTransport(core);
    const link = fixtureLink(core);
    await until(() => host.phase() === "ready" && fake.marksSnapshotReads === 1, "native catalog and refused marks");
    expect(host.pinsSupported()).toBe(false);
    expect(host.doneSupported()).toBe(false);
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBeNull();
    expect(host.canMarkDone(fixtureIds.idle)).toBe(false);

    fake.marksSnapshotError = null;
    fake.pins = [{ sessionID: fixtureIds.idle, pinnedAt: 11 }];
    link.setStatus("offline");
    link.setStatus("online");
    await until(() => host.pinsSupported(), "the snapshot after reconnect");
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(11);
    expect(fake.marksSnapshotReads).toBe(2);
    expect(host.canMarkDone(fixtureIds.idle)).toBe(true);

    fake.marksSnapshotError = new Error("Session marks are unavailable");
    link.setStatus("offline");
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(11);
    link.setStatus("online");
    await until(() => !host.doneSupported(), "the refused refresh");
    expect(host.pinsSupported()).toBe(true);
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(11);
    core.dispose();
  });

  test("a 0.1.0-beta.1 daemon without marks.snapshot keeps the catalog ready, hides Pin and Done, and reads out of date", async () => {
    const core = createFixtureCore({ version: "0.1.0-beta.1", marksSnapshotError: new Error("Unknown request type: marks.snapshot") });
    const host = core.host("local")!;
    const fake = fixtureTransport(core);
    await until(() => host.phase() === "ready" && fake.marksSnapshotReads >= 1, "the catalog and the refused marks read");
    expect(host.pinsSupported()).toBe(false);
    expect(host.doneSupported()).toBe(false);
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBeNull();
    expect(host.canMarkDone(fixtureIds.idle)).toBe(false);
    expect(host.daemonOutdated("0.1.0")?.description).toEqual([
      "studio runs daemon v0.1.0-beta.1. This app is v0.1.0.",
      "Update the Hoorse binary on that computer, then restart the daemon.",
    ]);
    await expect(host.setPin(fixtureIds.idle, true)).rejects.toThrow("This host does not support pins.");
    await expect(host.markDone(fixtureIds.idle)).rejects.toThrow("This host does not support Mark as done.");
    core.dispose();
  });

  test("a one-row delta never refetches; a revision gap and an epoch change recover with a snapshot", async () => {
    const { core, host } = await pinned();
    const fake = fixtureTransport(core);
    const sessionID = fixtureIds.idle;
    const count = fake.marksSnapshotReads;
    fake.setPins([{ sessionID, pinnedAt: 0 }]);
    expect(host.sessionPinnedAt(sessionID)).toBe(0);
    expect(fake.marksSnapshotReads).toBe(count);

    fake.pins = [{ sessionID, pinnedAt: 0.5 }];
    fake.emit("rpc.opencode-improved.marks.changed", {
      epoch: fake.serverId,
      revision: 3,
      change: { sessionID, pinnedAt: 20, doneStay: null },
    });
    await until(() => host.sessionPinnedAt(sessionID) === 0.5, "the refreshed snapshot, not the out-of-order delta");
    expect(fake.marksSnapshotReads).toBe(count + 1);

    fake.pins = [];
    fake.emit("rpc.opencode-improved.marks.changed", {
      epoch: "some-other-store",
      revision: 1,
      change: { sessionID, pinnedAt: 5, doneStay: null },
    });
    await until(() => host.sessionPinnedAt(sessionID) === null, "marks from the re-read store");
    expect(fake.marksSnapshotReads).toBe(count + 2);
    core.dispose();
  });

  test("a snapshot overtaken by a delta cannot overwrite it", async () => {
    const { core, host } = await pinned();
    const fake = fixtureTransport(core);
    const link = fixtureLink(core);
    let release!: () => void;
    let staleRead = false;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const path = "/api/rpc/opencode-improved/marks.snapshot";
    const count = fake.marksSnapshotReads;
    fake.addRoute(async (call, next) => {
      if (call.path !== path || staleRead) return;
      const stale = await next();
      staleRead = true;
      await pending;
      return stale;
    });
    link.setStatus("offline");
    link.setStatus("online");
    await until(() => staleRead, "the old snapshot in flight");
    fake.setPins([{ sessionID: fixtureIds.idle, pinnedAt: 17 }]);
    release();
    await until(() => host.sessionPinnedAt(fixtureIds.idle) === 17, "the new snapshot");
    expect(fake.marksSnapshotReads).toBe(count + 2);
    core.dispose();
  });
});

function flatNodes(nodes: readonly SessionNode[]): SessionNode[] {
  return nodes.flatMap((node) => [node, ...flatNodes(node.children)]);
}

describe("optimistic Mark as done", () => {
  test("the row shows Done before marks.apply resolves, and the later marks event confirms it without a flicker", async () => {
    const { core, host } = await pinned();
    const fake = fixtureTransport(core);
    const sidebar = model(core);
    const node = flatNodes(sidebar.tree()).find((entry) => entry.session.id === fixtureIds.idle)!;
    await until(() => sidebar.bucket(node) === "idle", "the idle row");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const applied: unknown[] = [];
    fake.addRpcHandler(async (method, input) => {
      if (method !== "marks.apply") return undefined;
      applied.push(input);
      await held;
      return { output: {} };
    });
    const pending = host.markDone(fixtureIds.idle);
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(true);
    expect(sidebar.bucket(node)).toBe("done");
    expect(sidebar.statusGroups().some((group) => group.key === "done" && group.nodes.some((entry) => entry.session.id === fixtureIds.idle))).toBe(true);
    expect(host.canMarkDone(fixtureIds.idle)).toBe(false);
    await until(() => applied.length === 1, "the held marks.apply");
    expect(sidebar.bucket(node)).toBe("done");
    release();
    await pending;
    expect(applied).toEqual([{ sessionID: fixtureIds.idle, action: { op: "done.set", stay: sessionDoneStay(node.session) } }]);
    // The host's event has not arrived yet: the row stays Done.
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(true);
    expect(sidebar.bucket(node)).toBe("done");
    // The server's own event confirms the mark: same state, no flicker.
    fake.emit("rpc.opencode-improved.marks.changed", {
      epoch: fake.serverId,
      revision: 1,
      change: { sessionID: fixtureIds.idle, pinnedAt: null, doneStay: sessionDoneStay(node.session) },
    });
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(true);
    expect(sidebar.bucket(node)).toBe("done");
    // A later clear is authoritative: the optimistic mark did not outlive its event.
    fake.emit("rpc.opencode-improved.marks.changed", {
      epoch: fake.serverId,
      revision: 2,
      change: { sessionID: fixtureIds.idle, pinnedAt: null, doneStay: null },
    });
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(false);
    expect(sidebar.bucket(node)).toBe("idle");
    core.dispose();
  });

  test("a refused marks.apply rolls the row back to Idle", async () => {
    const { core, host } = await pinned();
    const fake = fixtureTransport(core);
    const sidebar = model(core);
    const node = flatNodes(sidebar.tree()).find((entry) => entry.session.id === fixtureIds.idle)!;
    await until(() => sidebar.bucket(node) === "idle", "the idle row");
    fake.addRpcHandler((method) => {
      if (method !== "marks.apply") return undefined;
      throw new FakeCallError(400, { message: "The session changed; try again when it is Idle" });
    });
    const pending = host.markDone(fixtureIds.idle);
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(true);
    expect(sidebar.bucket(node)).toBe("done");
    await expect(pending).rejects.toThrow("The session changed");
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(false);
    expect(sidebar.bucket(node)).toBe("idle");
    expect(host.canMarkDone(fixtureIds.idle)).toBe(true);
    core.dispose();
  });
});

describe("Mark as done unpins a pinned chat", () => {
  test("a pinned chat marked done is unpinned through the host, and leaves the Pinned group for Done", async () => {
    const { core, host } = await pinned({ pins: [{ sessionID: fixtureIds.idle, pinnedAt: 5 }] });
    const fake = fixtureTransport(core);
    const sidebar = model(core);
    await until(() => sidebar.pinned().length === 1, "the pinned chat in the sidebar");
    await host.markDone(fixtureIds.idle);
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(true);
    // The host received the unpin after the Done mark was accepted, and the daemon's pins no longer list the chat.
    expect(fake.pinRequests).toEqual([[fixtureIds.idle, false]]);
    await until(() => host.sessionPinnedAt(fixtureIds.idle) === null, "the unpin to reach the host's marks");
    expect(fake.pins).toEqual([]);
    expect(sidebar.statusGroups().some((group) => group.key === "pinned")).toBe(false);
    expect(sidebar.statusGroups().some((group) => group.key === "done" && group.nodes.some((entry) => entry.session.id === fixtureIds.idle))).toBe(true);
    core.dispose();
  });

  test("undoing Done does not re-pin the chat", async () => {
    const { core, host } = await pinned({ pins: [{ sessionID: fixtureIds.idle, pinnedAt: 5 }] });
    const fake = fixtureTransport(core);
    await host.markDone(fixtureIds.idle);
    await until(() => host.sessionPinnedAt(fixtureIds.idle) === null, "the unpin");
    // The daemon clears a Done mark when the chat gets activity again; the host re-reads its marks.
    fake.done = fake.done.filter((entry) => entry.sessionID !== fixtureIds.idle);
    const link = fixtureLink(core);
    link.setStatus("offline");
    link.setStatus("online");
    await until(() => !host.sessionIsDone(fixtureIds.idle), "the cleared Done mark");
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBeNull();
    expect(fake.pinRequests.filter(([, pinned]) => pinned)).toEqual([]);
    core.dispose();
  });

  test("an unpinned chat marked done sends no pin request", async () => {
    const { core, host } = await pinned();
    const fake = fixtureTransport(core);
    await host.markDone(fixtureIds.idle);
    expect(host.sessionIsDone(fixtureIds.idle)).toBe(true);
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBeNull();
    expect(fake.pinRequests).toEqual([]);
    expect(fake.pins).toEqual([]);
    core.dispose();
  });

  test("a refused Mark as done leaves the pin alone", async () => {
    const { core, host } = await pinned({ pins: [{ sessionID: fixtureIds.idle, pinnedAt: 5 }] });
    const fake = fixtureTransport(core);
    fake.addRpcHandler((method) => {
      if (method !== "marks.apply") return undefined;
      throw new FakeCallError(400, { message: "The session changed; try again when it is Idle" });
    });
    await expect(host.markDone(fixtureIds.idle)).rejects.toThrow("The session changed");
    expect(fake.pinRequests).toEqual([]);
    expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(5);
    core.dispose();
  });
});
