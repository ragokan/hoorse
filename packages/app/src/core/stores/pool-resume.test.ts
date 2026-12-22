// A session's automatic Claude resumes: read while retained, read again on
// the session's execution/inbox/archive/delete events, config changes and reconnects; cancel reads,
// deletes and reads again; Stop cancels then interrupts.
import { readyFixtureCore, until } from "../fixtures/test-helpers";
import { afterEach, expect, test } from "nsh/test";
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "@hoorse/protocol/pool-resume";
import { fixtureIds, fixtureTransport, type FakeTransport, disposeFixtureCores } from "../fixtures";

afterEach(disposeFixtureCores);

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

function resume(id: string, sessionID: string, nextDueAt = Date.UTC(2026, 11, 6, 14, 30)) {
  return {
    id,
    name: POOL_RESUME_NAME,
    sessionID,
    trigger: { type: "at", at: nextDueAt },
    action: { type: "prompt", prompt: POOL_RESUME_PROMPT, to: { session: sessionID } },
    status: "active",
    nextDueAt,
  };
}

function automationRoutes(fake: FakeTransport, automations: ReturnType<typeof resume>[], options: { stuck?: string; refuse?: unknown } = {}) {
  const log = { reads: 0, deletes: [] as string[] };
  fake.addRoute((call) => {
    if (call.method === "GET" && call.path === "/api/experimental/automation") {
      log.reads++;
      if (options.refuse) return { status: 403, headers: {}, body: { encoding: "json", data: options.refuse } };
      const sessionID = call.query?.sessionID;
      return { status: 200, headers: {}, body: { encoding: "json", data: automations.filter((entry) => !sessionID || entry.sessionID === sessionID) } };
    }
    const match = /^\/api\/experimental\/automation\/([^/]+)$/.exec(call.path);
    if (match && call.method === "DELETE") {
      log.deletes.push(match[1]!);
      const at = automations.findIndex((entry) => entry.id === match[1] && entry.id !== options.stuck);
      if (at >= 0) automations.splice(at, 1);
      return { status: 204, headers: {}, body: { encoding: "empty" } };
    }
    return undefined;
  });
  return log;
}

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false });
  return { core, host, fake: fixtureTransport(core) };
}

const SES = fixtureIds.idle;

test("a retained read lists the session's resumes and reads again on its events, not on others'", async () => {
  const { core, host, fake } = await ready();
  const log = automationRoutes(fake, [resume("aut_1", SES), resume("aut_other", "ses_other")]);
  const read = host.poolResume(SES);
  expect(read.state().phase).toBe("idle");
  const release = read.retain();
  await until(() => read.state().phase === "ready", "the first read");
  expect(read.rows().map((row) => row.id)).toEqual(["aut_1"]);
  expect(read.rows()[0]!.nextDueAt).toBe(Date.UTC(2026, 11, 6, 14, 30));
  const reads = log.reads;
  fake.emit("session.execution.started", { sessionID: "ses_other" });
  await tick();
  expect(log.reads).toBe(reads);
  fake.emit("session.execution.succeeded", { sessionID: SES });
  fake.emit("session.inbox.enqueued", { sessionID: SES });
  await until(() => log.reads > reads, "a re-read after the burst");
  await tick();
  // Two events of one tick make one read.
  expect(log.reads).toBe(reads + 1);
  fake.emit("rpc.opencode-improved.config.changed", {});
  await until(() => log.reads > reads + 1, "a re-read on a config change");
  await tick();
  expect(log.reads).toBe(reads + 2);
  release();
  expect(read.state().phase).toBe("idle");
  fake.emit("session.execution.succeeded", { sessionID: SES });
  await tick();
  expect(log.reads).toBe(reads + 2);
});

test("events of separate ticks read once each", async () => {
  const { core, host, fake } = await ready();
  const log = automationRoutes(fake, [resume("aut_1", SES)]);
  const read = host.poolResume(SES);
  const release = read.retain();
  await until(() => read.state().phase === "ready", "the first read");
  const reads = log.reads;
  fake.emit("session.execution.succeeded", { sessionID: SES });
  await until(() => log.reads > reads, "the read for the first event");
  await tick();
  expect(log.reads).toBe(reads + 1);
  fake.emit("session.inbox.enqueued", { sessionID: SES });
  await until(() => log.reads > reads + 1, "the read for the second event");
  await tick();
  expect(log.reads).toBe(reads + 2);
  release();
});

test("a transient server failure reads again by itself while retained", async () => {
  const { core, host, fake } = await ready();
  let failures = 1;
  fake.addRoute((call) =>
    call.method === "GET" && call.path === "/api/experimental/automation" && failures-- > 0
      ? { status: 503, headers: {}, body: { encoding: "json", data: { message: "Plugin unavailable" } } }
      : undefined,
  );
  automationRoutes(fake, [resume("aut_1", SES)]);
  const read = host.poolResume(SES);
  const release = read.retain();
  await until(() => read.state().phase === "error", "the failed read");
  expect(read.rows()).toEqual([]);
  // No event and no refresh: the read retries after its backoff.
  await until(() => read.state().phase === "ready", "the retried read", 8000);
  expect(read.rows().map((row) => row.id)).toEqual(["aut_1"]);
  release();
});

test("cancel reads, deletes and reads again; one left over throws; Stop cancels then interrupts", async () => {
  const { core, host, fake } = await ready();
  const automations = [resume("aut_1", SES), resume("aut_2", SES)];
  const log = automationRoutes(fake, automations, { stuck: "aut_2" });
  const read = host.poolResume(SES);
  const release = read.retain();
  await until(() => read.rows().length === 2, "both resumes");
  await expect(host.cancelPoolResume(SES)).rejects.toThrow("Automatic resume is still scheduled. Try again.");
  expect(log.deletes).toEqual(["aut_1", "aut_2"]);
  await until(() => read.state().phase === "ready" && read.rows().length === 1, "the re-read after the cancel");
  automations.length = 0;
  const before = fake.calls.length;
  await host.stopSession(SES);
  const after = fake.calls.slice(before).map((call) => `${call.method} ${call.path}`);
  expect(after.at(-1)).toBe(`POST /api/session/${SES}/interrupt`);
  // Two reads in the cancel, then the shown read refreshes.
  expect(after.filter((entry) => entry === "GET /api/experimental/automation").length).toBe(3);
  expect(after.indexOf(`POST /api/session/${SES}/interrupt`)).toBeGreaterThan(after.indexOf("GET /api/experimental/automation"));
  release();
});

test("Stop still interrupts when the resumes cannot be read, and says the resume may remain", async () => {
  const { host, fake } = await ready();
  fake.addRoute((call) =>
    call.method === "GET" && call.path === "/api/experimental/automation"
      ? { status: 503, headers: {}, body: { encoding: "json", data: { message: "Plugin unavailable" } } }
      : undefined,
  );
  const before = fake.calls.length;
  const stopped = host.stopSession(SES).then(() => "", (error: Error) => error.message);
  const message = await stopped;
  expect(fake.calls.slice(before).map((call) => `${call.method} ${call.path}`)).toContain(`POST /api/session/${SES}/interrupt`);
  expect(message).toBe("Stopped, but the automatic resume may still be scheduled: Plugin unavailable");
});

test("automations turned off read as none; a disconnect hides the rows until a resume", async () => {
  const { core, host, fake } = await ready();
  const off = automationRoutes(fake, [], { refuse: { _tag: "ForbiddenError", message: "Automations are disabled; set experimental.automations in config" } });
  const read = host.poolResume(SES);
  const release = read.retain();
  await until(() => read.state().phase === "ready", "the read");
  expect(read.rows()).toEqual([]);
  expect(off.reads).toBe(1);
  release();
  core.dispose();

  const second = await ready();
  const log = automationRoutes(second.fake, [resume("aut_1", SES)]);
  const shown = second.host.poolResume(SES);
  const stop = shown.retain();
  await until(() => shown.rows().length === 1, "the resume");
  second.fake.frame({ type: "disconnected" });
  expect(shown.state().phase).toBe("disconnected");
  expect(shown.rows()).toEqual([]);
  const reads = log.reads;
  // Nothing was missed: the rows come back without a read.
  second.fake.frame({ type: "resumed" });
  expect(shown.rows().length).toBe(1);
  expect(log.reads).toBe(reads);
  // A reset reads again.
  second.fake.frame({ type: "reset", reason: "reconnect" });
  await until(() => log.reads === reads + 1, "the read after a reset");
  stop();
  second.core.dispose();
});