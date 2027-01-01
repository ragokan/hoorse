// Round-trip depth: as soon as the session list names its sessions, wave-2 work that needs
// nothing else (pending inputs and one location.get per distinct directory) is issued, without
// waiting for the active list, worktrees, projects, hidden projects or info to answer.
import { describe, expect, test } from "nsh/test";
import { effect } from "nsh";
import { buildFixture, FakeLink, FakeTransport, fixtureIds, FOLDERS } from "../fixtures";
import { deferred, sleep, testSession, until } from "../fixtures/test-helpers";
import type { HostEntry } from "../hosts/registry";
import { FULL_READ_AGE_MS, FULL_READ_DELAY_MS, HostStore } from "./host-store";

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

  /** Cuts the connection: the calls held by `gate` fail with it. */
  function drop({ fake, link }: Pick<ReturnType<typeof connect>, "fake" | "link">, gate?: ReturnType<typeof deferred<void>>) {
    gate?.reject(new Error("connection lost"));
    fake.frame({ type: "disconnected" });
    fake.setEventsState({ status: "disconnected" });
    link.setStatus("offline");
    return fake.emitted.length;
  }

  /** The connection is back, and the daemon replays what was emitted since event `missed`. */
  async function resume({ fake, link }: Pick<ReturnType<typeof connect>, "fake" | "link">, missed: number) {
    link.setStatus("online");
    fake.setEventsState({ status: "live" });
    fake.frame({ type: "resumed" });
    for (const event of fake.emitted.slice(missed)) fake.frame({ type: "event", event });
    await sleep(150);
  }

  /** A host that synced, then lost its connection; `away` happens on the host, and comes back as the daemon's replay. */
  async function dropAndResume(away: (fake: FakeTransport, host: HostStore) => void, before?: (fake: FakeTransport, host: HostStore) => unknown) {
    const { fake, link, host } = connect({ status: "live" });
    link.setStatus("online");
    await until(() => host.phase() === "ready", "the first sync", 2000);
    await sleep(50);
    await before?.(fake, host);
    const missed = drop({ fake, link });
    away(fake, host);
    const from = fake.calls.length;
    await resume({ fake, link }, missed);
    return { fake, link, host, reads: fake.calls.slice(from).map((call) => call.path) };
  }

  test("a replay over a whole catalog reads only what has no event, and keeps the rows", async () => {
    let rows: readonly unknown[] = [];
    const { host, reads } = await dropAndResume((_, host) => (rows = host.sessions()));
    try {
      const folders = [...host.activeCatalogFolders()].filter((directory) => host.folderIdentity(directory) !== undefined);
      expect(reads.sort()).toEqual([...folders.map(() => "/api/location"), RPC + "info.get", RPC + "projects.hidden.list"]);      expect(host.phase()).toBe("ready");
      expect(host.sessions()).toBe(rows);
      expect(host.notRunning(fixtureIds.idle)).toBe(true);
    } finally {
      host.dispose();
    }
  });

  test("what changed on the host while away is right after the replay", async () => {
    const { host, reads } = await dropAndResume((fake) => {
      fake.emit("session.renamed", { sessionID: fixtureIds.idle, title: "Renamed while away" });
      fake.emit("session.execution.started", { sessionID: fixtureIds.idle });
      fake.emit("session.execution.succeeded", { sessionID: fixtureIds.working });
      fake.emit("session.deleted", { sessionID: fixtureIds.failed });
    });
    try {
      expect(host.session(fixtureIds.idle)?.title).toBe("Renamed while away");
      expect(host.sessionStatus(fixtureIds.idle)?.type).toBe("busy");
      expect(host.sessionStatus(fixtureIds.working)?.type).toBe("idle");
      expect(host.session(fixtureIds.working)?.outcome).toBe("succeeded");
      expect(host.session(fixtureIds.failed)).toBeUndefined();
      expect(reads).not.toContain("/api/session");
    } finally {
      host.dispose();
    }
  });

  test("a read the drop cut off runs again with the whole catalog", async () => {
    const { host, reads } = await dropAndResume(
      () => {},
      async (fake, host) => {
        fake.failures.set(`GET /api/session/${fixtureIds.idle}`, new Error("connection lost"));
        fake.sessions.set(fixtureIds.idle, { ...fake.sessions.get(fixtureIds.idle)!, title: "Its read was cut off" });
        host.queueRefresh(fixtureIds.idle);
        await sleep(60);
        expect(host.session(fixtureIds.idle)?.title).not.toBe("Its read was cut off");
        fake.failures.clear();
      },
    );
    try {
      expect(reads.filter((path) => path === "/api/session")).toHaveLength(1);
      expect(host.session(fixtureIds.idle)?.title).toBe("Its read was cut off");
    } finally {
      host.dispose();
    }
  });

  test("the marks a drop cut off after a reset started the catalog over are read on the way back", async () => {
    const { fake, link, host } = connect({ status: "live" });
    const gate = deferred<void>();
    fake.setPins([{ sessionID: fixtureIds.idle, pinnedAt: 5 }]);
    const stop = fake.addRpcHandler(async (method) => (method === "marks.snapshot" ? gate.promise.then(() => undefined) : undefined));
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      fake.frame({ type: "reset", reason: "restart" });
      await sleep(100);
      const missed = drop({ fake, link }, gate);
      stop();
      await resume({ fake, link }, missed);
      expect(host.sessionPinnedAt(fixtureIds.idle)).toBe(5);
      expect(host.doneSupported()).toBe(true);
    } finally {
      host.dispose();
    }
  });

  test("the running jobs are read after a drop that came between the catalog and the last of its side reads", async () => {
    const { fake, link, host } = connect({ status: "live" });
    const gate = deferred<void>();
    fake.jobs = [{ id: "job_1", kind: "shell", status: "running", sessionID: fixtureIds.idle, title: "bun test", time: { started: 1 } } as never];
    const stop = fake.addRpcHandler(async (method) => (method === "info.get" ? gate.promise.then(() => undefined) : undefined));
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      const missed = drop({ fake, link }, gate);
      stop();
      await sleep(50);
      await resume({ fake, link }, missed);
      expect(host.sessionRunningJobs(fixtureIds.idle)).toHaveLength(1);
    } finally {
      host.dispose();
    }
  });

  test("a loaded archive follows what happened to its chats while away", async () => {
    const chats = ["deleted", "renamed", "restored"].map((name) => testSession(`ses_${name}`, { time: { created: 1, updated: 2, archived: 3 } }));
    const { host } = await dropAndResume(
      (fake) => {
        fake.archived.delete("ses_deleted");
        fake.emit("session.deleted", { sessionID: "ses_deleted" });
        fake.archived.set("ses_renamed", { ...fake.archived.get("ses_renamed")!, title: "Renamed while away" });
        fake.emit("session.renamed", { sessionID: "ses_renamed", title: "Renamed while away" });
        fake.archived.delete("ses_restored");
        fake.sessions.set("ses_restored", { ...chats[2]!, time: { created: 1, updated: 2 } });
        fake.emit("session.unarchived", { sessionID: "ses_restored" });
        fake.emit("session.archived", { sessionID: fixtureIds.idle });
      },
      async (fake, host) => {
        fake.archived.clear();
        for (const chat of chats) fake.archived.set(chat.id, chat);
        await host.loadArchived();
        expect(host.archivedSessions()).toHaveLength(3);
      },
    );
    try {
      expect(host.archivedSessions()!.map((chat) => [chat.id, chat.title]).sort()).toEqual([
        [fixtureIds.idle, host.session(fixtureIds.idle)!.title],
        ["ses_renamed", "Renamed while away"],
      ].sort());
      expect(host.session("ses_restored")?.time.archived).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  test("a chat archived between the catalog's two reads joins the archive with its event", async () => {
    const { fake, link, host } = connect({ status: "live" });
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      await host.loadArchived();
      // The archive was read before it was archived and the other chats after: neither list has it.
      fake.archived.set("ses_between", testSession("ses_between", { time: { created: 1, updated: 2, archived: 3 } }));
      expect(host.archivedSessions()!.some((chat) => chat.id === "ses_between")).toBe(false);
      fake.emit("session.archived", { sessionID: "ses_between" });
      await until(() => host.archivedSessions()!.some((chat) => chat.id === "ses_between"), "the archived chat", 1000);
    } finally {
      host.dispose();
    }
  });

  test("a chat unarchived between the catalog's two reads leaves the archive with its event", async () => {
    const { fake, link, host } = connect({ status: "live" });
    const chat = testSession("ses_between", { time: { created: 1, updated: 2 } });
    const archived = { ...chat, time: { ...chat.time, archived: 3 } };
    const inArchive = () => host.archivedSessions()!.some((entry) => entry.id === chat.id);
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      // The archive is read before it was unarchived and the other chats after: both lists have it.
      fake.sessions.set(chat.id, chat);
      fake.addRoute((call) =>
        call.path === "/api/session" && call.query?.archived === "true"
          ? { status: 200, headers: { "content-type": "application/json" }, body: { encoding: "json", data: { data: [archived], cursor: {} } } }
          : undefined,
      );
      await host.loadArchived();
      fake.frame({ type: "reset", reason: "restart" });
      await until(() => !!host.session(chat.id) && inArchive(), "the chat in both lists", 1000);
      await sleep(50);
      fake.emit("session.unarchived", { sessionID: chat.id });
      await until(() => !inArchive(), "the chat to leave the archive", 1000);
      expect(host.session(chat.id)?.time.archived).toBeUndefined();
    } finally {
      host.dispose();
    }
  });

  test("a chat whose agent, model and permissions were changed elsewhere says so once it is opened", async () => {
    const changed = { agent: "plan", model: { providerID: "anthropic", id: "claude-opus" }, permissions: [{ action: "shell", resource: "*", effect: "allow" }] };
    const { host } = await dropAndResume((fake) => {
      // Told only to the clients that have the chat open.
      fake.sessions.set(fixtureIds.idle, { ...fake.sessions.get(fixtureIds.idle)!, ...changed } as never);
    });
    try {
      const timeline = host.openSession(fixtureIds.idle);
      await until(() => timeline.state() === "ready", "the chat");
      await sleep(50);
      expect(host.session(fixtureIds.idle)).toMatchObject(changed);
      timeline.release();
    } finally {
      host.dispose();
    }
  });

  test("a folder removed from the disk while away is noticed, and so is its return", async () => {
    const { fake, link, host } = await dropAndResume((fake) => fake.missingFolders.add(FOLDERS.auroraWorktree));
    try {
      expect(host.folderIdentity(FOLDERS.auroraWorktree)).toBeNull();
      const missed = drop({ fake, link });
      fake.missingFolders.delete(FOLDERS.auroraWorktree);
      await resume({ fake, link }, missed);
      expect(host.folderIdentity(FOLDERS.auroraWorktree)?.directory).toBe(FOLDERS.auroraWorktree);
    } finally {
      host.dispose();
    }
  });

  test("what no event told lives until a reconnect ten minutes after the last full read, which reads everything behind the rows", async () => {
    const clock = Date.now;
    const { fake, link, host } = await dropAndResume((fake) => fake.sessions.set(fixtureIds.idle, { ...fake.sessions.get(fixtureIds.idle)!, title: "Changed unheard" }));
    const catalogReads = () => fake.calls.filter((call) => call.path === "/api/session" && call.query?.archived !== "true").length;
    try {
      const title = host.session(fixtureIds.idle)?.title;
      expect(title).not.toBe("Changed unheard");
      await sleep(FULL_READ_DELAY_MS);
      expect(catalogReads()).toBe(1);

      Date.now = () => clock() + FULL_READ_AGE_MS + 1000;
      const phases: string[] = [];
      effect(() => void phases.push(host.phase()));
      const held = new Map(host.sessions().map((session) => [session.id, session]));
      await resume({ fake, link }, drop({ fake, link }));
      // The replay goes first.
      expect(catalogReads()).toBe(1);
      await until(() => host.session(fixtureIds.idle)?.title === "Changed unheard", "the full read", FULL_READ_DELAY_MS + 2000);
      await sleep(100);
      expect(phases).toEqual(["ready"]);
      expect(host.sessions().filter((session) => held.get(session.id) !== session).map((session) => session.id)).toEqual([fixtureIds.idle]);

      // That read starts the ten minutes again.
      await resume({ fake, link }, drop({ fake, link }));
      await sleep(FULL_READ_DELAY_MS);
      expect(catalogReads()).toBe(2);

      // One that fails leaves the rows and says nothing; the next reconnect reads everything.
      Date.now = () => clock() + 2 * (FULL_READ_AGE_MS + 1000);
      fake.failures.set("GET /api/session", new Error("timed out"));
      await resume({ fake, link }, drop({ fake, link }));
      await until(() => catalogReads() === 3, "the full read that fails", FULL_READ_DELAY_MS + 1000);
      await sleep(50);
      expect(phases).toEqual(["ready"]);
      fake.failures.clear();
      await resume({ fake, link }, drop({ fake, link }));
      expect(catalogReads()).toBe(4);
    } finally {
      Date.now = clock;
      host.dispose();
    }
  });

  /** Reconnects more than ten minutes after the last full read, which brings a quiet one. */
  async function resumeLate({ fake, link }: Pick<ReturnType<typeof connect>, "fake" | "link">) {
    const clock = Date.now;
    Date.now = () => clock() + FULL_READ_AGE_MS + 1000;
    try {
      await resume({ fake, link }, drop({ fake, link }));
    } finally {
      Date.now = clock;
    }
  }

  test("a usage limit whose read fails behind a quiet full read is read at the next reconnect", async () => {
    const { fake, link, host } = connect({ status: "live" });
    const gate = deferred<void>();
    let limited = false;
    effect(() => void (limited = !!host.sessionUsageLimit(fixtureIds.idle)));
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      const asked = () => fake.calls.some((call) => call.path === `/api/session/${fixtureIds.idle}/message`);
      const letGo = fake.addRoute((call) => (call.path === `/api/session/${fixtureIds.idle}/message` ? gate.promise.then(() => undefined) : undefined));
      await fake.streamTurn(fixtureIds.idle, { fail: true, error: { type: "provider.unknown", message: "cc-proxy: all accounts are spent; retry in 60 seconds" } });
      await until(asked, "the limit's read");
      const quiet = host.sync(true);
      gate.reject(new Error("timed out"));
      await quiet;
      letGo();
      expect(limited).toBe(false);
      await resume({ fake, link }, drop({ fake, link }));
      expect(limited).toBe(true);
    } finally {
      host.dispose();
    }
  });

  test("the marks stay when a quiet full read cannot read them, and one changed meanwhile is right", async () => {
    const { fake, link, host } = connect({ status: "live" });
    fake.setPins([{ sessionID: fixtureIds.idle, pinnedAt: 5 }]);
    try {
      link.setStatus("online");
      await until(() => host.sessionPinnedAt(fixtureIds.idle) === 5, "the pin");
      await sleep(50);
      const gate = deferred<void>();
      let asked = false;
      const letGo = fake.addRpcHandler(async (method) => {
        if (method !== "marks.snapshot") return undefined;
        asked = true;
        return gate.promise.then(() => undefined);
      });
      await resumeLate({ fake, link });
      await until(() => asked, "the quiet read", FULL_READ_DELAY_MS + 1000);
      fake.setPins([...fake.pins, { sessionID: fixtureIds.notes, pinnedAt: 7 }]);
      gate.reject(new Error("timed out"));
      await sleep(20);
      letGo();
      expect(host.doneSupported()).toBe(true);
      expect([fixtureIds.idle, fixtureIds.notes].map((id) => host.sessionPinnedAt(id))).toEqual([5, 7]);
    } finally {
      host.dispose();
    }
  });

  test("a quiet full read reads the commands and skills a view holds", async () => {
    const { fake, link, host } = connect({ status: "live" });
    try {
      link.setStatus("online");
      await until(() => host.phase() === "ready", "the first sync", 2000);
      const held = host.holdCommandCatalog(FOLDERS.aurora);
      await until(() => held.catalog.skills() !== undefined, "the first read");
      fake.skills = [...fake.skills, { id: "deploy", name: "deploy", description: "Ship it", path: "/skills/deploy/SKILL.md", content: "" }];
      await resumeLate({ fake, link });
      await until(() => held.catalog.skills()?.includes("deploy") === true, "the skill no event told", FULL_READ_DELAY_MS + 1000);
      held.release();
    } finally {
      host.dispose();
    }
  });

  test("a chat made, removed or changed while the list is read shows as the event left it, and a first list shows at once", async () => {
    const { fake, link, host } = connect({ status: "live" });
    const made = "ses_made";
    const shown: Record<string, boolean[]> = { [made]: [], [fixtureIds.idle]: [], [fixtureIds.notes]: [] };
    effect(() => {
      if (host.phase() !== "ready") return;
      for (const [id, seen] of Object.entries(shown)) if (seen[seen.length - 1] !== !!host.session(id)) seen.push(!!host.session(id));
    });
    let gate = deferred<void>();
    // The list as it was when it was asked for.
    fake.addRoute(async (call, next) => {
      if (call.path !== "/api/session" || call.query?.archived === "true") return undefined;
      const answer = await next();
      await gate.promise;
      return answer;
    });
    try {
      link.setStatus("online");
      await sleep(20);
      fake.emit("session.renamed", { sessionID: fixtureIds.notes, title: "Renamed meanwhile" });
      gate.resolve();
      await until(() => host.phase() === "ready", "the first list", 2000);
      expect(shown[fixtureIds.notes]).toEqual([true]);
      await sleep(50);

      gate = deferred<void>();
      const reading = host.sync(true);
      await sleep(20);
      fake.sessions.delete(fixtureIds.idle);
      fake.emit("session.deleted", { sessionID: fixtureIds.idle });
      fake.sessions.set(made, testSession(made, {}));
      fake.emit("session.created", { sessionID: made });
      await until(() => !!host.session(made), "the new chat");
      gate.resolve();
      await reading;
      await sleep(100);
      expect(shown).toEqual({ [made]: [false, true], [fixtureIds.idle]: [true, false], [fixtureIds.notes]: [true] });
    } finally {
      host.dispose();
    }
  });
  test("a stream that lost events, or a first sync that never finished, still reads everything", async () => {
    const { fake, link, host } = connect({ status: "live" });
    try {
      const sessionReads = () => fake.calls.filter((call) => call.path === "/api/session" && call.query?.archived !== "true").length;
      const comeBack = async (frame: Parameters<FakeTransport["frame"]>[0]) => {
        link.setStatus("offline");
        fake.setEventsState({ status: "disconnected" });
        link.setStatus("online");
        fake.setEventsState({ status: "live" });
        fake.frame(frame);
        await sleep(100);
      };
      link.setStatus("online");
      await comeBack({ type: "resumed" });
      expect(host.phase()).toBe("ready");
      expect(sessionReads()).toBe(2);
      await comeBack({ type: "reset", reason: "overflow" });
      expect(sessionReads()).toBe(3);
    } finally {
      host.dispose();
    }
  });
});
