import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { alertOpenSessions, type AttentionContext } from "./session-attention";

type Route = ReturnType<AttentionContext["ui"]["router"]["current"]>;
type Notify = Parameters<AttentionContext["attention"]["notify"]>[0];
interface Session {
  readonly id: string;
  readonly title: string;
  readonly parentID?: string;
}

function terminal(sessions: Session[], route: Route) {
  const byID = new Map(
    sessions.map((session) => [
      session.id,
      {
        ...session,
        projectID: "project",
        location: { directory: "/work" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 0, updated: 0 },
      },
    ]),
  );
  const handlers = new EventEmitter();
  const running = new Set<string>();
  const alerts: string[] = [];
  const toasts: string[] = [];
  const view: { route: Route; tabs?: string[] } = { route };
  const root = (id: string): string => {
    const parent = byID.get(id)?.parentID;
    return parent === undefined ? id : root(parent);
  };
  const context: AttentionContext = {
    data: {
      on: (type, handler) => {
        handlers.on(type, handler);
        return () => handlers.off(type, handler);
      },
      session: {
        get: (id: string) => byID.get(id),
        root,
        family: (id: string) => [...byID.keys()].filter((other) => root(other) === root(id)),
        status: (id: string) => (running.has(id) ? "running" : "idle"),
      },
    },
    ui: {
      router: { current: () => view.route },
      tabs: {
        enabled: () => view.tabs !== undefined,
        list: () =>
          (view.tabs ?? []).map((sessionID) => ({
            sessionID,
            active: false,
            busy: false,
            attention: false,
          })),
      },
      toast: { show: (toast: { message: string }) => toasts.push(toast.message) },
    },
    attention: {
      notify: async (options: Notify) => {
        const sound = typeof options.sound === "object" ? options.sound.name : options.sound;
        const notification = typeof options.notification === "object" ? "+notify" : "";
        alerts.push(`${sound} ${options.title}: ${options.message}${notification}`);
        return { ok: true, notification: notification !== "", sound: true };
      },
    },
  };
  const emit = (type: string, data: unknown) => handlers.emit(type, { type, data });
  const run = (sessionID: string) => {
    emit("session.execution.started", { sessionID });
    emit("session.execution.succeeded", { sessionID });
  };
  return { view, alerts, toasts, running, emit, run, dispose: alertOpenSessions(context) };
}

const sessions: Session[] = [
  { id: "ses_open", title: "Open" },
  { id: "ses_child", title: "Child", parentID: "ses_open" },
  { id: "ses_other", title: "Other" },
];
const open: Route = { type: "session", sessionID: "ses_open" };

test("alerts only for the session this terminal shows", () => {
  const t = terminal(sessions, open);
  t.run("ses_other");
  t.emit("permission.asked", { id: "per_other", sessionID: "ses_other" });
  t.emit("form.created", { form: { id: "frm_other", sessionID: "ses_other", title: "Pick" } });
  expect(t.alerts).toEqual([]);

  t.run("ses_open");
  t.emit("form.created", { form: { id: "frm_open", sessionID: "ses_open", title: "Pick" } });
  expect(t.alerts).toEqual([
    "done Open: Session done+notify",
    "question Pick: Input needs response+notify",
  ]);
});

test("subagents of the open session alert without a notification", () => {
  const t = terminal(sessions, open);
  t.running.add("ses_child");
  t.run("ses_open");
  expect(t.alerts).toEqual([]);

  t.running.delete("ses_child");
  t.run("ses_child");
  expect(t.alerts).toEqual(["subagent_done Child: Session done"]);
});

test("open tabs and a plugin page's session count, and leaving a session silences it", () => {
  const t = terminal(sessions, { type: "home" });
  t.run("ses_open");
  expect(t.alerts).toEqual([]);

  t.view.tabs = ["ses_other"];
  t.run("ses_other");
  t.view.route = {
    type: "plugin",
    id: "opencode.diffs",
    name: "diff",
    data: { sessionID: "ses_open" },
  };
  t.run("ses_open");
  expect(t.alerts).toEqual(["done Other: Session done+notify", "done Open: Session done+notify"]);
});

test("a failure alerts once with the error sound; quiet errors only finish", () => {
  const t = terminal(sessions, open);
  const failed = (type: string, sessionID = "ses_open") =>
    t.emit("session.execution.failed", { sessionID, error: { type, message: `${type} failed` } });

  t.emit("session.execution.started", { sessionID: "ses_open" });
  failed("provider.unknown");
  failed("provider.unknown");
  t.emit("session.execution.interrupted", { sessionID: "ses_open" });
  expect(t.alerts).toEqual(["error Open: provider.unknown failed+notify"]);

  t.emit("session.execution.started", { sessionID: "ses_open" });
  failed("provider.go-limit");
  failed("provider.unknown", "ses_other");
  expect(t.alerts).toHaveLength(1);
  expect(t.toasts).toEqual(["provider.unknown failed", "provider.unknown failed"]);
});

test("repeats for a form or permission wait for the reply, and cleanup unsubscribes", () => {
  const t = terminal(sessions, open);
  const ask = () => t.emit("permission.asked", { id: "per_1", sessionID: "ses_open" });
  ask();
  ask();
  t.emit("permission.replied", { requestID: "per_1" });
  ask();
  expect(t.alerts).toEqual([
    "permission Open: Permission needs you+notify",
    "permission Open: Permission needs you+notify",
  ]);

  t.dispose();
  t.run("ses_open");
  expect(t.alerts).toHaveLength(2);
});
