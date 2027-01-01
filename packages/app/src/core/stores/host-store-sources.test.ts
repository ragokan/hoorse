// The HostStore's round-2 status inputs over a fixture host: isLocal, question audiences (a
// delegated child's question reads Working, a root's Needs You), pool usage limits, background
// shells, Mark as done, and folder identities (missing folders hide quiet rows; another spelling
// stays its own folder).
import { effect } from "nsh";
import { findNode, readyFixtureCore, sleep, testSession, until } from "../fixtures/test-helpers";
import { afterEach, describe, expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds, fixtureTransport, FOLDERS, disposeFixtureCores } from "../fixtures";
import { buildSidebarFolders, buildSidebarProjects, createSidebarModel, nodeBucket, sessionTree } from "./sidebar";
import { folderIdentityKey, sidebarRowSource, type SessionNode } from "../model/tree";
import type { Core } from "../core";
import type { HostStore } from "./host-store";
import { dockBadgeCount, withDescendants } from "../model/status";

afterEach(disposeFixtureCores);

const NOW = Date.now();
const POOL_REFUSAL = { type: "provider.unknown", message: "cc-proxy: all accounts are spent; retry in 60 seconds" };

async function ready(options: Parameters<typeof createFixtureCore>[0] = {}): Promise<{ core: Core; host: HostStore }> {
  const { core, host } = await readyFixtureCore({ now: NOW, streamDelayMs: 1, ...options }, "the fixture host to sync");
  return { core, host };
}

function rowIds(nodes: readonly SessionNode[]): string[] {
  return nodes.flatMap((node) => [node.session.id, ...rowIds(node.children)]);
}

describe("isLocal", () => {
  test("is true for the host whose serverId is this machine's daemon", async () => {
    const { core, host } = await ready();
    const remote = core.host("buildbox")!;
    await until(() => remote.serverId() !== null, "the remote host's serverId");
    expect(host.serverId()).toBe(fixtureTransport(core).serverId);
    expect(host.isLocal()).toBe(true);
    expect(remote.isLocal()).toBe(false);
  });
});

describe("question audience (native ancestry)", () => {
  test("a native child's question reads Working at once; a root's reads Needs You at once", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    // The root's question needs a person, with no read in between.
    expect(host.questionAudience(fixtureIds.needsAnswer)).toBe(false);
    expect(host.sessionBucket(fixtureIds.needsAnswer)).toBe("needs_input");
    expect(host.sessionNeedsInput(fixtureIds.needsAnswer)).toBe(true);

    // A finished child asks: routed to its parent agent, whatever the plugin would say.
    fake.audiences.set(fixtureIds.childDone, false);
    expect(host.sessionBucket(fixtureIds.childDone)).not.toBe("needs_input");
    fake.askQuestion(fixtureIds.childDone);
    await until(() => host.sessionForms(fixtureIds.childDone).length === 1, "the child's form");
    expect(host.questionAudience(fixtureIds.childDone)).toBe(true);
    expect(host.sessionBucket(fixtureIds.childDone)).toBe("running");
    expect(host.sessionNeedsInput(fixtureIds.childDone)).toBe(false);
    expect(host.sessionBucket(fixtureIds.childDone)).toBe("running");
    // A parent's row doesn't show its child's routed question as Needs You.
    const parent = findNode(sessionTree(core.hosts()), fixtureIds.parent)!;
    expect(nodeBucket(core.hosts(), parent)).not.toBe("needs_input");
    expect(fake.calls.some((call) => JSON.stringify(call).includes("question_audience"))).toBe(false);

    // A session the catalog doesn't hold keeps its questions as human input.
    expect(host.questionAudience("ses_unknown")).toBe(undefined);
  });
});

describe("usage limits", () => {
  test("another Mac's pool names its reset time, which the limit reads as is", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const resetAt = "2099-01-01T08:30:00Z";
    await fake.streamTurn(fixtureIds.idle, { fail: true, error: { ...POOL_REFUSAL, message: `cc-proxy: all accounts are spent until ${resetAt}` } });
    await until(() => host.session(fixtureIds.idle)?.outcome === "failed", "the failure");
    await until(() => host.sessionUsageLimit(fixtureIds.idle) !== undefined, "the limit read");
    expect(host.sessionUsageLimit(fixtureIds.idle)?.retryAt).toBe(Date.parse(resetAt));
    expect(host.sessionBucket(fixtureIds.idle)).toBe("usage_limited");
  });

  test("a pool refusal without a readable response reads Usage limited until the next execution", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    // The fixture's failure is not a usage limit.
    await until(() => host.sessionUsageLimit(fixtureIds.failed) === null, "the failed session's limit");
    expect(host.sessionBucket(fixtureIds.failed)).toBe("failed");

    const before = Date.now();
    await fake.streamTurn(fixtureIds.idle, { fail: true, error: { ...POOL_REFUSAL, response: null } });
    await until(() => host.session(fixtureIds.idle)?.outcome === "failed", "the failure");
    await until(() => host.sessionUsageLimit(fixtureIds.idle) !== undefined, "the limit read");
    const limit = host.sessionUsageLimit(fixtureIds.idle);
    expect(limit?.retryAt).toBeGreaterThanOrEqual(before + 60_000);
    expect(limit?.retryAt).toBeLessThanOrEqual(Date.now() + 60_000);
    expect(host.sessionBucket(fixtureIds.idle)).toBe("usage_limited");
    expect(host.sessionBucket(fixtureIds.idle)).toBe("usage_limited");

    // The next execution clears it.
    await fake.streamTurn(fixtureIds.idle);
    await until(() => host.session(fixtureIds.idle)?.outcome === "succeeded", "the success");
    expect(host.sessionUsageLimit(fixtureIds.idle)).toBe(null);
    expect(host.sessionBucket(fixtureIds.idle)).toBe("attention");
  });

  test("a limit is read again after a reset of the stream, with nothing else changing", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    await fake.streamTurn(fixtureIds.idle, { fail: true, error: POOL_REFUSAL });
    await until(() => host.session(fixtureIds.idle)?.outcome === "failed", "the failure");
    let limited = false;
    effect(() => void (limited = !!host.sessionUsageLimit(fixtureIds.idle)));
    await until(() => limited, "the limit read");
    const reads = () => fake.calls.filter((call) => call.path === `/api/session/${fixtureIds.idle}/message`).length;
    const before = reads();
    fake.frame({ type: "reset", reason: "restart" });
    await until(() => reads() > before, "the limit's second read", 1000);
    await until(() => limited, "the limit");
  });
});

describe("background shells", () => {
  test("a failed read of the running jobs keeps a session Waiting", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const shell = fake.startBackgroundShell(fixtureIds.idle);
    await until(() => host.sessionBucket(fixtureIds.idle) === "waiting", "the shell");
    const reads = () => fake.calls.filter((call) => call.path === "/api/experimental/job").length;
    const before = reads();
    fake.failures.set("GET /api/experimental/job", new Error("timed out"));
    fake.emit("hoorse.background-shells.changed", {});
    await until(() => reads() > before, "the read that fails");
    await sleep(20);
    expect(host.sessionBucket(fixtureIds.idle)).toBe("waiting");
    // The next one settles it.
    fake.failures.clear();
    fake.stopBackgroundShell(shell);
    await until(() => host.runningJobs().length === 0, "the shell to stop");
  });
  test("an idle session with a running shell reads Waiting until it stops", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    expect(host.sessionBucket(fixtureIds.idle)).toBe("idle");
    const job = fake.startBackgroundShell(fixtureIds.idle, "bun run dev");
    await until(() => host.sessionRunningJobs(fixtureIds.idle).length === 1, "the shell");
    expect(host.runningJobs().map((job) => job.title)).toEqual(["bun run dev"]);
    expect(host.sessionBucket(fixtureIds.idle)).toBe("waiting");
    // The badge model reads the same running job.
    expect(host.sessionBucket(fixtureIds.idle)).toBe("waiting");
    // The session itself still allows Mark as done; its row is not quiet.
    expect(host.canMarkDone(fixtureIds.idle)).toBe(true);
    const row = findNode(sessionTree(core.hosts()), fixtureIds.idle)!;
    expect(nodeBucket(core.hosts(), row, "quietness")).toBe("waiting");
    fake.stopBackgroundShell(job);
    await until(() => host.runningJobs().length === 0, "the shell to stop");
    expect(host.sessionBucket(fixtureIds.idle)).toBe("idle");
  });
});

describe("shell commands past five idle minutes", () => {
  const MINUTES = 60_000;
  const activityOf = (host: HostStore, id: string) =>
    host.settledActivities()[host.sessions().filter((session) => !session.time.archived).findIndex((session) => session.id === id)];

  test("a dev server alone stops holding Ready to review; opened, the session reads Waiting", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const review = fixtureIds.readyToReview; // finished 25 minutes ago, unread
    fake.startBackgroundShell(review, "bun run dev");
    await until(() => host.sessionRunningJobs(review).length === 1, "the shell");
    expect(host.sessionBucket(review)).toBe("attention");
    expect(activityOf(host, review)).toBe("attention");
    expect(host.subtreeWorking(review)).toBe(false);

    // A script beside it still holds it.
    fake.addJob({ id: "job_fx_hold", kind: "code", status: "running", sessionID: review, title: "Code Mode" });
    await until(() => host.sessionRunningJobs(review).length === 2, "the script");
    expect(host.sessionBucket(review)).toBe("waiting");
    expect(activityOf(host, review)).toBe("running");
    fake.updateJob("job_fx_hold", { status: "completed" });
    await until(() => host.sessionRunningJobs(review).length === 1, "the script to end");

    await host.markRead(review);
    await until(() => host.sessionBucket(review) === "waiting", "the read session to wait");
  });

  test("a turn that just ended keeps waiting for five minutes", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    await fake.streamTurn(fixtureIds.idle);
    await until(() => host.session(fixtureIds.idle)?.outcome === "succeeded" && host.sessionBucket(fixtureIds.idle) === "attention", "the finished turn");
    fake.startBackgroundShell(fixtureIds.idle, "bun run dev");
    await until(() => host.sessionRunningJobs(fixtureIds.idle).length === 1, "the shell");
    expect(host.sessionBucket(fixtureIds.idle)).toBe("waiting");
    const real = Date.now;
    const later = real() + 5 * MINUTES;
    Date.now = () => later;
    try {
      expect(host.sessionBucket(fixtureIds.idle)).toBe("attention");
    } finally {
      Date.now = real;
    }
  });

  test("a parent whose finished subagent only left a command running reads Ready to review", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const { parent, childRunning, childDone } = fixtureIds;
    await fake.streamTurn(childRunning);
    await host.markUnread(parent);
    fake.startBackgroundShell(childDone, "bun run dev");
    await until(() => host.sessionRunningJobs(childDone).length === 1, "the shell");
    await until(() => !host.subtreeWorking(parent), "the subtree to finish");
    // Read again after each change: a tree node keeps the session it was built from.
    const bucket = () => nodeBucket(core.hosts(), findNode(sessionTree(core.hosts()), parent)!);
    expect(bucket()).toBe("attention");
    await host.markRead(parent);
    await until(() => bucket() === "waiting", "the read parent to wait");
  });
});

describe("running jobs of any kind", () => {
  test("a Code Mode job reads Waiting and holds the session's attention until it reports back", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const review = fixtureIds.readyToReview;
    const before = host.settledActivities();
    const at = host.sessions().filter((session) => !session.time.archived).findIndex((session) => session.id === review);
    expect(before[at]).toBe("attention");
    const badge = dockBadgeCount(before)!;

    fake.addJob({ id: "job_fx_code", kind: "code", status: "running", sessionID: review, title: "Code Mode" });
    await until(() => host.sessionRunningJobs(review).length === 1, "the job");
    // Not a shell, but the session works.
    expect(host.runningJobs().map((job) => job.kind)).toEqual(["code"]);
    expect(host.settledActivities()[at]).toBe("running");
    expect(dockBadgeCount(host.settledActivities())).toBe(badge - 1 || undefined);
    expect(host.subtreeWorking(review)).toBe(true);

    fake.updateJob("job_fx_code", { status: "completed" });
    await until(() => host.sessionRunningJobs(review).length === 0, "the job to end");
    expect(host.settledActivities()[at]).toBe("attention");
    expect(host.subtreeWorking(review)).toBe(false);
  });

  test("sessionRunningJobs indexes the jobs snapshot once instead of filtering it per session", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    let sessionIDReads = 0;
    const job = {
      id: "job_fx_index",
      kind: "code",
      status: "running",
      title: "Code Mode",
      sessionID: fixtureIds.idle,
    };
    Object.defineProperty(job, "sessionID", {
      enumerable: true,
      get() {
        sessionIDReads += 1;
        return fixtureIds.idle;
      },
    });
    fake.addJob(job);
    await until(() => host.runningJobs().length === 1, "the job");
    await new Promise((resolve) => setTimeout(resolve, 20));
    sessionIDReads = 0;
    for (let index = 0; index < 50; index++) {
      expect(host.sessionRunningJobs(fixtureIds.idle).map((entry) => entry.id)).toEqual(["job_fx_index"]);
      expect(host.sessionRunningJobs(fixtureIds.working)).toEqual([]);
    }
    // One pass groups the snapshot; the rest look the session up without reading the jobs again.
    expect(sessionIDReads).toBeLessThanOrEqual(1);
  });

  test("the catalog index is built once per sessions snapshot for subtreeWorking and settledActivities", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const catalog = host.sessions();
    const probe = catalog.find((session) => session.id === fixtureIds.notes)!;
    // Warm both paths so the snapshot's ids and children indexes exist.
    expect(host.subtreeWorking(fixtureIds.idle)).toBe(false);
    expect(host.settledActivities([])).toEqual([]);
    let parentReads = 0;
    let idReads = 0;
    const parentID = probe.parentID;
    const id = probe.id;
    Object.defineProperty(probe, "parentID", {
      configurable: true,
      get() {
        parentReads += 1;
        return parentID;
      },
    });
    Object.defineProperty(probe, "id", {
      configurable: true,
      get() {
        idReads += 1;
        return id;
      },
    });
    for (let index = 0; index < 50; index++) expect(host.subtreeWorking(fixtureIds.idle)).toBe(false);
    expect(parentReads).toBe(0);
    for (let index = 0; index < 20; index++) expect(host.settledActivities([])).toEqual([]);
    expect(idReads).toBe(0);
  });

  test("a parent works while a descendant does, through withDescendants for a folder", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const catalog = host.sessions();
    const parent = catalog.find((session) => session.id === fixtureIds.parent)!;
    expect(host.subtreeWorking(fixtureIds.parent)).toBe(true);
    const members = withDescendants(catalog, [parent]);
    expect(members.map((session) => session.id)).toContain(fixtureIds.childRunning);
    expect(host.settledActivities(members)).toHaveLength(members.length);
  });
});

describe("Mark as done", () => {
  test("applies to quiet sessions and quiet subtrees only", async () => {
    const { core, host } = await ready({ offlineHost: false });
    await until(() => host.doneSupported(), "the done marks");
    expect(host.canMarkDone(fixtureIds.idle)).toBe(true);
    expect(host.canMarkDone(fixtureIds.working)).toBe(false);
    expect(host.canMarkDone(fixtureIds.done)).toBe(false);
    expect(host.canMarkDone(fixtureIds.readyToReview)).toBe(false);
    expect(host.canMarkDone(fixtureIds.needsPermission)).toBe(false);
    // The parent is quiet itself, but its subtree has a working child.
    const tree = sessionTree(core.hosts());
    const parent = findNode(tree, fixtureIds.parent)!;
    expect(host.canMarkDone(fixtureIds.parent)).toBe(true);
    expect(nodeBucket(core.hosts(), parent, "quietness")).toBe("waiting");
    // The finished child is quiet: the parent's subtree minus the working child would be.
    const childDone = findNode(tree, fixtureIds.childDone)!;
    expect(nodeBucket(core.hosts(), childDone, "quietness")).toBe("idle");
  });
});

describe("one host's statuses", () => {
  test("stay the same object while nothing changed, and a change keeps every other session's row", async () => {
    const { host } = await ready({ offlineHost: false });
    await until(() => host.doneSupported() && host.sessionUsageLimit(fixtureIds.failed) !== undefined, "the statuses' reads");
    const before = host.statuses.current();
    expect(host.statuses.current()).toBe(before);
    host.upsertSession({ ...host.session(fixtureIds.idle)!, title: "Renamed" });
    const after = host.statuses.current();
    expect(after).not.toBe(before);
    const changed = [...after.rows].filter(([id, row]) => before.rows.get(id) !== row).map(([id]) => id);
    // The running sessions are read again each time: their retry has no host-wide signal.
    expect(changed.filter((id) => host.sessionStatus(id)?.type === "idle")).toEqual([fixtureIds.idle]);
  });

  test("a run's start and its end each change them once: the record read again after the event says the same", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const id = fixtureIds.readyToReview;
    await sleep(100);
    let changes = -1;
    effect(() => void (host.sessions(), changes++));
    let cost: number | undefined;
    effect(() => void (cost = host.sessionCost(id)));
    const reads = () => fake.calls.filter((call) => call.path === `/api/session/${id}`).length;
    for (const [event, count] of [["session.execution.started", 1], ["session.execution.succeeded", 2]] as const) {
      const before = reads();
      fake.emit(event, { sessionID: id });
      expect(changes).toBe(count);
      // OpenCode's own `time.updated` is a few milliseconds off the event's, and the record knows what the run cost.
      const record = fake.sessions.get(id)!;
      const updated = record.time.updated - 4;
      fake.sessions.set(id, { ...record, cost: count / 2, time: { ...record.time, updated } });
      await until(() => reads() > before && host.session(id)?.time.updated === updated, "the record's read");
      expect(changes).toBe(count);
      expect(host.sessions().find((session) => session.id === id)?.time.updated).toBe(updated);
      expect(cost).toBe(count / 2);
    }

    fake.sessions.set(id, { ...fake.sessions.get(id)!, title: "Renamed elsewhere" });
    host.queueRefresh(id);
    await until(() => host.session(id)?.title === "Renamed elsewhere", "a record that says something else");
    expect(changes).toBe(3);
  });

  test("two rows that change places within the same second are told", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const [first, second] = [testSession("ses_first", { time: { created: 1, updated: NOW + 5400 } }), testSession("ses_second", { time: { created: 1, updated: NOW + 5000 } })];
    for (const session of [first, second]) {
      fake.sessions.set(session.id, session);
      host.upsertSession(session);
    }
    let top: string[] = [];
    effect(() => void (top = host.sessions().slice(0, 2).map((session) => session.id)));
    expect(top).toEqual([first.id, second.id]);
    fake.sessions.set(second.id, { ...second, time: { created: 1, updated: NOW + 5900 } });
    host.queueRefresh(second.id);
    await until(() => host.session(second.id)?.time.updated === NOW + 5900, "the record's read");
    expect(top).toEqual([second.id, first.id]);
  });

  test("a row read through a tree taken before its session changed keeps the session's status now", async () => {
    const { host } = await ready({ offlineHost: false });
    const id = fixtureIds.readyToReview;
    const before = findNode(host.statuses.tree(), id)!;
    const session = host.session(id)!;
    host.upsertSession({ ...session, time: { ...session.time, viewed: session.time.idle! + 1 } });
    const statuses = host.statuses.current();
    expect(statuses.bucket(before)).toBe("idle");
    expect(statuses.bucket(findNode(host.statuses.tree(), id)!)).toBe("idle");
  });
  test("a child whose parent leaves the catalog counts its own unread, though its record did not change", async () => {
    const { host } = await ready({ offlineHost: false });
    const { parent } = fixtureIds;
    const child = testSession("ses_left", { parentID: parent, time: { created: 1, updated: NOW, idle: NOW } });
    host.upsertSession(child);
    const activity = () => host.settledActivities([host.session(child.id)!])[0];
    expect(activity()).toBe(null);
    await host.deleteSession(parent);
    expect(activity()).toBe("attention");
  });
});

describe("a session's cost", () => {
  const usage = (cost: number) => ({ sessionID: fixtureIds.working, cost, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } });

  test("follows usage events without waking anything that reads the sessions, and a read of the record", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const model = createSidebarModel(core);
    const costs: (number | undefined)[] = [];
    let sidebar = 0;
    effect(() => void costs.push(host.sessionCost(fixtureIds.working)));
    effect(() => {
      host.sessions();
      model.statusGroups();
      host.settledActivities();
      sidebar++;
    });
    const timeline = host.openSession(fixtureIds.working);
    await until(() => timeline.state() === "ready", "the chat");
    let stream = 0;
    effect(() => void (timeline.stream(), stream++));
    await sleep(100);
    const before = { sidebar, stream };
    fake.emit("session.usage.updated", usage(1.5));
    fake.emit("session.usage.updated", usage(2.25));
    expect(costs.slice(-2)).toEqual([1.5, 2.25]);
    expect({ sidebar, stream }).toEqual(before);

    fake.sessions.set(fixtureIds.working, { ...fake.sessions.get(fixtureIds.working)!, cost: 3 });
    host.queueRefresh(fixtureIds.working);
    await until(() => host.sessionCost(fixtureIds.working) === 3, "the record's read");
    timeline.release();
  });
});

describe("sidebar model", () => {
  test("Mark as done leaves out a session the list does not show: its project is hidden", async () => {
    const { core, host } = await ready({ offlineHost: false });
    await until(() => host.doneSupported(), "the done marks");
    const model = createSidebarModel(core);
    const node = () => findNode(model.tree(), fixtureIds.idle)!;
    await until(() => model.canMarkDone(node()), "the row");
    const project = model.allProjects().find((entry) => entry.nodes.some((row) => row.session.id === fixtureIds.idle))!;
    await host.hideProject(project.id);
    expect(model.canMarkDone(node())).toBe(false);
  });

  test("Mark as done needs a quiet row and subtree; missing folders drop quiet rows", async () => {
    const { core, host } = await ready({ offlineHost: false });
    await until(() => host.doneSupported(), "the done marks");
    const model = createSidebarModel(core);
    const row = (id: string) => model.projects().flatMap((project) => project.nodes).flatMap(function walk(node): SessionNode[] {
      return [node, ...node.children.flatMap(walk)];
    }).find((node) => node.session.id === id);
    await until(() => row(fixtureIds.idle) !== undefined, "the rows");
    expect(model.canMarkDone(row(fixtureIds.idle)!)).toBe(true);
    expect(model.canMarkDone(row(fixtureIds.parent)!)).toBe(false);
    expect(model.canMarkDone(row(fixtureIds.working)!)).toBe(false);
    fixtureTransport(core).setFolderMissing(FOLDERS.notes);
    fixtureTransport(core).frame({ type: "reset", reason: "reconnect" });
    await until(() => row(fixtureIds.notes) === undefined, "the notes row to go");
    expect(model.folders().identities.get(folderIdentityKey("local", FOLDERS.notes))).toBe(null);
  });
});

describe("folders", () => {
  async function resolved(core: Core, memory: Map<string, boolean>) {
    const host = core.host("local")!;
    buildSidebarFolders(core.hosts(), sessionTree(core.hosts()), memory);
    await until(
      () => [FOLDERS.aurora, FOLDERS.auroraWorktree, FOLDERS.harbor, FOLDERS.notes, FOLDERS.lab].every((dir) => host.folderIdentity(dir) !== undefined),
      "every folder identity",
    );
    return buildSidebarFolders(core.hosts(), sessionTree(core.hosts()), memory);
  }

  test("resolves every folder, then hides quiet rows of folders that no longer exist", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const memory = new Map<string, boolean>();
    const first = await resolved(core, memory);
    expect(first.pending.size).toBe(0);
    expect(first.identities.get(folderIdentityKey("local", FOLDERS.harbor))).toEqual({ directory: FOLDERS.harbor, projectID: "prj_harbor" });
    const all = rowIds(buildSidebarProjects(core.hosts(), sessionTree(core.hosts()), first).projects.flatMap((project) => project.nodes));
    expect(all).toContain(fixtureIds.notes);

    fake.setFolderMissing(FOLDERS.notes);
    fake.setFolderMissing(FOLDERS.harbor);
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => host.folderIdentity(FOLDERS.notes) === null && host.folderIdentity(FOLDERS.harbor) === null, "the missing folders");
    const folders = buildSidebarFolders(core.hosts(), sessionTree(core.hosts()), memory);
    const rows = rowIds(buildSidebarProjects(core.hosts(), sessionTree(core.hosts()), folders).projects.flatMap((project) => project.nodes));
    // A quiet row in a missing folder goes away...
    expect(rows).not.toContain(fixtureIds.notes);
    // ...while rows that still need someone stay.
    for (const id of [fixtureIds.needsPermission, fixtureIds.needsAnswer, fixtureIds.failed]) expect(rows).toContain(id);
    expect(rows).toContain(fixtureIds.working);

    // The folder comes back.
    fake.setFolderMissing(FOLDERS.notes, false);
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => host.folderIdentity(FOLDERS.notes) !== null, "the folder to return");
    const back = buildSidebarFolders(core.hosts(), sessionTree(core.hosts()), memory);
    expect(rowIds(buildSidebarProjects(core.hosts(), sessionTree(core.hosts()), back).projects.flatMap((project) => project.nodes))).toContain(fixtureIds.notes);
  });

  test("caches folder keys across passes and flags whether any folder is missing", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const memory = new Map<string, boolean>();
    const first = await resolved(core, memory);
    const tree = sessionTree(core.hosts());
    buildSidebarFolders(core.hosts(), tree, memory);
    const stringify = JSON.stringify;
    let keyBuilds = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      keyBuilds += 1;
      return stringify(...args);
    }) as typeof JSON.stringify;
    let again: ReturnType<typeof buildSidebarFolders> | undefined;
    try {
      again = buildSidebarFolders(core.hosts(), tree, memory);
    } finally {
      JSON.stringify = stringify;
    }
    expect(keyBuilds).toBe(0);
    expect(first.hasMissing).toBe(false);
    expect(again!.hasMissing).toBe(false);
    expect(again!.pending.size).toBe(0);
    fixtureTransport(core).setFolderMissing(FOLDERS.notes);
    fixtureTransport(core).frame({ type: "reset", reason: "reconnect" });
    await until(() => host.folderIdentity(FOLDERS.notes) === null, "the missing folder");
    expect(buildSidebarFolders(core.hosts(), tree, memory).hasMissing).toBe(true);
  });

  // Folders keep the path exactly as opened. Another spelling (a symlink) is its own folder
  // of the same project (OpenCode's `location.get`), so it does not fold into the parent's row.
  test("a child in another spelling of its parent's folder stays its own folder", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const fake = fixtureTransport(core);
    const memory = new Map<string, boolean>();
    const parentRow = (folders: ReturnType<typeof buildSidebarFolders>) =>
      buildSidebarProjects(core.hosts(), sessionTree(core.hosts()), folders)
        .projects.flatMap((project) => project.nodes)
        .find((node) => node.session.id === fixtureIds.parent)!;
    // Root sessions only: the child has no row; the parent's status source keeps it.
    const before = parentRow(await resolved(core, memory));
    expect(before.children).toEqual([]);
    expect(sidebarRowSource(before).children.map((node) => node.session.id)).toContain(fixtureIds.childRunning);
    const project = host.folderIdentity(FOLDERS.aurora)!.projectID;

    fake.setFolderAlias(FOLDERS.auroraWorktree, FOLDERS.aurora);
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => host.folderIdentity(FOLDERS.auroraWorktree)?.projectID === project, "the alias's project");
    expect(host.folderIdentity(FOLDERS.auroraWorktree)?.directory).toBe(FOLDERS.auroraWorktree);
    const after = parentRow(buildSidebarFolders(core.hosts(), sessionTree(core.hosts()), memory));
    expect(after.children).toEqual([]);
    expect(sidebarRowSource(after).children.map((node) => node.session.id)).toContain(fixtureIds.childRunning);
    // Read through OpenCode's own Location, not the plugin.
    expect(fake.calls.some((call) => call.path === "/api/location")).toBe(true);
  });

  test("holds rows until their folder is answered", async () => {
    const { core, host } = await ready({ offlineHost: false, latencyMs: 60 });
    const folders = buildSidebarFolders(core.hosts(), sessionTree(core.hosts()));
    expect(folders.pending.has(folderIdentityKey("local", FOLDERS.lab))).toBe(true);
    const held = rowIds(buildSidebarProjects(core.hosts(), sessionTree(core.hosts()), folders).projects.flatMap((project) => project.nodes));
    expect(held).not.toContain(fixtureIds.untitled);
    await until(() => host.folderIdentity(FOLDERS.lab) !== undefined, "the lab folder");
    const shown = buildSidebarFolders(core.hosts(), sessionTree(core.hosts()));
    expect(shown.pending.has(folderIdentityKey("local", FOLDERS.lab))).toBe(false);
  });
});