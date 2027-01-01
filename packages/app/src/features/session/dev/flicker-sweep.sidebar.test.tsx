// P5 flicker sweep, the session screen: the sidebar's rows.
// Frame by frame on a manual clock (flicker-sweep-kit.ts, src/testing/frame-sweep.ts).
//   nsh test src/features/session/dev/flicker-sweep.sidebar.test.tsx
import { expect, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { findFlickers, recorder } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";
import { ENTRY, MAC, openSwept, probeOf, report } from "./flicker-sweep-kit";

await warmUp(ENTRY, MAC);

// Was red (the idle row overshot at the idle event, 704 -> 1024 -> 508, and moved in two steps at the busy event): the
// execution event flipped the busy flag, and the row's time and outcome landed a frame later with the re-read.
test("sidebar: a session turns busy and idle; the session screen holds, its row moves into its group and then settles", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("turns busy", false);
  await app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op: "begin" });
  await rec.run(30);
  rec.phase("busy settled", true);
  await rec.run(20);
  rec.phase("turns idle", false);
  await app.host.send("dev.session-work", { sessionID: fixtureIds.idle, op: "end" });
  await rec.run(30);
  rec.phase("idle settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("sidebar busy and idle", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("sidebar: a session is archived; the rows above and the session screen hold, and nothing moves after", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("archived", false);
  await app.host.send("dev.session-emit", { type: "session.archived", data: { sessionID: fixtureIds.idle } });
  await rec.run(30);
  rec.phase("archived settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("sidebar archive", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("sidebar: a rename changes one title in place; the other rows and the session screen hold", async () => {
  const app = await openSwept();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("renamed", true);
  await app.host.send("dev.session-emit", { type: "session.renamed", data: { sessionID: fixtureIds.idle, title: "Explain the event bus, again" } });
  await rec.run(30);
  const flickers = findFlickers(rec.frames, { ...probe, texts: [] }, rec.phases);
  report("sidebar rename", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
