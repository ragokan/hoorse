import { readyFixtureCore, until, until as waitForCondition } from "../fixtures/test-helpers";
import { expect, test, describe } from "nsh/test";
import { fixtureTransport, FOLDERS, buildFixture, createFixtureCore, FakeLink, FakeTransport, fixtureIds } from "../fixtures";
import { ApiError } from "../api";
import { Storage } from "nsh";
import { SidebarPrefs } from "./sidebar";
import type { HostEntry } from "../hosts/registry";
import { HostStore } from "./host-store";
import type { MessageInfo } from "../types";
import { readScriptJob } from "./script-job";
import { CREATED_GRACE_MS, createdSessions, readWhileJustCreated } from "./created-session";

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false });
  return { core, host, fake: fixtureTransport(core) };
}

describe("hidden projects", () => {
  test("hiding updates the hidden list from the reply and reads the control folder again", async () => {
    const { core, host, fake } = await ready();
    const project = host.projects().find((entry) => entry.id !== "global")!;
    const control = host.controlFolder();
    expect(control).not.toBe(null);
    // The plugin now reports another control folder; nothing has synced since.
    const remove = fake.addRpcHandler((method) => (method === "info.get" ? { output: { controlFolder: "/moved/control" } } : undefined));
    const hidden = await host.hideProject(project.id);
    expect(hidden.projectIDs).toContain(project.id);
    expect(hidden.rev).toBeGreaterThan(0);
    expect(host.hiddenProjectIDs()).toContain(project.id);
    expect(host.controlFolder()).toBe("/moved/control");
    remove();
    core.dispose();
  });

  test("un-hiding and opening a folder update both; refreshes read on demand", async () => {
    const { core, host, fake } = await ready();
    const project = host.projects().find((entry) => entry.id !== "global")!;
    await host.hideProject(project.id);
    const remove = fake.addRpcHandler((method) => (method === "info.get" ? { output: { controlFolder: "/again/control" } } : undefined));
    await host.unhideProject({ projectID: project.id, directory: project.canonical });
    expect(host.hiddenProjectIDs()).not.toContain(project.id);
    expect(host.controlFolder()).toBe("/again/control");
    remove();
    // Hidden elsewhere (another client): a refresh reads it.
    fake.hiddenProjectIDs = [project.id];
    expect((await host.refreshHiddenProjects()).projectIDs).toEqual([project.id]);
    expect(host.hiddenProjectIDs()).toEqual([project.id]);
    expect(await host.refreshControlFolder()).toBe(host.controlFolder());
    // Opening one of its folders restores it.
    await host.openProject(project.canonical);
    expect(host.hiddenProjectIDs()).not.toContain(project.id);
    await host.removeProject(project.id);
    expect(host.hiddenProjectIDs()).toContain(project.id);
    core.dispose();
  });
});

describe("project errors", () => {
  const RPC = "POST /api/rpc/opencode-improved/";

  test("a failed catalog read is readable after sync; the projects list's error comes first", async () => {
    const { core, host, fake } = await ready();
    expect(host.projectsError()).toBe(null);
    fake.failures.set(`${RPC}projects.hidden.list`, new Error("hidden offline"));
    await host.sync();
    expect(host.phase()).toBe("ready");
    expect((host.projectsError() as Error).message).toContain("hidden offline");
    fake.failures.set(`${RPC}info.get`, new Error("info offline"));
    await host.sync();
    expect((host.projectsError() as Error).message).toContain("info offline");
    fake.failures.set(`${RPC}projects.list`, new Error("plugin offline"));
    fake.failures.set("GET /api/project", new Error("projects offline"));
    await host.sync();
    const error = host.projectsError();
    expect(error instanceof ApiError).toBe(true);
    expect((error as Error).message).toContain("projects offline");
    fake.failures.clear();
    await host.retryProjects();
    expect(host.projectsError()).toBe(null);
    core.dispose();
  });

  test("the hidden list and control folder refreshes set and clear their part", async () => {
    const { core, host, fake } = await ready();
    fake.failures.set(`${RPC}projects.hidden.list`, new Error("hidden offline"));
    await expect(host.refreshHiddenProjects()).rejects.toThrow("hidden offline");
    expect((host.projectsError() as Error).message).toContain("hidden offline");
    fake.failures.delete(`${RPC}projects.hidden.list`);
    await host.refreshHiddenProjects();
    expect(host.projectsError()).toBe(null);
    fake.failures.set(`${RPC}info.get`, new Error("info offline"));
    await expect(host.refreshControlFolder()).rejects.toThrow("info offline");
    expect((host.projectsError() as Error).message).toContain("info offline");
    core.dispose();
  });
});

describe("sidebar prefs", () => {
  const KEY = "core.sidebar.v1";

  test("a saved record from before the display menu was removed is cleared when the prefs load", async () => {
    await Storage.setItem(KEY, JSON.stringify({ groupMode: "project", sort: "manual" }));
    const prefs = new SidebarPrefs();
    expect(prefs.ready()).toBe(false);
    await prefs.loaded;
    expect(prefs.ready()).toBe(true);
    expect(await Storage.getItem(KEY)).toBe(null);
  });

  test("without persistence it touches no Storage and is ready at once", async () => {
    await Storage.setItem(KEY, JSON.stringify({ groupMode: "project" }));
    const prefs = new SidebarPrefs(false);
    await prefs.loaded;
    expect(prefs.ready()).toBe(true);
    expect(await Storage.getItem(KEY)).not.toBe(null);
    await Storage.removeItem(KEY);
  });

  test("Done starts collapsed; every other group starts open; a toggle flips the effective state in memory", () => {
    const prefs = new SidebarPrefs(false);
    expect(prefs.collapsed("status:done")).toBe(true);
    expect(prefs.collapsed("status:idle")).toBe(false);
    expect(prefs.collapsed("status:pinned")).toBe(false);
    expect(prefs.collapsed("status:unknown")).toBe(false);
    // Toggling Done flips the default rather than reading an unset entry as false.
    prefs.toggleCollapsed("status:done");
    expect(prefs.collapsed("status:done")).toBe(false);
    prefs.toggleCollapsed("status:done");
    expect(prefs.collapsed("status:done")).toBe(true);
    prefs.toggleCollapsed("status:idle");
    expect(prefs.collapsed("status:idle")).toBe(true);
    prefs.toggleCollapsed("status:idle");
    expect(prefs.collapsed("status:idle")).toBe(false);
  });
});

describe("retry events", () => {
  test("retryEvents re-sends a subscription refused for its version; the callout's Retry does not", async () => {
    const { core, host } = await readyFixtureCore({ offlineHost: false });
    const fake = fixtureTransport(core);
    // Nothing was refused: there is nothing to send again.
    expect(host.retryEvents()).toBe(false);
    expect(fake.eventRetries).toBe(0);

    fake.setEventsState({ status: "failed", error: { code: "version_mismatch", message: "OpenCode 1.0.0 is not supported" } });
    expect(host.availability()).toBe("version");
    expect(host.availabilityRetry()).toBeNull();
    await host.retryAvailability();
    expect(fake.eventRetries).toBe(0);

    expect(host.retryEvents()).toBe(true);
    expect(fake.eventRetries).toBe(1);
    expect(host.eventStatus()?.status).toBe("live");
    expect(host.retryEvents()).toBe(false);

    // A retry on its way is joined, not sent again.
    fake.setEventsState({ status: "subscribing" });
    expect(host.retryEvents()).toBe(true);
    expect(fake.eventRetries).toBe(1);
    core.dispose();
  });
});

describe("files find", () => {
  test("find without a folder searches home and leaves cwd out", async () => {
    const { core, host } = await readyFixtureCore({ offlineHost: false });
    const fake = fixtureTransport(core);
    const inputs: unknown[] = [];
    const suggest = fake.getDirectorySuggestions.bind(fake);
    fake.getDirectorySuggestions = async (input) => {
      inputs.push(input);
      return suggest(input);
    };
    const home = await host.files.find(undefined, "dispatch");
    expect(Object.hasOwn(inputs[0] as object, "cwd")).toBe(false);
    expect(home.length).toBeGreaterThan(0);
    expect(home.every((entry) => entry.path.startsWith("/"))).toBe(true);
    await host.files.find("", "dispatch");
    expect(Object.hasOwn(inputs[1] as object, "cwd")).toBe(false);
    const folder = home[0]!.path.split("/src/")[0]!;
    await host.files.find(folder, "dispatch");
    expect((inputs[2] as { cwd?: string }).cwd).toBe(folder);
    core.dispose();
  });
});

describe("command catalog", () => {
  test("a held folder's commands and skills follow its events and restarts, and go stale once released", async () => {
    const { core, host } = await readyFixtureCore({ now: Date.now(), streamDelayMs: 1 }, "the fixture host to sync");
    const fake = fixtureTransport(core);
    const reads = () => fake.calls.filter((call) => call.path === "/api/command" || call.path === "/api/skill").length;
    const before = reads();
    const read = (count: number) => until(() => reads() - before === count, `${count} catalog reads`);

    const first = host.holdCommandCatalog(FOLDERS.aurora);
    await until(() => first.catalog.skills() !== undefined, "the first read");
    expect(first.catalog.commands()).toEqual(["review", "init"]);
    expect(first.catalog.skills()).toEqual(["frontend-design"]);
    expect(reads() - before).toBe(2);

    // A second view shares what the first read.
    const second = host.holdCommandCatalog(FOLDERS.aurora);
    expect(second.catalog).toBe(first.catalog);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads() - before).toBe(2);

    // Another folder's catalog event and a streaming event change nothing here.
    fake.emit("skill.updated", {}, { location: { directory: "/Users/demo/elsewhere" } });
    fake.emit("message.part.delta", {}, { location: { directory: FOLDERS.aurora } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads() - before).toBe(2);

    // Its own folder's event reads it again.
    fake.skills = [...fake.skills, { id: "deploy", name: "deploy", description: "Ship it", path: "/skills/deploy/SKILL.md", content: "" }];
    fake.emit("skill.updated", {}, { location: { directory: FOLDERS.aurora } });
    await until(() => first.catalog.skills()?.includes("deploy") === true, "the skill read after skill.updated");
    expect(reads() - before).toBe(4);

    // A restart of the event stream reads it again.
    fake.frame({ type: "reset", reason: "restart" });
    await read(6);

    // Released by every view (a second release does nothing), it is stale: an event reads nothing, the next holder reads
    // it, showing what was read before meanwhile.
    first.release();
    first.release();
    second.release();
    fake.emit("command.updated", {}, { location: { directory: FOLDERS.aurora } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads() - before).toBe(6);
    const third = host.holdCommandCatalog(FOLDERS.aurora);
    expect(third.catalog.skills()).toEqual(["frontend-design", "deploy"]);
    await read(8);
    third.release();
    core.dispose();
  });
});

describe("tunnel state", () => {
  const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };

  /** A HostStore over the fixture transport whose link has not come online yet. */
  function offlineHost() {
    const fake = new FakeTransport(buildFixture(Date.now()));
    const link = new FakeLink(fake, { status: "offline", localServerId: fake.serverId });
    const host = new HostStore(entry.id, () => entry, link);
    return { fake, link, host };
  }

  describe("HostStore.eventsState() null semantics", () => {
    test("is null before the host first comes online, then the tunnel's current state at once, then later changes", () => {
      const { fake, link, host } = offlineHost();
      try {
        // Phase 1: no subscription yet, so no state.
        expect(host.eventsState()).toBeNull();
        expect(host.eventStatus()).toBeNull();

        // Phase 2: going online subscribes, and the first callback fires immediately with the
        // fake tunnel's initial state.
        link.setStatus("online");
        expect(host.eventsState()).toEqual({ events: { status: "live" }, versionMismatch: null });
        expect(host.eventsState()).toEqual(fake.eventsState());
        expect(host.eventStatus()).toEqual({ status: "live" });

        // Phase 3: a state set on the tunnel lands through the same subscription.
        fake.setEventsState({ status: "upstream_down" });
        expect(host.eventsState()).toEqual({ events: { status: "upstream_down" }, versionMismatch: null });
        expect(host.eventStatus()).toEqual({ status: "upstream_down" });
        fake.setEventsState({ status: "failed", error: { code: "version_mismatch", message: "OpenCode is too old" } });
        expect(host.eventsState()).toEqual({
          events: { status: "failed", error: { code: "version_mismatch", message: "OpenCode is too old" } },
          versionMismatch: null,
        });
        expect(host.eventStatus()).toEqual({ status: "failed", error: { code: "version_mismatch", message: "OpenCode is too old" } });
        expect(host.eventsState()?.events).toEqual(host.eventStatus()!);
        expect(host.versionMismatch()).toBeNull();
        fake.setVersionMismatch("OpenCode 1.x is not supported");
        expect(host.eventsState()).toEqual({
          events: { status: "failed", error: { code: "version_mismatch", message: "OpenCode is too old" } },
          versionMismatch: "OpenCode 1.x is not supported",
        });
        expect(host.versionMismatch()).toBe("OpenCode 1.x is not supported");
      } finally {
        host.dispose();
      }
    });

    test("an online fixture host already has its tunnel's initial state (no null phase)", () => {
      const core = createFixtureCore({ offlineHost: false });
      try {
        const host = core.host("local")!;
        // FakeLink starts online, so the HostStore constructor's own online handling subscribes
        // (host-store.ts constructor: if status is online, onStatus("online")), and the fake's
        // immediate callback lands the initial state before any test code runs.
        expect(host.eventsState()).toEqual({ events: { status: "live" }, versionMismatch: null });
        const fake = host.transport as FakeTransport;
        fake.setEventsState({ status: "subscribing" });
        expect(host.eventsState()).toEqual({ events: { status: "subscribing" }, versionMismatch: null });
      } finally {
        core.dispose();
      }
    });
  });
});

describe("script job store", () => {
  const model = { providerID: "anthropic", id: "claude-sonnet-5-5" };
  const filler = (id: string): MessageInfo => ({ id, type: "assistant", agent: "build", model, content: [], time: { created: 1 } });
  const call: MessageInfo = {
    id: "msg_call",
    type: "assistant",
    agent: "build",
    model,
    content: [{ type: "tool", id: "prt_1", name: "execute", state: { status: "completed", input: { code: "return 1" }, content: [], metadata: { jobID: "cm_1" } }, time: { created: 1 } }],
    time: { created: 1 },
  };
  const notice: MessageInfo = {
    id: "msg_notice",
    type: "synthetic",
    text: '<background-result kind="codemode" id="cm_1" state="completed">\nout\n</background-result>',
    metadata: { source: "codemode", jobID: "cm_1", state: "completed" },
    time: { created: 2 },
  };

  /** A host whose history is `pages`, newest page first; it records the requests. */
  function history(pages: MessageInfo[][]) {
    const requests: { limit?: number; cursor?: string; order?: string }[] = [];
    const host = {
      readMessagePage: async (request: { limit?: number; cursor?: string; order?: string }) => {
        requests.push(request);
        const index = request.cursor ? Number(request.cursor) : 0;
        return { data: pages[index] ?? [], cursor: index + 1 < pages.length ? { next: String(index + 1) } : {} };
      },
    } as unknown as HostStore;
    return { host, requests };
  }

  test("it stops at the page that holds the call, and has the notice from a newer page", async () => {
    const { host, requests } = history([[notice, filler("a")], [filler("b")], [call, filler("c")], [filler("never read")]]);
    const job = await readScriptJob(host, "ses_1", "cm_1", new AbortController().signal);
    expect(job).toEqual({ code: "return 1", result: { output: "out", end: "completed" } });
    expect(requests.map((request) => request.cursor)).toEqual([undefined, "1", "2"]);
    expect(requests[0]).toMatchObject({ order: "desc", limit: 100 });
  });

  test("a running script has the call and no result", async () => {
    const { host } = history([[call]]);
    expect(await readScriptJob(host, "ses_1", "cm_1", new AbortController().signal)).toEqual({ code: "return 1" });
  });

  test("a script that is not in the history reads as nothing, after the last page or ten pages", async () => {
    const short = history([[filler("a")], [filler("b")]]);
    expect(await readScriptJob(short.host, "ses_1", "cm_1", new AbortController().signal)).toEqual({});
    expect(short.requests.length).toBe(2);
    const long = history(Array.from({ length: 30 }, (_, index) => [filler("m" + index)]));
    expect(await readScriptJob(long.host, "ses_1", "cm_1", new AbortController().signal)).toEqual({});
    expect(long.requests.length).toBe(10);
  });
});

describe("created session", () => {
  const until = (condition: () => boolean, what: string, timeout = 5000) => waitForCondition(condition, what, timeout);

  const notFound = () => new ApiError("Session not found: ses_new", 404);

  test("the registry remembers inside the window and forgets past it; deletion ends it at once", () => {
    let now = 100_000;
    const created = createdSessions<{ id: string }>(() => now);
    created.remember({ id: "ses_new" });
    expect(created.recent("ses_new")).toBe(true);
    expect(created.recentRecords().map((info) => info.id)).toEqual(["ses_new"]);
    now += CREATED_GRACE_MS;
    expect(created.recent("ses_new")).toBe(false);
    created.remember({ id: "ses_new" });
    created.remove("ses_new");
    expect(created.recent("ses_new")).toBe(false);
    expect(created.get("ses_new")).toBeUndefined();
  });

  test("readWhileJustCreated repeats a not-found inside the window and believes it past the window", async () => {
    let failures = 2;
    let calls = 0;
    const value = await readWhileJustCreated(
      () => true,
      async () => {
        calls += 1;
        if (failures-- > 0) throw notFound();
        return "ok";
      },
    );
    expect(value).toBe("ok");
    expect(calls).toBe(3);

    let pastCalls = 0;
    await expect(
      readWhileJustCreated(
        () => false,
        async () => {
          pastCalls += 1;
          throw notFound();
        },
      ),
    ).rejects.toThrow("Session not found");
    expect(pastCalls).toBe(1);

    // A failure that is not a not-found is never retried.
    await expect(
      readWhileJustCreated(
        () => true,
        async () => {
          throw new Error("boom");
        },
      ),
    ).rejects.toThrow("boom");
  });

  test("a just-created session survives a lagging host's transient 404 refresh", async () => {
    const { core, host } = await readyFixtureCore({ offlineHost: false }, "the fixture host", 5000);
    const fake = fixtureTransport(core);
    const session = await host.createSession({ directory: "/Users/me/code/fixture-app" });
    expect(host.session(session.id)?.id).toBe(session.id);
    expect(host.createdRecently(session.id)).toBe(true);

    // The lagging host answers the next two session reads with a 404, then catches up.
    let misses = 2;
    let calls = 0;
    fake.addRoute((call, next) => {
      if (call.method === "GET" && call.path === `/api/session/${session.id}`) {
        calls += 1;
        if (misses-- > 0) return { status: 404, headers: {}, body: { encoding: "json", data: { message: "not found" } } };
      }
      return next();
    });
    host.queueRefresh(session.id);
    await until(() => calls >= 3, "the caught-up read");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(host.session(session.id)?.id).toBe(session.id);
    expect(host.session(fixtureIds.idle)?.id).toBe(fixtureIds.idle);
    core.dispose();
  });
});
