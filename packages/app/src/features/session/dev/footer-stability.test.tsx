// A session event that changes the session's info but not what the chat can do (a rename, a viewed mark) leaves the
// footers under the turns as they are: their copy, fork and stats buttons are not built again. An event of another
// session writes the host's catalog and leaves the rows of the chat on screen (the tool call groups) as they are. A turn a
// shutdown interrupted has no idle record: its footer shows, and no working indicator stays.
//   nsh test src/features/session/dev/footer-stability.test.tsx
import { expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { OLDER_PAGES_KEY } from "./Entry";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";

test("a rename builds no footer button again", async () => {
  const sessionID = fixtureIds.longTimeline;
  const app = await open("./Entry.tsx", {
    clock: {},
    platform: "macos",
    width: 1280,
    height: 900,
    storage: { [ROUTE_KEY]: sessionID, [FIXTURE_KEY]: "{}", [OLDER_PAGES_KEY]: "80:runs" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  expect(app.count("id:turn-footer")).toBeGreaterThan(0);
  const before = app.workCounts();
  await app.host.send("dev.session-emit", { type: "session.renamed", data: { sessionID, title: "Renamed while open" } });
  await app.clock!.runFor(300);
  const after = app.workCounts();
  console.log("RENAME " + JSON.stringify({ commits: after.commits - before.commits, mountItems: after.mountItems - before.mountItems, ops: after.ops - before.ops, layouts: after.layouts - before.layouts }));
  expect(after.mountItems - before.mountItems).toBeLessThan(40);
  app.dispose();
}, 60_000);

test("another session's rename builds no row of the chat on screen again", async () => {
  const app = await open("./Entry.tsx", {
    clock: {},
    platform: "macos",
    width: 1280,
    height: 900,
    storage: { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: "{}" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.clock!.runFor(1500);
  expect(app.count("id:tool-call-group")).toBeGreaterThan(0);
  const before = app.workCounts();
  await app.host.send("dev.session-emit", { type: "session.renamed", data: { sessionID: fixtureIds.idle, title: "Renamed elsewhere" } });
  await app.clock!.runFor(300);
  const after = app.workCounts();
  console.log("OTHER RENAME " + JSON.stringify({ commits: after.commits - before.commits, mountItems: after.mountItems - before.mountItems, ops: after.ops - before.ops, layouts: after.layouts - before.layouts }));
  expect(after.mountItems - before.mountItems).toBeLessThan(40);
  expect(after.layouts - before.layouts).toBeLessThan(10);
  app.dispose();
}, 60_000);

// OpenCode records no idle for a turn a shutdown interrupted (a denied permission or a dismissed question ends in one too), so the
// turn's messages still read open: the stream says nothing runs until the next execution starts (a user's interrupt records its idle).
test("a turn a shutdown interrupted shows its footer and no working indicator; the next execution brings the indicator back", async () => {
  const sessionID = fixtureIds.longTimeline;
  const app = await open("./Entry.tsx", {
    clock: {},
    platform: "macos",
    width: 1280,
    height: 900,
    storage: { [ROUTE_KEY]: sessionID, [FIXTURE_KEY]: "{}" },
  });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.clock!.runFor(1500);
  const send = (type: string, data: Record<string, unknown>) => app.host.send("dev.session-emit", { type, data });
  const model = { providerID: "claude-agent", id: "claude-opus-5-5" };
  const first = { sessionID, assistantMessageID: "msg_shutdown_1" };
  await send("session.inbox.enqueued", { sessionID, inboxID: "inbox_shutdown_1", item: { type: "user", delivery: "queue", payload: { text: "Run it" } } });
  await send("session.inbox.delivered", { sessionID, inboxID: "inbox_shutdown_1" });
  await send("session.execution.started", { sessionID });
  await send("session.step.started", { ...first, agent: "build", model, started: Date.now() });
  await send("session.text.started", first);
  await send("session.text.delta", { ...first, delta: "Working on it" });
  await app.clock!.runFor(600);
  expect(app.count("id:turn-working-indicator")).toBe(1);
  const footers = app.count("id:turn-footer");
  await send("session.execution.interrupted", { sessionID, reason: "shutdown" });
  await app.clock!.runFor(600);
  expect(app.count("id:turn-working-indicator")).toBe(0);
  expect(app.count("id:turn-footer")).toBe(footers + 1);
  // Restart recovery resumes the session: a new execution, and the indicator is back.
  await send("session.execution.started", { sessionID });
  await send("session.step.started", { sessionID, assistantMessageID: "msg_shutdown_2", agent: "build", model, started: Date.now() });
  await app.clock!.runFor(600);
  expect(app.count("id:turn-working-indicator")).toBe(1);
  app.dispose();
}, 60_000);
