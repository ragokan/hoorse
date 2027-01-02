// HostStore's round-3 actions and signals over a fixture host: hide / remove / restore a project,
// mark unread / read, the host callouts (unsupported version, refused subscription, OpenCode
// unavailable, unreadable sessions) with their Retry, the daemon-outdated callout, the quietness
// helpers for rows without a sidebar model, host badges, and the sidebar Usage row's figures.
import { findNode, readyFixtureCore, until } from "../fixtures/test-helpers";
import { afterEach, describe, expect, test } from "nsh/test";
import { createFixtureCore, FakeCallError, FakeLink, fixtureIds, fixtureLink, fixtureTransport, FOLDERS, FIXTURE_CONTROL, disposeFixtureCores } from "../fixtures";
import { buildSidebarProjects, canMarkNodeDone, hostBadges, nodeBucket, sessionTree } from "./sidebar";
import { projectOptions } from "../model/projects";
import type { SessionNode } from "../model/tree";
import type { Core } from "../core";
import type { HostStore } from "./host-store";
import { extFixture, fixtureCcProxyQuota, withExtFixtures } from "../ext/fixtures";
import { DEFAULT_USAGE_PREFERENCES } from "../ext/usage/preferences";
import { claudePool } from "../ext/usage/store";
import { hostClaudePool, sidebarUsageAverages } from "./usage";

afterEach(disposeFixtureCores);

const NOW = Date.now();

async function ready(options: Parameters<typeof createFixtureCore>[0] = {}): Promise<{ core: Core; host: HostStore }> {
  const { core, host } = await readyFixtureCore({ now: NOW, streamDelayMs: 1, offlineHost: false, ...options }, "the fixture host to sync");
  return { core, host };
}

function rows(core: Core): SessionNode[] {
  const walk = (nodes: readonly SessionNode[]): SessionNode[] => nodes.flatMap((node) => [node, ...walk(node.children)]);
  return walk(buildSidebarProjects(core.hosts()).projects.flatMap((project) => project.nodes));
}

describe("steers a turn ended without", () => {
  const patches = (core: Core) =>
    fixtureTransport(core).calls.filter((call) => call.method === "PATCH" && call.path.includes("/inbox/msg_zz_left")).map((call) => call.body);
  const steer = (host: HostStore, sessionID: string) => host.sendPrompt(sessionID, { text: "Steered", delivery: "steer", id: "msg_zz_left" });

  test("Deny without a message delivers them, through the queue; with one the turn goes on", async () => {
    const { core, host } = await ready();
    const sessionID = fixtureIds.needsPermission;
    await until(() => host.sessionPermissions(sessionID).length > 0, "the permission");
    const [request] = host.sessionPermissions(sessionID);
    await steer(host, sessionID);
    await host.replyPermission(request!, "reject", "Use the staging database.");
    expect(patches(core)).toEqual([]);
    await host.replyPermission(request!, "reject");
    expect(patches(core)).toEqual([{ delivery: "queue" }, { delivery: "steer" }]);
  });

  test("Dismiss delivers them", async () => {
    const { core, host } = await ready();
    const sessionID = fixtureIds.needsAnswer;
    await until(() => host.sessionForms(sessionID).length > 0, "the question");
    await steer(host, sessionID);
    await host.cancelForm(host.sessionForms(sessionID)[0]!);
    expect(patches(core)).toEqual([{ delivery: "queue" }, { delivery: "steer" }]);
  });
});

describe("projects", () => {
  test("Remove project hides it (sessions and files stay); opening its folder restores it", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const names = () => buildSidebarProjects(core.hosts()).projects.map((project) => project.name);
    expect(names()).toContain("harbor-api");
    await host.hideProject("prj_harbor");
    expect(host.hiddenProjectIDs()).toEqual(["prj_harbor"]);
    expect(fake.hiddenProjectIDs).toEqual(["prj_harbor"]);
    expect(names()).not.toContain("harbor-api");
    expect(rows(core).some((node) => node.session.id === fixtureIds.needsPermission)).toBe(false);
    expect(projectOptions(host.projects(), FIXTURE_CONTROL, host.hiddenProjectIDs()).some((p) => p.id === "prj_harbor")).toBe(false);
    // Nothing on the host changed.
    expect(host.session(fixtureIds.needsPermission)).toBeTruthy();
    expect(fake.data.files[`${FOLDERS.harbor}/README.md`]).toBeTruthy();
    // A sync keeps it hidden (the host remembers).
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => host.phase() === "ready" && fake.calls.filter((c) => c.path.endsWith("projects.hidden.list")).length >= 2, "the re-sync");
    expect(names()).not.toContain("harbor-api");

    await host.unhideProject({ projectID: "prj_harbor", directory: FOLDERS.harbor });
    expect(host.hiddenProjectIDs()).toEqual([]);
    expect(names()).toContain("harbor-api");
    // Nothing hidden: nothing to restore, and no writes.
    const writes = fake.calls.filter((c) => c.path.endsWith("projects.hide")).length;
    await host.unhideProject({ projectID: "prj_aurora", directory: FOLDERS.aurora });
    expect(fake.calls.filter((c) => c.path.endsWith("projects.hide")).length).toBe(writes);
  });

  test("a project the host marks temporary leaves every project list, with its sessions and folder untouched", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const names = () => buildSidebarProjects(core.hosts()).projects.map((project) => project.name);
    expect(names()).toContain("harbor-api");
    expect(host.recommendedProjectPaths()).toContain(FOLDERS.harbor);
    // The plugin decides it from the host's temp roots; the app only reads the mark.
    Object.assign(fake.data.projects.find((project) => project.id === "prj_harbor")!, { temporary: true });
    await host.retryProjects();
    expect(names()).not.toContain("harbor-api");
    expect(names()).toContain("Aurora");
    expect(rows(core).some((node) => node.session.id === fixtureIds.needsPermission)).toBe(false);
    expect(projectOptions(host.projects(), FIXTURE_CONTROL, host.hiddenProjectIDs()).some((p) => p.id === "prj_harbor")).toBe(false);
    expect(host.recommendedProjectPaths()).not.toContain(FOLDERS.harbor);
    // Still a project of the host for its folder route, and its sessions stay in the catalog.
    expect(host.projects().some((project) => project.id === "prj_harbor")).toBe(true);
    expect(host.session(fixtureIds.needsPermission)).toBeTruthy();
    // It is not the user's hidden set: that stays empty, and opening its folder writes nothing.
    expect(host.hiddenProjectIDs()).toEqual([]);
    await host.unhideProject({ projectID: "prj_harbor", directory: FOLDERS.harbor });
    expect(fake.calls.filter((c) => c.path.endsWith("projects.hide")).length).toBe(0);
  });

  test("restores by folder too, and says so when the flag will not clear", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    await host.hideProject("prj_lab");
    expect(buildSidebarProjects(core.hosts()).projects.map((project) => project.name)).not.toContain("Signal Lab");
    await host.unhideProject({ projectID: "prj_unknown", directory: FOLDERS.lab });
    expect(host.hiddenProjectIDs()).toEqual([]);
    // A host that keeps refusing to un-hide.
    await host.hideProject("prj_lab");
    const original = fake.call.bind(fake);
    fake.call = async (input) => {
      if (input.path.endsWith("projects.hide")) throw Object.assign(new Error("refused"), { code: "internal" });
      return original(input);
    };
    await expect(host.unhideProject({ projectID: "prj_lab", directory: FOLDERS.lab })).rejects.toThrow(
      "Project is still hidden. Try opening it again to restore it.",
    );
  });
});

describe("read state", () => {
  test("Mark as unread marks a quiet root; Mark as read clears the mark without a view", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    expect(host.sessionBucket(fixtureIds.idle)).toBe("idle");
    expect(host.canMarkUnread(fixtureIds.idle)).toBe(true);
    expect(host.canMarkRead(fixtureIds.idle)).toBe(false);
    await host.markUnread(fixtureIds.idle);
    await until(() => host.sessionBucket(fixtureIds.idle) === "attention", "the unread mark");
    expect(host.canMarkRead(fixtureIds.idle)).toBe(true);
    expect(host.canMarkUnread(fixtureIds.idle)).toBe(false);
    const views = () => fake.calls.filter((call) => call.path === `/api/session/${fixtureIds.idle}/view`).length;
    await host.markRead(fixtureIds.idle);
    await until(() => host.sessionBucket(fixtureIds.idle) === "idle", "the mark to clear");
    // It completed before it was last viewed: nothing to view.
    expect(views()).toBe(0);
  });

  test("Mark as read views a session that completed since; unread applies only to quiet roots", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    expect(host.sessionBucket(fixtureIds.readyToReview)).toBe("attention");
    expect(host.canMarkRead(fixtureIds.readyToReview)).toBe(true);
    expect(host.canMarkRead(fixtureIds.failed)).toBe(true);
    await host.markRead(fixtureIds.readyToReview);
    expect(fake.calls.some((call) => call.path === `/api/session/${fixtureIds.readyToReview}/view`)).toBe(true);
    await until(() => host.sessionBucket(fixtureIds.readyToReview) === "idle", "the view");
    for (const id of [fixtureIds.working, fixtureIds.needsPermission, fixtureIds.childDone]) expect(host.canMarkUnread(id)).toBe(false);
  });
});

describe("archive and reads", () => {
  test("an archive is pending only until the host answers: committed, declined or refused, nothing stays pending", async () => {
    const { core, host } = await ready();
    const id = fixtureIds.idle;
    const pendingWhileAsked: boolean[] = [];
    const ask = (answer: boolean) => () => (pendingWhileAsked.push(host.archivePending(id)), answer);
    expect(await host.archiveBranch(id, ask(false))).toBe(false);
    expect([host.archivePending(id), host.session(id)?.time.archived]).toEqual([false, undefined]);
    let refuse = true;
    const stop = fixtureTransport(core).addRpcHandler(async (method) => {
      if (method === "sessions.archive" && refuse) throw new FakeCallError(409, { message: "The tree changed" });
      return undefined;
    });
    expect(await host.archiveBranch(id, ask(true)).catch((error: unknown) => String(error))).toContain("The tree changed");
    expect([host.archivePending(id), host.session(id)?.time.archived]).toEqual([false, undefined]);
    refuse = false;
    expect(await host.archiveBranch(id, ask(true))).toBe(true);
    expect(host.archivePending(id)).toBe(false);
    expect(typeof host.session(id)?.time.archived).toBe("number");
    expect(pendingWhileAsked).toEqual([true, true, true]);
    stop();
  });

  test("findSession reads a missing session as null and passes any other failure on", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    expect(await host.findSession("ses_missing")).toBe(null);
    fake.failures.set(`GET /api/session/${fixtureIds.idle}`, new Error("The host broke"));
    expect(await host.findSession(fixtureIds.idle).catch((error: unknown) => String(error))).toContain("The host broke");
  });
});

describe("host callouts", () => {
  test("version mismatch, refused subscription and OpenCode down, with their Retry", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    expect(host.eventStatus()).toEqual({ status: "live" });
    expect([host.availability(), host.availabilityMessage(), host.availabilityRetry()]).toEqual(["ready", null, null]);
    fake.setVersionMismatch("OpenCode 1.0.0 is older than 1.2.0");
    expect(host.availability()).toBe("version");
    expect(host.versionMismatch()).toBe("OpenCode 1.0.0 is older than 1.2.0");
    expect([host.availabilityMessage(), host.availabilityRetry()]).toEqual(["OpenCode version is not supported", null]);
    fake.setVersionMismatch(null);

    fake.setEventsState({ status: "failed", error: { code: "access_denied", message: "Not allowed" } });
    expect([host.availability(), host.availabilityMessage(), host.availabilityRetry()]).toEqual([
      "refused",
      "OpenCode session subscription failed",
      "events",
    ]);
    await host.retryAvailability();
    expect(fake.eventRetries).toBe(1);
    expect(host.availability()).toBe("ready");

    fake.setEventsState({ status: "upstream_down" });
    expect([host.availability(), host.availabilityMessage(), host.availabilityRetry()]).toEqual([
      "unavailable",
      "OpenCode is unavailable",
      null,
    ]);
    expect(host.eventsState()?.events.status).toBe("upstream_down");
    expect(host.eventStatus()).toEqual({ status: "upstream_down" });
    fake.setEventsState({ status: "live" });
    expect(host.availability()).toBe("ready");
  });

  test("an unreadable session list reads unavailable or error; Retry reads it again", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    fake.failures.set("GET /api/session", Object.assign(new Error("OpenCode is starting"), { code: "location_not_ready" }));
    fake.frame({ type: "reset", reason: "restart" });
    await until(() => host.phase() === "error", "the failed read");
    expect([host.availability(), host.availabilityRetry()]).toEqual(["unavailable", "refresh"]);
    fake.failures.set("GET /api/session", new Error("Internal error"));
    await host.retryAvailability();
    expect([host.availability(), host.availabilityMessage()]).toEqual(["error", "Could not load sessions"]);
    fake.failures.clear();
    await host.retryAvailability();
    expect(host.availability()).toBe("ready");
    // A host that is away needs no callout.
    fixtureLink(core).setStatus("offline");
    expect([host.availability(), host.availabilityMessage()]).toEqual(["disconnected", null]);
  });

  test("the daemon-outdated callout names the refused daemon's release and the side to update", async () => {
    const { core } = await ready();
    const fake = fixtureTransport(core);
    const { HostStore } = await import("./host-store");
    const link = new FakeLink(fake, { refusedDaemonVersion: "0.1.9" });
    const store = new HostStore("old", () => ({ id: "old", kind: "remote", label: "Lab", url: "ws://lab:3737/ws" }), link);
    expect(store.daemonOutdated("0.1.10")).toMatchObject({
      title: "Daemon out of date",
      description: ["Lab runs daemon v0.1.9. This app is v0.1.10.", "Update the Hoorse binary on that computer, then restart the daemon."],
      dismissalKey: "daemon-outdated:srv_fixture:0.1.9",
    });
    expect(store.daemonOutdated("0.1.8")).toMatchObject({
      title: "App out of date",
      description: ["Lab runs daemon v0.1.9. This app is v0.1.8.", "Update Hoorse on this device."],
    });
    expect(store.daemonOutdated("0.1.9")).toBe(null);
    expect(core.host("local")!.daemonOutdated("0.1.10")).toBe(null); // nothing refused
    store.dispose();
  });
});

describe("rows without a sidebar model", () => {
  test("quietness and Mark as done for a tree node (history rows)", async () => {
    const { core, host } = await ready();
    await until(() => host.doneSupported(), "the done marks");
    const tree = sessionTree(core.hosts());
    const parent = findNode(tree, fixtureIds.parent)!;
    const idle = findNode(tree, fixtureIds.idle)!;
    expect(nodeBucket(core.hosts(), parent, "quietness")).toBe("waiting");
    expect(canMarkNodeDone(core.hosts(), parent)).toBe(false);
    expect(nodeBucket(core.hosts(), idle, "quietness")).toBe("idle");
    expect(canMarkNodeDone(core.hosts(), idle)).toBe(true);
    // A background shell keeps the row from being quiet, though the session itself allows it.
    fixtureTransport(core).startBackgroundShell(fixtureIds.idle);
    await until(() => host.sessionRunningJobs(fixtureIds.idle).length === 1, "the shell");
    expect(host.canMarkDone(fixtureIds.idle)).toBe(true);
    expect(canMarkNodeDone(core.hosts(), idle)).toBe(false);
  });
});

describe("host badges", () => {
  test("the local host hides its badge by default, a remote one shows its name", async () => {
    const core = createFixtureCore({ now: NOW, streamDelayMs: 1 });
    const badges = hostBadges(core.hosts(), true);
    expect(badges.has("local")).toBe(false);
    expect(badges.get("buildbox")).toEqual({ hostId: "buildbox", label: "Build box", color: "none", showLabel: true });
    expect(hostBadges(core.hosts(), false).size).toBe(0);
  });
});

describe("sidebar Usage row", () => {
  test("reads the Claude pool through the plugin; a pool event reads it again", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    withExtFixtures(core, { now: NOW });
    const daemon = extFixture(core).daemon;
    daemon.quotaError = { code: "unsupported", message: "This host reads the Claude pool through OpenCode now. Update the app." };
    fake.ccProxyQuota = fixtureCcProxyQuota(NOW);
    const release = claudePool(host).retain();
    await until(() => sidebarUsageAverages(host, DEFAULT_USAGE_PREFERENCES).length === 1, "the usage reads");
    expect(sidebarUsageAverages(host, DEFAULT_USAGE_PREFERENCES).map((average) => average.sourceId)).toEqual(["claude"]);
    expect([fake.ccProxyQuotaReads, daemon.quotaReads]).toEqual([1, 0]);
    fake.emit("rpc.opencode-improved.ccproxy.event", { type: "quota" });
    await until(() => fake.ccProxyQuotaReads === 2 && hostClaudePool(host).phase === "ready", "the re-read");
    // cc-proxy down: the row says so instead of a figure.
    fake.ccProxyQuota = Object.assign(new Error("cc-proxy is not running"), { code: "unavailable" });
    fake.emit("rpc.opencode-improved.ccproxy.event", { type: "quota" });
    await until(() => sidebarUsageAverages(host, DEFAULT_USAGE_PREFERENCES)[0]?.label === "Claude: cc-proxy not running", "the failure");
    release();
  });

  test("lists the Claude pool from the host's usage reports (older host: daemon pool)", async () => {
    const { core, host } = await ready();
    withExtFixtures(core, { now: NOW });
    const release = claudePool(host).retain();
    await until(() => sidebarUsageAverages(host, DEFAULT_USAGE_PREFERENCES).length === 1, "the usage reads");
    const averages = sidebarUsageAverages(host, DEFAULT_USAGE_PREFERENCES);
    expect(averages.map((average) => average.sourceId)).toEqual(["claude"]);
    for (const average of averages) expect(average.percentText).toMatch(/%$/);
    release();
  });
});