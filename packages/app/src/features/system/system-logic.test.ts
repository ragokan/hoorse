// Logic tests of the system package: notification ids and which session events
// notify. The local daemon's are local-daemon/*.test.ts.
//   nsh test src/features/system/system-logic.test.ts
import { afterEach, describe, expect, test } from "nsh/test";
import { mount, signal } from "nsh";
import { configureDesktopEditors } from "../../app";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../core/fixtures";
import { type Core, type HostStore } from "../../core";
import {
  completionNotificationFor,
  configureNotifications,
  useClientPresence,
  localSessionNotifications,
  notificationFor,
  notificationId,
  parseNotificationId,
  useSessionNotifications,
} from "./notifications";
import { configureOpenRunner, openInEditor, openWithDefaultApp, revealInFinder } from "./open";
import { createSidebarState } from "../sidebar/state";

const fixtures: Core[] = [];

function makeCore(): Core {
  const core = createFixtureCore({ offlineHost: false, streamDelayMs: 1 });
  fixtures.push(core);
  return core;
}

afterEach(() => {
  for (const core of fixtures.splice(0)) core.dispose();
});

async function readyHost(core = makeCore()): Promise<HostStore> {
  const host = core.host("local")!;
  const start = Date.now();
  while (host.phase() !== "ready") {
    if (Date.now() - start > 3000) throw new Error("the fixture host never synced");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return host;
}

let nextEvent = 1;
const event = (type: string, data: Record<string, unknown>) => ({ id: `evt_test_${nextEvent++}`, type, data });

describe("session notifications", () => {
  test("iOS and Android show none of their own: no notification, badge or press listener (push only)", () => {
    expect(localSessionNotifications({ desktop: true })).toBe(true);
    expect(localSessionNotifications({ desktop: false })).toBe(false);
    const calls: string[] = [];
    const restore = configureNotifications({
      permission: async () => "granted",
      requestPermission: async () => "granted",
      show: async () => (calls.push("show"), true),
      setBadge: async () => void calls.push("badge"),
      on: () => (calls.push("on"), () => {}),
    });
    try {
      useSessionNotifications({ core: makeCore(), focused: () => null, open: () => {}, enabled: false });
      expect(calls).toEqual([]);
    } finally {
      restore();
    }
  });

  test("ids round-trip; others are not ours", () => {
    const id = notificationId({ hostId: "local", sessionId: "ses_1" }, "permission.asked");
    expect(parseNotificationId(id)).toEqual({ hostId: "local", sessionId: "ses_1" });
    expect(parseNotificationId("hoorse-test-notification")).toBeNull();
    expect(parseNotificationId("session:{bad")).toBeNull();
  });

  test("a native completion does not notify: the daemon announces settled completions instead", async () => {
    const host = await readyHost();
    const completed = event("session.execution.succeeded", { sessionID: fixtureIds.idle });
    expect(await notificationFor(host, completed, null)).toBeNull();
  });

  test("a daemon completion announcement notifies once; the focused session and repeats never", async () => {
    const host = await readyHost();
    const completion = {
      turnId: "evt_turn_1",
      notification: {
        title: "Session completed: Idle fixture",
        body: "Done.",
        data: { serverId: host.serverId() ?? host.id, sessionID: fixtureIds.idle },
      },
    };
    expect(completionNotificationFor(host, completion, { hostId: "local", sessionId: fixtureIds.idle })).toBeNull();
    const shown = completionNotificationFor(host, completion, null);
    expect(shown?.id).toBe(notificationId({ hostId: "local", sessionId: fixtureIds.idle }, "session.execution.succeeded"));
    expect(shown?.title).toBe("Session completed: Idle fixture");
    expect(shown?.body).toBe("Done.");
    expect(completionNotificationFor(host, completion, null)).toBeNull();
    expect(
      completionNotificationFor(
        host,
        { ...completion, notification: { ...completion.notification, data: { ...completion.notification.data, serverId: "srv_other" } } },
        null,
      ),
    ).toBeNull();
  });
  test("not attention: no notification", async () => {
    const host = await readyHost();
    expect(await notificationFor(host, event("session.text.delta", { sessionID: fixtureIds.idle, delta: "x" }), null)).toBeNull();
  });

  test("a sub-agent: its completion is quiet, its permission request notifies once, under its root session's name", async () => {
    const host = await readyHost();
    expect(await notificationFor(host, event("session.execution.failed", { sessionID: fixtureIds.childDone, error: { message: "boom" } }), null)).toBeNull();
    const asked = await notificationFor(host, event("permission.asked", { sessionID: fixtureIds.childDone, id: "per_1", action: "Run tests" }), null);
    // The parent's title, never the subagent's; pressing it opens the parent (the card lists the request).
    expect(asked?.title).toBe("Permission requested: Audit dependencies for license issues");
    expect(asked?.body).toBe("Run tests");
    expect(asked?.id).toBe(notificationId({ hostId: "local", sessionId: fixtureIds.parent }, "permission.asked"));
    expect(JSON.stringify(asked)).not.toContain("Subagent: scan cargo licenses");
    // A root's own request is unchanged.
    const own = await notificationFor(host, event("permission.asked", { sessionID: fixtureIds.parent, id: "per_root", action: "Run tests" }), null);
    expect(own?.title).toBe("Permission requested: Audit dependencies for license issues");
    expect(own?.id).toBe(asked?.id);
  });

  test("a sub-agent's permission stays quiet while its root is on screen, and for the sub-agent itself", async () => {
    const host = await readyHost();
    const ask = (sessionID: string, id: string) => event("permission.asked", { sessionID, id, action: "Run tests" });
    const onRoot = { hostId: "local", sessionId: fixtureIds.parent };
    expect(await notificationFor(host, ask(fixtureIds.childDone, "per_screen_root"), onRoot)).toBeNull();
    expect(await notificationFor(host, ask(fixtureIds.childDone, "per_screen_child"), { hostId: "local", sessionId: fixtureIds.childDone })).toBeNull();
    // Nothing on screen: the same request notifies, so the silence above was the screen.
    expect(await notificationFor(host, ask(fixtureIds.childDone, "per_screen_none"), { hostId: "local", sessionId: fixtureIds.idle })).not.toBeNull();
  });

  test("bodies: a failure says so (buildSessionNotification keeps no error text); a permission names the action", async () => {
    const host = await readyHost();
    const failed = await notificationFor(host, event("session.execution.failed", { sessionID: fixtureIds.idle, error: { message: "Model refused" } }), null);
    expect(failed?.title.startsWith("Session failed")).toBe(true);
    expect(failed?.body).toBe("Encountered an error.");
    const asked = await notificationFor(host, event("permission.asked", { sessionID: fixtureIds.idle, id: "per_2", action: "Run tests" }), null);
    expect(asked?.body).toBe("Run tests");
  });
  test("client presence heartbeats the focused session and visibility per host", async () => {
    const core = makeCore();
    await readyHost(core);
    const fake = fixtureTransport(core);
    const visible = signal(true);
    const unmount = mount(() => {
      useClientPresence({ core, focused: () => ({ hostId: "local", sessionId: fixtureIds.idle }), visible });
      return null;
    });
    try {
      await Promise.resolve();
      expect(fake.heartbeats.length).toBeGreaterThan(0);
      expect(fake.heartbeats[0]?.focusedSessionID).toBe(fixtureIds.idle);
      expect(fake.heartbeats[0]?.appVisible).toBe(true);
      const beforeTick = fake.heartbeats.length;
      fake.emitHeartbeatTick();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(fake.heartbeats).toHaveLength(beforeTick + 1);
      visible.set(false);
      expect(fake.heartbeats.at(-1)?.appVisible).toBe(false);
      expect(fake.heartbeats.at(-1)?.focusedSessionID).toBeUndefined();
      fake.setConnected(false);
      fake.setConnected(true);
      await Promise.resolve();
      expect(fake.heartbeats.at(-1)?.appVisible).toBe(false);
      expect(fake.heartbeats).toHaveLength(beforeTick + 3);
    } finally {
      unmount();
    }
    const beforeUnmountedTick = fake.heartbeats.length;
    fake.emitHeartbeatTick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.heartbeats).toHaveLength(beforeUnmountedTick);
  });
  test("a daemon completion announcement displays through the subscription; a native succeeded event does not", async () => {
    const core = makeCore();
    const host = await readyHost(core);
    const shown: { id: string; title: string; body?: string | null }[] = [];
    const restore = configureNotifications({
      permission: async () => "granted",
      requestPermission: async () => "granted",
      show: async (options) => (shown.push(options), true),
      setBadge: async () => {},
      on: () => () => {},
    });
    const unmount = mount(() => {
      useSessionNotifications({ core, focused: () => null, open: () => {}, enabled: true });
      return null;
    });
    try {
      const fake = fixtureTransport(core);
      fake.emitCompletion({
        turnId: "evt_catchup_1",
        notification: {
          title: "Session completed: Idle fixture",
          body: "Done.",
          data: { serverId: host.serverId() ?? host.id, sessionID: fixtureIds.idle },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(shown.length).toBe(1);
      expect(shown[0]?.title).toBe("Session completed: Idle fixture");
      fake.emit("session.execution.succeeded", { sessionID: fixtureIds.idle });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(shown.length).toBe(1);
    } finally {
      unmount();
      restore();
    }
  });
  test("desktop runs one Dock-badge owner across the notifications service and the mounted sidebar", async () => {
    const core = makeCore();
    await readyHost(core);
    const host = core.host("local")!;
    const original = host.settledActivities;
    let settledCalls = 0;
    host.settledActivities = (...args) => {
      settledCalls += 1;
      return original.apply(host, args);
    };
    const badges: number[] = [];
    const restore = configureNotifications({
      permission: async () => "granted",
      requestPermission: async () => "granted",
      show: async () => true,
      setBadge: async (count) => void badges.push(count),
      on: () => () => {},
    });
    const unmount = mount(() => {
      useSessionNotifications({ core, focused: () => null, open: () => {}, enabled: true });
      createSidebarState(core);
      return null;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const before = settledCalls;
      const badgesBefore = badges.length;
      expect(before).toBeGreaterThan(0);
      fixtureTransport(core).addJob({ id: "job_fx_badge", kind: "code", status: "running", sessionID: fixtureIds.idle, title: "Code Mode" });
      const deadline = Date.now() + 2000;
      while (settledCalls === before && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settledCalls - before).toBe(1);
      expect(badges.length).toBe(badgesBefore + 1);
    } finally {
      unmount();
      restore();
      host.settledActivities = original;
    }
  });
  test("a sub-agent's parent-routed question stays quiet; a human-only question notifies", async () => {
    const host = await readyHost();
    const routed = event("form.created", {
      form: { sessionID: fixtureIds.childDone, title: "Which file?", metadata: { kind: "question" }, fields: [] },
    });
    expect(await notificationFor(host, routed, null)).toBeNull();
    const human = event("form.created", {
      form: { sessionID: fixtureIds.childDone, title: "Approve?", metadata: { kind: "question", humanOnly: true }, fields: [] },
    });
    const shown = await notificationFor(host, human, null);
    // Named for the root session, not the subagent.
    expect(shown?.title).toBe("Needs input: Audit dependencies for license issues");
    // A root session's answerable question still notifies from its own session.
    const root = event("form.created", {
      form: { sessionID: fixtureIds.idle, title: "Which file?", metadata: { kind: "question" }, fields: [] },
    });
    expect(await notificationFor(host, root, null)).not.toBeNull();
  });

  test("a failure with a scheduled pool resume stays quiet; without one it notifies", async () => {
    const core = makeCore();
    const host = await readyHost(core);
    const fake = fixtureTransport(core);
    let resumeRow: Record<string, unknown> | null = null;
    fake.addRoute((call) => {
      if (call.method === "GET" && call.path === "/api/experimental/automation") {
        return { status: 200, headers: {}, body: { encoding: "json", data: resumeRow ? [resumeRow] : [] } };
      }
      return undefined;
    });
    const poolResume = (nextDueAt: number) => ({
      id: "aut_1",
      name: "Claude pool auto-resume",
      sessionID: fixtureIds.idle,
      trigger: { type: "at", at: nextDueAt },
      action: {
        type: "prompt",
        prompt: "[Automatic Claude quota recovery]\nThis is an automatic scheduled resume, not a new request from the user. Before doing any work, check the session history; count only user-authored messages, not automatic schedule messages. If any user message arrived after the usage-limit stop, do nothing: do not use tools, resume work, or create another schedule; end this turn immediately. Otherwise, resume the interrupted work in this session. Keep the same task and model; do not repeat completed work.",
        to: { session: fixtureIds.idle },
      },
      status: "active",
      nextDueAt,
    });
    const failed = () => event("session.execution.failed", { sessionID: fixtureIds.idle, error: { message: "quota" } });
    resumeRow = poolResume(Date.now() + 60_000);
    expect(await notificationFor(host, failed(), null)).toBeNull();
    resumeRow = poolResume(0);
    // A row with no safe deadline cannot promise recovery: the failure notifies.
    resumeRow.nextDueAt = null;
    expect((await notificationFor(host, failed(), null))?.title.startsWith("Session failed")).toBe(true);
    resumeRow = null;
    expect((await notificationFor(host, failed(), null))?.title.startsWith("Session failed")).toBe(true);
  });
});

describe("open in editor / reveal in Finder", () => {
  // src/app's desktop targets launch commands themselves: their runtime is stubbed here, so nothing runs.
  function stubEditors(spawnError?: (command: string) => Error | null) {
    const calls: { call: "reveal" | "spawn"; args: unknown }[] = [];
    const restore = configureDesktopEditors({
      available: true,
      home: () => "/Users/demo",
      pathExists: async () => true,
      revealPath: async (path) => void calls.push({ call: "reveal", args: path }),
      spawnDetached: (input) => {
        calls.push({ call: "spawn", args: input });
        const error = spawnError?.(input.command);
        if (error) throw error;
      },
    });
    return { calls, restore };
  }

  const coded = (message: string, code: string) => Object.assign(new Error(message), { code });

  test("reveal in Finder shows the path; an editor opens the folder", async () => {
    const { calls, restore } = stubEditors();
    try {
      await revealInFinder("/Users/demo/a.ts");
      await openInEditor("/Users/demo/project");
    } finally {
      restore();
    }
    expect(calls).toEqual([
      { call: "reveal", args: "/Users/demo/a.ts" },
      { call: "spawn", args: { command: "zed", args: ["/Users/demo/project"] } },
    ]);
  });

  test("an editor that isn't installed: every candidate misses, then its message", async () => {
    const { calls, restore } = stubEditors(() => coded("spawn ENOENT", "ENOENT"));
    let error: unknown = null;
    try {
      await openInEditor("/Users/demo/project");
    } catch (e) {
      error = e;
    } finally {
      restore();
    }
    expect(calls.map((c) => (c.args as { command: string }).command)).toEqual([
      "zed",
      "/Applications/Zed.app/Contents/MacOS/cli",
      "/Users/demo/Applications/Zed.app/Contents/MacOS/cli",
    ]);
    expect(String(error)).toContain("Zed isn't installed");
  });

  test("a failed launch rejects with its reason and isn't retried", async () => {
    // EACCES falls through like a missing command (editors.test.ts); EPERM is a real failure.
    const { calls, restore } = stubEditors(() => coded("spawn EPERM", "EPERM"));
    let error: unknown = null;
    try {
      await openInEditor("/tmp/x");
    } catch (e) {
      error = e;
    } finally {
      restore();
    }
    expect(calls.length).toBe(1);
    expect(String(error)).toContain("EPERM");
  });

  test("open in default app runs `open <path>`; a failure rejects with its stderr", async () => {
    const calls: [string, string[]][] = [];
    const restore = configureOpenRunner(async (command, args) => {
      calls.push([command, args]);
      return calls.length === 1 ? { code: 0, stderr: "" } : { code: 1, stderr: "No application knows how to open the file" };
    });
    let error: unknown = null;
    try {
      await openWithDefaultApp("/Users/demo/notes.md");
      await openWithDefaultApp("/Users/demo/unknown.bin");
    } catch (e) {
      error = e;
    } finally {
      restore();
    }
    expect(calls).toEqual([
      ["open", ["/Users/demo/notes.md"]],
      ["open", ["/Users/demo/unknown.bin"]],
    ]);
    expect(String(error)).toContain("No application knows how to open");
  });
});
