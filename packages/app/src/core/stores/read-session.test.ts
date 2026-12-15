// The open chat acknowledged while it shows, over the fixture host.
import { describe, expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../fixtures";
import { sleep, until } from "../ext/test-support";
import { startReadingSession, type RouteEntry } from "./read-session";
import type { SessionInfo } from "../types";

async function ready() {
  const core = createFixtureCore({ offlineHost: false });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  const fake = fixtureTransport(core);
  /** The session reads and views since `from` (the host's own refreshes read the same routes). */
  const reads = (from: number) =>
    fake.calls
      .slice(from)
      .filter((call) => /^\/api\/session\/[^/]+(\/view)?$/.test(call.path) && call.method !== "PATCH")
      .map((call) => `${call.method} ${call.path.slice("/api/session/".length)}${call.method === "POST" ? ` ${(call.body as { idle: number }).idle}` : ""}`);
  const views = (from: number) => reads(from).filter((read) => read.startsWith("POST"));
  return { core, host, fake, reads, views };
}

const finished = (info: SessionInfo, idle: number): SessionInfo => ({ ...info, time: { ...info.time, idle, updated: idle } });

/** Records console.warn while it runs. */
function captureWarnings() {
  const warned: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warned.push(args);
  };
  return { warned, restore: () => (console.warn = original) };
}

/** The fixture's parent finished after it was last viewed (as the host answers it). */
function unreadParent(fake: ReturnType<typeof fixtureTransport>) {
  const parent = fake.sessions.get(fixtureIds.parent)!;
  fake.sessions.set(fixtureIds.parent, { ...parent, time: { ...parent.time, viewed: parent.time.idle! - 60_000 } });
  return fake.sessions.get(fixtureIds.parent)!;
}

describe("the open chat", () => {
  test("opening a child reads up to its root and views the root's completion", async () => {
    const { core, host, fake, reads, views } = await ready();
    const parent = unreadParent(fake);
    const from = fake.calls.length;
    const entry: RouteEntry = {};
    const stop = startReadingSession(host, fixtureIds.childDone, entry);
    await until(() => views(from).length === 1, "the view");
    expect(reads(from).slice(0, 3)).toEqual([
      `GET ${fixtureIds.childDone}`,
      `GET ${fixtureIds.parent}`,
      `POST ${fixtureIds.parent}/view ${parent.time.idle}`,
    ]);
    expect(entry).toEqual({ marker: null, root: fixtureIds.parent });
    // The root's later completion is viewed while the child shows.
    const later = Date.now() + 1000;
    host.upsertSession(finished(host.session(fixtureIds.parent)!, later));
    await until(() => views(from).length === 2, "the root's later view");
    expect(views(from)[1]).toBe(`POST ${fixtureIds.parent}/view ${later}`);
    stop();
    core.dispose();
  });

  test("a resumed entry reads nothing for a settled root and views a newer completion from the replica", async () => {
    const { core, host, fake, reads, views } = await ready();
    unreadParent(fake);
    const entry: RouteEntry = {};
    let from = fake.calls.length;
    let stop = startReadingSession(host, fixtureIds.childDone, entry);
    await until(() => views(from).length === 1, "the first view");
    stop();
    await until(() => (host.session(fixtureIds.parent)!.time.viewed ?? 0) >= host.session(fixtureIds.parent)!.time.idle!, "the viewed record");
    await sleep(50);

    // A reconnect or a return to the app: nothing changed, nothing is read.
    from = fake.calls.length;
    stop = startReadingSession(host, fixtureIds.childDone, entry);
    await sleep(50);
    expect(reads(from)).toEqual([]);
    stop();

    // It finished again meanwhile: the replica's record is viewed without a read before it.
    const later = Date.now() + 1000;
    host.upsertSession(finished(host.session(fixtureIds.parent)!, later));
    from = fake.calls.length;
    stop = startReadingSession(host, fixtureIds.childDone, entry);
    await until(() => views(from).length === 1, "the view from the replica");
    expect(reads(from)[0]).toBe(`POST ${fixtureIds.parent}/view ${later}`);
    stop();

    // Last seen running, the root may have finished since: it alone is read again.
    const parent = host.session(fixtureIds.parent)!;
    host.upsertSession({ ...parent, time: { ...parent.time, busy: later + 10 } });
    from = fake.calls.length;
    stop = startReadingSession(host, fixtureIds.childDone, entry);
    await until(() => reads(from).length > 0, "the root's read");
    await sleep(50);
    expect(reads(from).filter((read) => read.startsWith("GET") && read.includes(fixtureIds.childDone))).toEqual([]);
    expect(reads(from)[0]).toBe(`GET ${fixtureIds.parent}`);
    stop();

    // A manual marker still to clear reads the activation's own annotation again.
    entry.marker = 1;
    from = fake.calls.length;
    stop = startReadingSession(host, fixtureIds.childDone, entry);
    await until(() => reads(from).length >= 2, "the walk to the root");
    expect(reads(from).slice(0, 2)).toEqual([`GET ${fixtureIds.childDone}`, `GET ${fixtureIds.parent}`]);
    stop();
    core.dispose();
  });

  test("an orphaned child is acknowledged without a warning or a second read of its removed parent", async () => {
    const { core, host, fake, reads, views } = await ready();
    const child = fake.sessions.get(fixtureIds.childDone)!;
    const idle = Date.now() - 1000;
    fake.sessions.set(child.id, { ...child, parentID: "ses_removed_parent", time: { ...child.time, idle, viewed: idle - 60_000 } });
    const warnings = captureWarnings();
    try {
      const from = fake.calls.length;
      const stop = startReadingSession(host, child.id, {});
      await until(() => views(from).length === 1, "the view");
      expect(reads(from).slice(0, 3)).toEqual([`GET ${child.id}`, "GET ses_removed_parent", `POST ${child.id}/view ${idle}`]);
      expect(warnings.warned).toEqual([]);
      stop();
    } finally {
      warnings.restore();
    }
    core.dispose();
  });

  test("views each later completion while it shows", async () => {
    const { core, host, fake, views } = await ready();
    const from = fake.calls.length;
    const stop = startReadingSession(host, fixtureIds.readyToReview, {});
    await until(() => views(from).length === 1, "the first view");
    const later = Date.now() + 1000;
    host.upsertSession(finished(host.session(fixtureIds.readyToReview)!, later));
    await until(() => views(from).length === 2, "the later view");
    expect(views(from)[1]).toBe(`POST ${fixtureIds.readyToReview}/view ${later}`);
    stop();
    core.dispose();
  });

  test("clears the manual unread mark it found, once", async () => {
    const { core, host, fake } = await ready();
    await host.markUnread(fixtureIds.done);
    await until(() => !!(host.session(fixtureIds.done)?.metadata?.["opencode-improved"] as { unread?: unknown } | undefined)?.unread, "the mark");
    const calls = fake.annotationCalls.length;
    const entry: RouteEntry = {};
    let stop = startReadingSession(host, fixtureIds.done, entry);
    await until(() => entry.marker === null, "the clear");
    expect(fake.annotationCalls.slice(calls)).toEqual([{ sessionID: fixtureIds.done, ops: [{ op: "unread.set", unread: false }] }]);
    const clear = fake.calls.findLast((call) => call.path.endsWith("/annotations.apply"));
    expect((clear?.body as { input: { expectedRev?: number } }).input.expectedRev).toBe(1);
    stop();
    // Coming back to the same entry doesn't clear a mark set after it.
    await host.markUnread(fixtureIds.done);
    stop = startReadingSession(host, fixtureIds.done, entry);
    await sleep(50);
    expect(fake.annotationCalls.length).toBe(calls + 2);
    stop();
    core.dispose();
  });

  test("a recovery requested while the first read is still failing reads again", async () => {
    const { core, host, fake, reads, views } = await ready();
    const path = `/api/session/${fixtureIds.readyToReview}`;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const remove = fake.addRoute(async (call) => {
      if (call.method !== "GET" || call.path !== path || !first) return undefined;
      first = false;
      await gate;
      throw Object.assign(new Error("old owner ended"), { code: "connection_lost" });
    });
    const warnings = captureWarnings();
    try {
      const from = fake.calls.length;
      const stop = startReadingSession(host, fixtureIds.readyToReview, {});
      await until(() => reads(from).length === 1, "the first read");
      fake.frame({ type: "reset", reason: "reconnect" });
      release();
      await until(() => views(from).length === 1, "the view after the second read");
      expect(reads(from).filter((read) => read === `GET ${fixtureIds.readyToReview}`).length).toBe(2);
      expect(warnings.warned).toEqual([]);
      stop();
    } finally {
      warnings.restore();
      remove();
    }
    core.dispose();
  });

  test("a genuine failure is reported once, not retried, and read again after a reset", async () => {
    const { core, host, fake, reads, views } = await ready();
    const path = `GET /api/session/${fixtureIds.readyToReview}`;
    fake.failures.set(path, new Error("real read failure"));
    const warnings = captureWarnings();
    try {
      const from = fake.calls.length;
      const stop = startReadingSession(host, fixtureIds.readyToReview, {});
      await until(() => warnings.warned.length === 1, "the warning");
      await sleep(50);
      expect(reads(from)).toEqual([`GET ${fixtureIds.readyToReview}`]);
      fake.failures.delete(path);
      fake.frame({ type: "reset", reason: "reconnect" });
      await until(() => views(from).length === 1, "the view after the reset");
      expect(warnings.warned.length).toBe(1);
      stop();
    } finally {
      warnings.restore();
    }
    core.dispose();
  });

  test("a stream reset after a lost read activates it again", async () => {
    const { core, host, fake, reads, views } = await ready();
    const path = `GET /api/session/${fixtureIds.readyToReview}`;
    fake.failures.set(path, Object.assign(new Error("The host is not connected."), { code: "connection_lost" }));
    const from = fake.calls.length;
    const stop = startReadingSession(host, fixtureIds.readyToReview, {});
    await until(() => reads(from).length === 1, "the lost read");
    await sleep(20);
    expect(views(from)).toEqual([]);
    fake.failures.delete(path);
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => views(from).length === 1, "the view after the reset");
    stop();
    core.dispose();
  });
});