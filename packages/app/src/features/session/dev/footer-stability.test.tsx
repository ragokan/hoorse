// A session event that changes the session's info but not what the chat can do (a rename, a viewed mark) leaves the
// footers under the turns as they are: their copy, fork and stats buttons are not built again. An event of another
// session writes the host's catalog and leaves the rows of the chat on screen (the tool call groups) as they are.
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
