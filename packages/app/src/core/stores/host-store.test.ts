// The stores over a fixture host: sync, statuses of every fixture session, the sidebar model,
// live events (a streamed turn), actions (prompt with a msg_ id, permission and form replies,
// rename, archive) and message paging. Runs the real HostStore on the in-memory FakeTransport.
import { deferred, readyFixtureCore, until } from "../fixtures/test-helpers";
import { afterEach, describe, expect, test } from "nsh/test";
import { computed, effect } from "nsh";
import { createFixtureCore, fixtureIds, fixtureLink, fixtureTransport, FOLDERS, FIXTURE_CONTROL, disposeFixtureCores } from "../fixtures";
import { buildSidebarProjects, buildStatusGroups, nodeBucket, sessionTree } from "./sidebar";
import { sidebarRowSource, type SessionNode } from "../model/tree";
import type { Core } from "../core";
import type { OpenCodeCallResult } from "../transport";
import { hostReadState, type HostStore } from "./host-store";

afterEach(disposeFixtureCores);

const NOW = Date.now();

async function ready(options: Parameters<typeof createFixtureCore>[0] = {}): Promise<{ core: Core; host: HostStore }> {
  const { core, host } = await readyFixtureCore({ now: NOW, streamDelayMs: 1, ...options }, "the fixture host to sync");
  return { core, host };
}


describe("fixture host", () => {
  test("a read waits while the host connects and goes once it's online; an offline or gone host reads offline", async () => {
    const { core, host } = await ready();
    const link = fixtureLink(core, host.id);
    expect([host.readState(), hostReadState(host)]).toEqual(["online", "online"]);
    for (const [status, read] of [["connecting", "connecting"], ["idle", "connecting"], ["offline", "offline"], ["error", "offline"]] as const) {
      link.setStatus(status);
      expect(host.readState()).toBe(read);
    }
    expect([hostReadState(undefined), hostReadState(null)]).toEqual(["offline", "offline"]);
  });

  test("syncs sessions, projects and the control folder", async () => {
    const { core, host } = await ready();
    expect(host.sessions().length).toBe(16);
    expect(host.controlFolder()).toBe(FIXTURE_CONTROL);
    expect(host.projects().map((project) => project.id)).toContain("prj_aurora");
    expect(host.sessions().map((session) => session.time.updated)).toEqual(
      [...host.sessions()].map((session) => session.time.updated).sort((a, b) => b - a),
    );
  });

  test("a stalled pending-inputs read does not block the session catalog", async () => {
    const core = createFixtureCore({ now: NOW, streamDelayMs: 1 });
    const host = core.host("local")!;
    const fake = fixtureTransport(core);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.addRpcHandler(async (method) => {
      if (method === "sessions.pending.list") await gate;
    });
    const syncing = host.sync();
    // The catalog publishes and the phase settles ready while the pending read is still held
    // (app-lifecycle-offline: a stalled plugin read must not block another session).
    await until(() => host.phase() === "ready" && host.sessions().length === 16, "the catalog while pending stalls");
    expect(host.session(fixtureIds.idle)?.title).toBe("Explain the event bus");
    // Projects publish with the catalog, and sync() itself settles, all ungated.
    await until(() => host.projects().length > 0, "projects while pending stalls");
    let settled = false;
    void syncing.then(() => {
      settled = true;
    });
    await until(() => settled, "sync to settle while pending stalls");
    release();
    await syncing;
    await until(() => host.sessionPermissions(fixtureIds.needsPermission).length > 0, "pending inputs after the read lands");
    await until(() => host.sessionForms(fixtureIds.needsAnswer).length > 0, "the discovered form after the read lands");
  });
  test("permission events and native reads during a stalled pending read survive its late answer", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    const held = host.sessionPermissions(fixtureIds.needsPermission)[0]!;
    expect(held.id).toBe("per_fx_migration");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = 0;
    const asked: string[][] = [];
    fake.addRpcHandler(async (method, input) => {
      if (method !== "sessions.pending.list") return undefined;
      asked.push(input.sessions.map((session: { id: string }) => session.id));
      if (entered++) return undefined;
      // What the host had as it was asked, and not what the rest of the test changes.
      const output = { permissions: [...fake.permissions], forms: [...fake.forms] };
      await gate;
      return { output };
    });
    // A request no event touches: it shows up only through the late answer, which proves it landed.
    fake.permissions.push({ id: "per_late_only", sessionID: fixtureIds.working, action: "shell", resources: ["pwd"], metadata: {}, message: "Run pwd?" });
    const syncing = host.sync();
    await until(() => entered > 0, "the pending read to start");
    // During the stall: a new request is asked for the idle session, and the held one is replied to.
    const during = { id: "per_during_stall", sessionID: fixtureIds.idle, action: "shell", resources: ["ls"], metadata: {}, message: "Run ls?" };
    fake.permissions = [...fake.permissions.filter((request) => request.id !== held.id && request.sessionID !== fixtureIds.longTimeline), during];
    host.handleEvent({ type: "permission.asked", data: during } as never);    host.handleEvent({ type: "permission.replied", data: { sessionID: fixtureIds.needsPermission, requestID: held.id, reply: "once" } } as never);
    // An open timeline's native read can settle a request without emitting a discovery event.
    expect(host.sessionPermissions(fixtureIds.longTimeline).length).toBeGreaterThan(0);
    host.setSessionInputs(fixtureIds.longTimeline, [], null);
    release();
    await syncing;
    await until(() => host.sessionPermissions(fixtureIds.working).length === 1, "the late answer to land");
    // The late answer (which lists neither the new request nor excludes the replied one) must not
    // lose the asked one or resurrect the replied one.
    expect(host.sessionPermissions(fixtureIds.idle).map((request) => request.id)).toContain("per_during_stall");
    expect(host.sessionPermissions(fixtureIds.needsPermission).map((request) => request.id)).not.toContain(held.id);
    expect(host.sessionPermissions(fixtureIds.longTimeline)).toHaveLength(0);
    // The chats whose part of the late answer was left out are asked for again, and no others.
    expect(asked.slice(1).map((ids) => ids.sort())).toEqual([[fixtureIds.needsPermission, fixtureIds.longTimeline].sort()]);
  });

  test("a card answered elsewhere goes, and a new one shows, whatever else the chat did while the cards were read", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    const { idle, needsPermission } = fixtureIds;
    const ids = (session: string) => host.sessionPermissions(session).map((request) => request.id);
    // The reset skipped the events of both changes.
    fake.permissions = [
      ...fake.permissions.filter((request) => request.sessionID !== needsPermission),
      { id: "per_unheard", sessionID: idle, action: "shell", resources: ["ls"], metadata: {}, message: "Run ls?" },
    ];
    const gate = deferred<void>();
    let reads = 0;
    fake.addRpcHandler(async (method) => {
      if (method === "sessions.pending.list" && !reads++) await gate.promise;
      return undefined;
    });
    fake.frame({ type: "reset", reason: "restart" });
    await until(() => reads === 1, "the pending read to start");
    for (const sessionID of [idle, needsPermission]) fake.emit("session.renamed", { sessionID, title: "Renamed meanwhile" });
    // Another card of the same chat: its event says nothing of the one the reset skipped.
    fake.permissions.push({ id: "per_heard", sessionID: idle, action: "shell", resources: ["pwd"], metadata: {}, message: "Run pwd?" });
    fake.emit("permission.asked", fake.permissions.at(-1)! as never);
    gate.resolve();
    await until(() => ids(idle).length === 2, "both cards");
    expect(ids(idle)).toEqual(["per_unheard", "per_heard"]);
    expect(ids(needsPermission)).toEqual([]);
  });  describe("an execution ending reconciles held permissions with what OpenCode still lists", () => {
    const PERMISSION_ROUTE = /^\/api\/session\/[^/]+\/permission$/;
    /** Answers the permission list read with `reply` (counting reads); everything else passes through. */
    function answerPermissionList(core: Core, reply: OpenCodeCallResult | (() => Promise<OpenCodeCallResult>)) {
      let reads = 0;
      fixtureTransport(core).addRoute((call) => {
        if (call.method !== "GET" || !PERMISSION_ROUTE.test(call.path)) return undefined;
        reads += 1;
        return typeof reply === "function" ? reply() : reply;
      });
      return { reads: () => reads };
    }
    const json = (status: number, data: unknown): OpenCodeCallResult => ({ status, headers: {}, body: { encoding: "json", data } });
    const settleWindow = () => new Promise((resolve) => setTimeout(resolve, 60));

    test("stopping the turn settles a permission the server dropped, with no timeline open", async () => {
      const { core, host } = await ready({ autoReply: false });
      const fake = fixtureTransport(core);
      const [request] = host.sessionPermissions(fixtureIds.needsPermission);
      expect(request?.id).toBe("per_fx_migration");
      // The server drops the request without permission.replied when the execution is interrupted.
      fake.permissions = fake.permissions.filter((entry) => entry.id !== request!.id);
      fake.emit("session.execution.interrupted", { sessionID: fixtureIds.needsPermission });
      await until(() => host.sessionPermissions(fixtureIds.needsPermission).length === 0, "the dropped permission to settle");
      expect(host.sessionBucket(fixtureIds.needsPermission)).not.toBe("needs_input");
    });

    test("a permission the server still lists stays held", async () => {
      const { core, host } = await ready({ autoReply: false });
      const read = answerPermissionList(core, json(200, { data: fixtureTransport(core).permissions.filter((entry) => entry.sessionID === fixtureIds.needsPermission) }));
      fixtureTransport(core).emit("session.execution.interrupted", { sessionID: fixtureIds.needsPermission });
      await until(() => read.reads() === 1, "the permission list read");
      await settleWindow();
      expect(host.sessionPermissions(fixtureIds.needsPermission).map((request) => request.id)).toEqual(["per_fx_migration"]);
      expect(host.sessionBucket(fixtureIds.needsPermission)).toBe("needs_input");
    });

    test("a permission asked after the read began stays while the dropped one settles", async () => {
      const { core, host } = await ready({ autoReply: false });
      const fake = fixtureTransport(core);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const read = answerPermissionList(core, async () => {
        await gate;
        // The server dropped the held request and does not list the one asked meanwhile (the read began first).
        return json(200, { data: [] });
      });
      fake.emit("session.execution.interrupted", { sessionID: fixtureIds.needsPermission });
      await until(() => read.reads() === 1, "the permission list read");
      host.handleEvent({
        type: "permission.asked",
        data: { id: "per_after_read", sessionID: fixtureIds.needsPermission, action: "shell", resources: ["ls"], metadata: {}, message: "Run ls?" },
      } as never);
      release();
      await until(() => !host.sessionPermissions(fixtureIds.needsPermission).some((request) => request.id === "per_fx_migration"), "the dropped permission to settle");
      expect(host.sessionPermissions(fixtureIds.needsPermission).map((request) => request.id)).toEqual(["per_after_read"]);
    });

    // A reply that is not a permission list (a success without one, or a failure) is not "the server
    // lists nothing": it must never clear what is held.
    const unreadable: Array<[string, OpenCodeCallResult]> = [
      ["a 204 with no body", { status: 204, headers: {}, body: { encoding: "empty" } }],
      ["a 200 with an empty body", { status: 200, headers: {}, body: { encoding: "empty" } }],
      ["a gateway page", { status: 200, headers: {}, body: { encoding: "base64", data: "PGh0bWw+" } }],
      ["a body without data", json(200, {})],
      ["a null body", json(200, null)],
      ["a data field that is not a list", json(200, { data: "nope" })],
      ["a string body", json(200, "ok")],
      ["a bare array (not a 2.5.1 reply)", json(200, [])],
      ["a failed read", json(500, { message: "boom" })],
    ];
    for (const [name, reply] of unreadable) {
      test(`${name} leaves the held permissions unchanged`, async () => {
        const { core, host } = await ready({ autoReply: false });
        const read = answerPermissionList(core, reply);
        fixtureTransport(core).emit("session.execution.interrupted", { sessionID: fixtureIds.needsPermission });
        await until(() => read.reads() === 1, "the permission list read");
        await settleWindow();
        expect(host.sessionPermissions(fixtureIds.needsPermission).map((request) => request.id)).toEqual(["per_fx_migration"]);
        expect(host.sessionBucket(fixtureIds.needsPermission)).toBe("needs_input");
      });
    }

    test("a genuinely empty list ({ data: [] }) settles every held permission", async () => {
      const { core, host } = await ready({ autoReply: false });
      const read = answerPermissionList(core, json(200, { data: [] }));
      fixtureTransport(core).emit("session.execution.interrupted", { sessionID: fixtureIds.needsPermission });
      await until(() => read.reads() === 1, "the permission list read");
      await until(() => host.sessionPermissions(fixtureIds.needsPermission).length === 0, "the held permission to settle");
    });
  });
  test("derives every status the fixtures stand for", async () => {
    const { core, host } = await ready();
    const bucket = (id: string) => host.sessionBucket(id);
    expect(bucket(fixtureIds.working)).toBe("running");
    expect(bucket(fixtureIds.needsPermission)).toBe("needs_input");
    expect(bucket(fixtureIds.needsAnswer)).toBe("needs_input");
    expect(bucket(fixtureIds.longTimeline)).toBe("needs_input");
    expect(bucket(fixtureIds.readyToReview)).toBe("attention");
    expect(bucket(fixtureIds.failed)).toBe("failed");
    expect(bucket(fixtureIds.idle)).toBe("idle");
    expect(bucket(fixtureIds.notes)).toBe("idle");
    expect(bucket(fixtureIds.untitled)).toBe("idle");
    expect(bucket(fixtureIds.childRunning)).toBe("running");
    await until(() => host.doneSupported(), "the done marks");
    expect(bucket(fixtureIds.done)).toBe("done");
    expect(bucket(fixtureIds.agedDone)).toBe("done");
    // A retry shows as Waiting only while its timeline is open (like the app's nativeStatus).
    expect(bucket(fixtureIds.waitingRetry)).toBe("running");
    const timeline = host.openSession(fixtureIds.waitingRetry);
    await until(() => timeline.state() === "ready", "the retry timeline");
    expect(host.sessionStatus(fixtureIds.waitingRetry)?.type).toBe("retry");
    expect(bucket(fixtureIds.waitingRetry)).toBe("waiting");
    expect(host.sessionBucket(fixtureIds.waitingRetry)).toBe("waiting");
    timeline.release();
    // Left while it runs, it stays live (opencode/index.ts `lingerLeft`; instant-switch.test.ts).
    expect(host.chats.heldSessions()).toEqual([fixtureIds.waitingRetry]);
    expect(bucket(fixtureIds.waitingRetry)).toBe("waiting");
  });
});

describe("sidebar model", () => {
  test("groups sessions by project without the control folder and lists root sessions only", async () => {
    const { core } = await ready();
    await until(() => core.host("buildbox")!.link.status() === "offline", "the remote host to drop");
    const { projects } = buildSidebarProjects(core.hosts());
    const local = projects.filter((project) => project.serverId === "local");
    // OpenCode's global project is canonical "/", which the app names "/" and sorts first.
    expect(local.map((project) => project.name)).toEqual(["/", "Aurora", "harbor-api", "Signal Lab"]);
    expect(projects.some((project) => project.directory === FIXTURE_CONTROL)).toBe(false);
    const aurora = local.find((project) => project.name === "Aurora")!;
    const parent = aurora.nodes.find((node) => node.session.id === fixtureIds.parent)!;
    // Root sessions only: no child keeps a row, in the parent's folder or another; the row's
    // status source still holds both.
    expect(parent.children).toEqual([]);
    expect(sidebarRowSource(parent).children.map((node) => node.session.id).sort()).toEqual(
      [fixtureIds.childDone, fixtureIds.childRunning].sort(),
    );
    // Created sort: newest first.
    const created = aurora.nodes.map((node) => node.session.time.created);
    expect(created).toEqual([...created].sort((a, b) => b - a));
    // The worktree session groups under the project that recorded the worktree.
    expect(aurora.nodes.some((node) => node.session.id === fixtureIds.worktree)).toBe(true);
    // The offline host keeps its last-known project.
    expect(projects.filter((project) => project.serverId === "buildbox").map((project) => project.name)).toEqual(["ingest"]);
  });

  test("rolls a working child up into its idle parent and builds status groups", async () => {
    const { core, host } = await ready();
    await until(() => host.doneSupported(), "the done marks");
    await until(() => core.host("buildbox")!.link.status() === "offline", "the remote host to drop");
    const { projects } = buildSidebarProjects(core.hosts());
    const roots = projects.flatMap((project) => project.nodes);
    const bucket = (node: SessionNode) => nodeBucket(core.hosts(), node);
    const parent = roots.find((node) => node.session.id === fixtureIds.parent)!;
    expect(host.sessionBucket(fixtureIds.parent)).toBe("idle");
    expect(bucket(parent)).toBe("waiting");
    const groups = buildStatusGroups(roots, bucket);
    expect(groups.map((group) => group.key)).toEqual(["needs_input", "attention", "failed", "running", "waiting", "idle", "done", "unknown"]);
    expect(groups.find((group) => group.key === "unknown")!.nodes.map((node) => node.serverId)).toEqual(["buildbox", "buildbox"]);
    expect(groups.find((group) => group.key === "needs_input")!.nodes.map((node) => node.session.id).sort()).toEqual(
      [fixtureIds.longTimeline, fixtureIds.needsAnswer, fixtureIds.needsPermission].sort(),
    );
    // One bucket read per root, however many status groups exist.
    let reads = 0;
    buildStatusGroups(roots, (node) => {
      reads++;
      return bucket(node);
    });
    expect(reads).toBe(roots.length);
  });
});

describe("timeline", () => {
  test("an older page that fails reads as olderError, not the session's read failure, and a retry that works clears it", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const timeline = host.openSession(fixtureIds.longTimeline);
    await until(() => timeline.state() === "ready", "the timeline");
    let fail = true;
    fake.addRoute((call) => {
      if (!fail || call.method !== "GET" || !call.query?.cursor || !/\/message$/.test(call.path)) return undefined;
      throw new Error("History page unavailable");
    });
    await timeline.loadOlder();
    expect([timeline.olderError(), timeline.error(), timeline.state()]).toEqual(["History page unavailable", null, "ready"]);
    expect(timeline.messages()).toHaveLength(20);
    fail = false;
    const retry = timeline.loadOlder();
    // The retry clears it as it starts (`TimelineSyncErrorCallout` reads "Retrying…").
    expect([timeline.olderError(), timeline.loadingOlder()]).toEqual([null, true]);
    await retry;
    expect([timeline.olderError(), timeline.loadingOlder()]).toEqual([null, false]);
    expect(timeline.messages()).toHaveLength(40);
    timeline.release();
  });

  test("loads the latest 20 messages, then older pages", async () => {
    const { core, host } = await ready();
    const timeline = host.openSession(fixtureIds.longTimeline);
    await until(() => timeline.state() === "ready", "the timeline");
    const total = fixtureTransport(core).messages(fixtureIds.longTimeline).length;
    expect(total).toBeGreaterThan(40);
    expect(timeline.messages()).toHaveLength(20);
    expect(timeline.hasOlder()).toBe(true);
    const newest = timeline.messages().at(-1)!.id;
    await timeline.loadOlder();
    expect(timeline.messages()).toHaveLength(40);
    await timeline.loadOlder();
    expect(timeline.messages()).toHaveLength(total);
    expect(timeline.hasOlder()).toBe(false);
    expect(timeline.messages().at(-1)!.id).toBe(newest);
    const ids = timeline.messages().map((message) => message.id);
    expect(ids).toEqual([...ids].sort());
    expect(timeline.permissions().map((request) => request.id)).toEqual(["per_fx_edit"]);
    expect(timeline.stream().running).toBe(true);
    timeline.release();
  });

  test("shows a queued prompt from the inbox at the end", async () => {
    const { core, host } = await ready();
    const timeline = host.openSession(fixtureIds.working);
    await until(() => timeline.state() === "ready", "the timeline");
    expect(timeline.inbox().map((item) => item.delivery)).toEqual(["queue"]);
    expect(timeline.messages().at(-1)).toMatchObject({ type: "user", text: "Also add a test for the 30 s cap." });
    timeline.release();
  });

  test("shares one timeline between holders until the last release, then keeps it resident", async () => {
    const { core, host } = await ready();
    const first = host.openSession(fixtureIds.idle);
    const second = host.openSession(fixtureIds.idle);
    expect(second).toBe(first);
    first.release();
    expect(host.timeline(fixtureIds.idle)).toBe(first);
    await until(() => second.state() === "ready", "the settled chat");
    second.release();
    // The last release leaves the idle chat resident with its range:
    // the next open reuses it instead of re-reading.
    expect(host.timeline(fixtureIds.idle)).toBe(first);
    const reopened = host.openSession(fixtureIds.idle);
    expect(reopened).toBe(first);
    reopened.release();
  });

  test("streams a turn live: running, deltas, then idle and unread", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    const before = timeline.messages().length;
    const streaming = fake.streamTurn(fixtureIds.idle, { text: "All good." });
    await until(() => host.sessionBucket(fixtureIds.idle) === "running", "the turn to start");
    await until(() => timeline.messages().some((m) => m.type === "assistant" && m.content.some((p) => p.type === "text" && p.text.length > 0 && p.text !== "All good.")) || timeline.messages().length > before, "deltas");
    await streaming;
    await until(() => host.sessionBucket(fixtureIds.idle) === "attention", "the turn to end unread");
    const last = timeline.messages().slice(-2);
    expect(last.map((message) => message.type)).toEqual(["assistant", "idle"]);
    expect(last[0]).toMatchObject({ type: "assistant", finish: "stop" });
    const assistant = last[0]!;
    if (assistant.type !== "assistant") throw new Error("not an assistant");
    expect(assistant.content.map((part) => part.type)).toEqual(["reasoning", "tool", "text"]);
    expect(assistant.content[2]).toEqual({ type: "text", text: "All good." });
    expect(timeline.stream().running).toBe(false);
    timeline.release();
  });

  test("a streamed delta leaves the chat's status alone, so the lists that read it don't run again", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the timeline");
    let runs = 0;
    effect(() => {
      runs++;
      host.sessionStatus(fixtureIds.idle);
    });
    const deltas = () => fake.emitted.filter((event) => event.type.endsWith(".delta") && (event.data as { sessionID?: unknown }).sessionID === fixtureIds.idle).length;
    const before = deltas();
    await fake.streamTurn(fixtureIds.idle, { text: "one two three four five six seven eight nine ten eleven twelve" });
    expect(deltas() - before).toBeGreaterThan(10);
    // Busy as the turn starts and idle as it ends, not once per delta.
    expect(runs).toBeLessThanOrEqual(5);
    timeline.release();
  });

  test("an unchanged chat is probe-verified on a stream reset instead of fully re-read", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "ready", "the idle chat");
    const messageReads = (limit: string) =>
      fake.calls.filter((call) => call.path === `/api/session/${fixtureIds.idle}/message` && call.query?.limit === limit).length;
    const fullBefore = messageReads("20");
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => messageReads("1") >= 1, "the verification probe", 5000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The probe settled the chat: no full latest-page re-read ran for the reset.
    expect(messageReads("20")).toBe(fullBefore);
    expect(timeline.state()).toBe("ready");
    expect(timeline.messages().length).toBeGreaterThan(0);
    timeline.release();
  });

  test("a reset re-reads a chat whose catalog advanced before the probe, even at the same newest message", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const id = fixtureIds.idle;
    const timeline = host.openSession(id);
    try {
      await until(() => timeline.state() === "ready", "the held chat");
      const fullReads = () => fake.calls.filter((call) => call.path === `/api/session/${id}/message` && call.query?.limit === "20").length;
      const original = fake.sessions.get(id)!;
      const before = fullReads();
      fake.sessions.set(id, { ...original, time: { ...original.time, updated: original.time.updated + 1 } });
      await host.sync();
      expect(timeline.info()?.time.updated).toBe(original.time.updated + 1);
      await timeline.load("reconnect");
      expect(fullReads()).toBe(before + 1);

      // The next reset must also re-read when execution is active even though session.get
      // and the latest message have the same timestamps as the held range.
      fake.active.add(id);
      await timeline.load("reconnect");
      expect(fullReads()).toBe(before + 2);
    } finally {
      timeline.release();
      core.dispose();
    }
  });
});

describe("actions", () => {
  test("sends a prompt with a client msg_ id and the reply streams back", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const timeline = host.openSession(fixtureIds.notes);
    await until(() => timeline.state() === "ready", "the timeline");
    const item = await host.sendPrompt(fixtureIds.notes, { text: "Shorten it." });
    expect(item.id).toMatch(/^msg_[a-f0-9]{12}[0-9A-Za-z]{14}$/);
    const call = fake.calls.find((entry) => entry.path.endsWith("/prompt"))!;
    expect((call.body as { id: string }).id).toBe(item.id);
    expect(timeline.messages().some((message) => message.id === item.id)).toBe(true);
    await until(() => timeline.messages().at(-1)?.type === "idle", "the reply", 5000);
    // Sending again with the same id does not duplicate the prompt.
    await host.sendPrompt(fixtureIds.notes, { text: "Shorten it.", id: item.id });
    expect(timeline.messages().filter((message) => message.id === item.id)).toHaveLength(1);
    timeline.release();
  });

  test("answers a permission and a form, which clears Needs You", async () => {
    const { core, host } = await ready({ autoReply: false });
    const [request] = host.sessionPermissions(fixtureIds.needsPermission);
    await host.replyPermission(request!, "once");
    await until(() => host.sessionPermissions(fixtureIds.needsPermission).length === 0, "the permission to clear");
    expect(host.sessionBucket(fixtureIds.needsPermission)).toBe("running");
    const [form] = host.sessionForms(fixtureIds.needsAnswer);
    await host.replyForm(form!, { q0: "redis", q1: ["ttl"], q2: true } as never);
    await until(() => host.sessionForms(fixtureIds.needsAnswer).length === 0, "the form to clear");
    expect(host.sessionBucket(fixtureIds.needsAnswer)).toBe("running");
  });

  test("a read receipt newer than the held catalog record does not invalidate the reset probe", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const id = fixtureIds.idle;
    const timeline = host.openSession(id);
    try {
      await until(() => timeline.state() === "ready", "the held chat");
      const listed = fake.sessions.get(id)!;
      const detail = { ...listed, time: { ...listed.time, viewed: (listed.time.viewed ?? listed.time.updated) + 1 } };
      expect(detail.time.viewed).not.toBe(listed.time.viewed);
      fake.addRoute((call) => call.method === "GET" && call.path === `/api/session/${id}`
        ? { status: 200, headers: {}, body: { encoding: "json", data: { data: detail } } }
        : undefined);
      const reads = (limit: string) => fake.calls.filter((call) =>
        call.path === `/api/session/${id}/message` && call.query?.limit === limit).length;
      const fullBefore = reads("20");
      await timeline.load("reconnect");
      expect(reads("1")).toBe(1);
      expect(reads("20")).toBe(fullBefore);
    } finally {
      timeline.release();
      core.dispose();
    }
  });

  test("renames, archives after inspection, unarchives and deletes", async () => {
    const { core, host } = await ready();
    await host.rename(fixtureIds.idle, "  Event bus walkthrough ");
    await until(() => host.session(fixtureIds.idle)?.title === "Event bus walkthrough", "the rename");
    const check = await host.inspectArchive(fixtureIds.idle);
    await host.archive(fixtureIds.idle, check);
    // The record stays in the catalog marked archived; the tree stops listing it.
    expect(host.session(fixtureIds.idle)?.time.archived).toBeDefined();
    const listed = () => sessionTree(core.hosts()).some((node) => node.session.id === fixtureIds.idle);
    expect(listed()).toBe(false);
    await host.loadArchived();
    expect(host.archivedSessions()!.map((session) => session.id)).toContain(fixtureIds.idle);
    await host.unarchive(fixtureIds.idle);
    await until(() => host.session(fixtureIds.idle)?.time.archived === undefined, "the unarchive");
    expect(listed()).toBe(true);
    expect(host.archivedSessions()!.map((session) => session.id)).not.toContain(fixtureIds.idle);
    await host.deleteSession(fixtureIds.untitled);
    await until(() => !host.session(fixtureIds.untitled), "the delete");
  });

  test("creates a session in a folder and sends its first prompt", async () => {
    const { core, host } = await ready({ autoReply: false });
    const session = await host.createSession({ directory: FOLDERS.lab, text: "Plot the spectrum." });
    expect(host.session(session.id)?.projectID).toBe("prj_lab");
    const prompt = fixtureTransport(core).calls.find((entry) => entry.path === `/api/session/${session.id}/prompt`);
    expect(prompt).toBeDefined();
  });

  test("Create re-reads a stale model against the catalog and sends Mode's permissions", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    const permissions = [{ permission: "edit", pattern: "*", action: "ask" }] as never;
    const catalogReads = () => fake.calls.filter((call) => JSON.stringify(call).includes("catalog.model.list")).length;
    // A fresh read vouches for the model: no catalog read, sent as is.
    const fresh = await host.createSession({
      directory: FOLDERS.lab,
      model: { providerID: "openai", id: "gpt-legacy" },
      modelVerifiedAt: Date.now(),
      permissions,
    });
    expect(catalogReads()).toBe(0);
    const body = fake.calls.find((call) => call.path === "/api/session" && call.method === "POST")?.body as Record<string, unknown>;
    expect(body.permissions).toEqual(permissions);
    expect(fresh.model).toEqual({ providerID: "openai", id: "gpt-legacy" });
    expect(host.createdSession(fresh.id)).toBe(true);
    // A stale read: the host's catalog has the model deprecated, so another one goes.
    const stale = await host.createSession({
      directory: FOLDERS.lab,
      model: { providerID: "openai", id: "gpt-legacy" },
      modelVerifiedAt: Date.now() - 61_000,
    });
    expect(catalogReads()).toBe(1);
    expect(stale.model).not.toEqual({ providerID: "openai", id: "gpt-legacy" });
  });

  test("Create ignores a verification older than the latest catalog read, and sends no model the catalog lacks", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    const catalogReads = () => fake.calls.filter((call) => JSON.stringify(call).includes("catalog.model.list")).length;
    const catalog = host.catalog(FOLDERS.lab);
    await catalog.refresh();
    const latest = catalog.modelsVerifiedAt()!;
    expect(latest).toBeGreaterThan(0);
    // One millisecond before the latest read: fresh by the clock, but the read that landed
    // after it supersedes it, so Create re-resolves instead of trusting it.
    const before = catalogReads();
    const superseded = await host.createSession({
      directory: FOLDERS.lab,
      model: { providerID: "openai", id: "gpt-legacy" },
      modelVerifiedAt: latest - 1,
    });
    expect(catalogReads()).toBeGreaterThan(before);
    expect(superseded.model).not.toEqual({ providerID: "openai", id: "gpt-legacy" });
    // A catalog that lists nothing selectable: Create sends no model at all (the host picks
    // its default) rather than the remembered reference it cannot resolve.
    fake.addRoute((call) =>
      call.method === "POST" && call.path === "/api/rpc/opencode-improved/catalog.model.list"
        ? {
            status: 200,
            headers: {},
            body: {
              encoding: "json",
              data: { output: { location: { directory: FOLDERS.lab }, data: [] } },
            },
          }
        : undefined);
    const unresolved = await host.createSession({
      directory: FOLDERS.lab,
      model: { providerID: "openai", id: "gpt-legacy" },
      modelVerifiedAt: Date.now() - 61_000,
    });
    const body = [...fake.calls].reverse().find((call) => call.path === "/api/session" && call.method === "POST")
      ?.body as Record<string, unknown>;
    expect(body.model).toBeUndefined();
    expect(unresolved.model).not.toEqual({ providerID: "openai", id: "gpt-legacy" });
  });

  test("Create again after a lost reply names the same session, and another once a value changes or it was touched", async () => {
    const { core, host } = await ready({ autoReply: false });
    const fake = fixtureTransport(core);
    let lose = false;
    // OpenCode takes the create, and the reply never arrives.
    fake.addRoute(async (call, next) => {
      if (!lose || call.method !== "POST" || call.path !== "/api/session") return next();
      await next();
      throw new Error("The connection was lost.");
    });
    const create = (title: string) => host.createSession({ directory: FOLDERS.lab, title });
    const made = (title: string) => [...fake.sessions.values()].filter((session) => session.title === title);
    const lost = async (title: string) => {
      lose = true;
      await expect(create(title)).rejects.toThrow("The connection was lost.");
      lose = false;
    };

    await lost("Sweep");
    const retried = await create("Sweep");
    expect(made("Sweep").map((session) => session.id)).toEqual([retried.id]);
    // Once a create answered, the next one is a new chat.
    expect((await create("Sweep")).id).not.toBe(retried.id);

    await lost("Spectrum");
    const other = await create("Spectrum, again");
    expect(made("Spectrum").map((session) => session.id)).not.toContain(other.id);

    // The lost one turned up in the list and was used: the same form makes a new chat.
    await lost("Plot");
    const [first] = made("Plot");
    fake.sessions.set(first!.id, { ...first!, time: { ...first!.time, updated: first!.time.updated + 1_000 } });
    host.upsertSession(fake.sessions.get(first!.id)!);
    expect((await create("Plot")).id).not.toBe(first!.id);
  });

  test("reads files, git and the catalog through the host", async () => {
    const { core, host } = await ready();
    const listing = await host.files.list(FOLDERS.harbor, ".");
    expect(listing.entries.map((entry) => entry.name)).toEqual(["src", "test", "package.json", "README.md"]);
    const file = await host.files.read(FOLDERS.harbor, "README.md");
    expect(host.files.text(file)).toMatch(/^# harbor-api/);
    const diff = await host.git.diff(FOLDERS.harbor);
    expect(diff.map((entry) => entry.file)).toEqual(["src/dispatch/backoff.ts", "test/jitter.test.ts"]);
    const catalog = host.catalog(FOLDERS.harbor);
    await until(() => catalog.state() === "ready", "the catalog");
    expect(catalog.visibleAgents().map((agent) => agent.id)).toEqual(["build", "plan"]);
    expect(catalog.defaultModel()).toEqual({ providerID: "anthropic", id: "claude-sonnet-5-5" });
    expect(catalog.selectableModels().some((model) => model.id === "gpt-legacy")).toBe(false);
  });

  test("catalog events refresh only folders still in projects or sessions", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const known = host.catalog(FOLDERS.harbor);
    await until(() => known.state() === "ready", "the known catalog");
    const abandonedDirectory = "/tmp/hoorse-abandoned-folder";
    const abandoned = host.catalog(abandonedDirectory);
    await until(() => abandoned.state() === "ready", "the abandoned catalog");
    const catalogReads = (directory: string) =>
      fake.calls.filter(
        (call) =>
          call.path === "/api/rpc/opencode-improved/catalog.model.list" &&
          call.query?.["location[directory]"] === directory,
      ).length;
    const knownBefore = catalogReads(FOLDERS.harbor);
    const abandonedBefore = catalogReads(abandonedDirectory);
    fake.emit("model.updated", {});
    await until(() => catalogReads(FOLDERS.harbor) > knownBefore, "the known folder's refresh");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(catalogReads(abandonedDirectory)).toBe(abandonedBefore);
    const link = fixtureLink(core);
    link.setStatus("offline");
    link.setStatus("online");
    await until(() => catalogReads(FOLDERS.harbor) > knownBefore + 1, "the known folder's reconnect refresh");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(catalogReads(abandonedDirectory)).toBe(abandonedBefore);
  });

  // An external model/agent switch patches the session from the event payload at once,
  // then re-reads it; a malformed payload cannot stick.
  test("an external model/agent switch patches at once and re-reads; malformed payloads are ignored", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    fake.emit("session.model.selected", { sessionID: fixtureIds.idle, model: { providerID: "q", id: "beta" } });
    expect(host.session(fixtureIds.idle)?.model).toEqual({ providerID: "q", id: "beta" });
    fake.emit("session.agent.selected", { sessionID: fixtureIds.idle, agent: "plan" });
    expect(host.session(fixtureIds.idle)?.agent).toBe("plan");
    fake.emit("session.model.selected", { sessionID: fixtureIds.idle, model: { providerID: 7, id: "beta" } });
    expect(host.session(fixtureIds.idle)?.model).toEqual({ providerID: "q", id: "beta" });
    fake.emit("session.model.selected", { sessionID: fixtureIds.idle, model: { providerID: "q", id: "beta", variant: "low" } });
    expect(host.session(fixtureIds.idle)?.model).toEqual({ providerID: "q", id: "beta", variant: "low" });
    const reads = () => fake.calls.filter((call) => call.method === "GET" && call.path === `/api/session/${fixtureIds.idle}`).length;
    const before = reads();
    fake.emit("session.model.selected", { sessionID: fixtureIds.idle, model: { providerID: "q", id: "gamma" } });
    await until(() => reads() > before, "the re-read after an external switch");
  });

  test("a session's status does not recompute when another session's timeline opens", async () => {
    const { core, host } = await ready({ offlineHost: false });
    const other = fixtureIds.longTimeline;
    let evaluations = 0;
    const status = computed(() => {
      evaluations += 1;
      return host.sessionStatus(other)?.type;
    });
    expect(status()).toBe("busy");
    const before = evaluations;
    const timeline = host.openSession(fixtureIds.working);
    await until(() => timeline.state() === "ready", "the other session's timeline");
    expect(status()).toBe("busy");
    expect(evaluations).toBe(before);
    timeline.release();
    expect(status()).toBe("busy");
    expect(evaluations).toBe(before);
    // Its own timeline's creation is the session's concern and recomputes it once.
    const own = host.openSession(other);
    await until(() => own.state() === "ready", "its own timeline");
    expect(status()).not.toBeUndefined();
    expect(evaluations).toBe(before + 1);
    own.release();
  });

  test("a host that reconnects re-syncs", async () => {
    const { core, host } = await ready();
    const link = fixtureLink(core);
    link.setStatus("offline");
    expect(host.sessionBucket(fixtureIds.working)).toBe("unknown");
    const reads = fixtureTransport(core).calls.length;
    link.setStatus("online");
    await until(() => fixtureTransport(core).calls.length > reads && host.phase() === "ready", "the re-sync");
    expect(host.sessionBucket(fixtureIds.working)).toBe("running");
  });
});

describe("pending discovery", () => {
  test("a failed discovery reads native inputs only for active sessions without a timeline", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const open = host.openSession(fixtureIds.working);
    await until(() => open.state() === "ready", "the open timeline's initial read");
    const count = (id: string) =>
      ["permission", "form"].map((kind) =>
        fake.calls.filter((call) => call.method === "GET" && call.path === `/api/session/${id}/${kind}`).length,
      );
    expect(count(fixtureIds.working)).toEqual([1, 1]);
    expect(count(fixtureIds.needsAnswer)).toEqual([0, 0]);

    const form = { id: "frm_fallback", sessionID: fixtureIds.needsAnswer, title: "Fallback only", fields: [] };
    fake.forms.push(form);
    fake.failures.set("POST /api/rpc/opencode-improved/sessions.pending.list", new Error("discovery offline"));
    await host.sync();
    await until(() => host.sessionForms(fixtureIds.needsAnswer).some((entry) => entry.id === form.id), "the fallback form to land");
    expect(count(fixtureIds.needsAnswer)).toEqual([1, 1]);
    expect(count(fixtureIds.working)).toEqual([1, 1]);
    open.release();
  });
});

describe("transient OpenCode-unavailable reads", () => {
  test("a message read failing unavailable retries on its own and names the host unavailable meanwhile", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const failure = Object.assign(new Error("OpenCode is unavailable"), { code: "opencode_unavailable" });
    fake.failures.set(`GET /api/session/${fixtureIds.idle}/message`, failure);
    const timeline = host.openSession(fixtureIds.idle);
    await until(() => timeline.state() === "error", "the failed read", 5000);
    expect(host.availability()).toBe("unavailable");
    expect(host.availabilityMessage()).toBe("OpenCode is unavailable");
    fake.failures.delete(`GET /api/session/${fixtureIds.idle}/message`);
    await until(() => timeline.state() === "ready", "the automatic retry", 8000);
    expect(host.availability()).toBe("ready");
    timeline.release();
  });

  test("an unrelated successful chat and a catalog sync do not clear another chat's failure; leaving it does", async () => {
    const { core, host } = await ready();
    const fake = fixtureTransport(core);
    const failure = Object.assign(new Error("OpenCode is unavailable"), { code: "opencode_unavailable" });
    try {
      for (const id of [fixtureIds.idle, fixtureIds.notes]) fake.failures.set(`GET /api/session/${id}/message`, failure);
      const first = host.openSession(fixtureIds.idle);
      const second = host.openSession(fixtureIds.notes);
      await until(() => first.state() === "error" && second.state() === "error", "both failures");
      expect(host.availability()).toBe("unavailable");
      const unrelated = host.openSession(fixtureIds.untitled);
      await until(() => unrelated.state() === "ready", "the unrelated read");
      await host.sync();
      expect(host.availability()).toBe("unavailable");
      first.release();
      expect(host.availability()).toBe("unavailable");
      second.release();
      expect(host.availability()).toBe("ready");
      unrelated.release();
    } finally {
      core.dispose();
    }
  });
});
