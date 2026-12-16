// P5 flicker sweep, History: the filter typed and cleared, a bulk unarchive, and the age clock's minute tick. Frame by frame
// on a manual clock (src/testing/frame-sweep.ts). A user gesture may change a stable view once (the filter applied, the bulk
// bar shown) but nothing may bounce back within it; the clock tick is a steady phase: nothing stable may move.
//   nsh test src/features/history/dev/flicker-sweep.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "../../palette/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, clock: {} };
const ARCHIVED = ["ses_fx_archived", "ses_fx_archived_failed", "ses_fx_archived_done"];

await warmUp(ENTRY, { platform: "macos", width: 1200, height: 800 });

async function openHistory(): Promise<App> {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content");
  await app.wait(300);
  return app;
}

/** The archived rows, the search field and the list; the newest row too unless a filter removes it on purpose. */
function probeOf(app: App, newest = true): SweepProbe {
  const anchors: Record<string, string> = { search: "id:sessions-search-input", list: "id:sessions-content" };
  if (newest) anchors.newest = "id:session-ses_fx_archived_failed";
  return { counts: { archivedRows: () => ARCHIVED.filter((id) => app.count("id:session-" + id) > 0).length }, anchors };
}

function report(scenario: string, rec: { frames: unknown[] }, flickers: unknown[]) {
  console.log("SWEEP " + JSON.stringify({ scenario, frames: rec.frames.length, flickers }));
}

test("History: a filter typed and cleared never blanks the list or bounces the search field", async () => {
  const app = await openHistory();
  const probe = probeOf(app, false);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("type webhook", false);
  await app.type("id:sessions-search-input", "webhook");
  await rec.run(30);
  rec.phase("clear", false);
  await app.clear("id:sessions-search-input");
  await rec.run(30);
  rec.phase("type zzzqqq", false);
  await app.type("id:sessions-search-input", "zzzqqq");
  await rec.run(30);
  rec.phase("clear again", false);
  await app.clear("id:sessions-search-input");
  await rec.run(30);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("History filter typed and cleared", rec, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("History: a bulk unarchive removes its rows; the rows above and the search field do not bounce", async () => {
  const app = await openHistory();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("select a row", false);
  await app.press("id:history-checkbox-ses_fx_archived_done");
  await rec.run(20);
  rec.phase("unarchive", false);
  await app.press("id:history-bulk-unarchive");
  await rec.run(5);
  if (app.shows("id:confirm-dialog-confirm")) await app.press("id:confirm-dialog-confirm");
  await rec.run(40);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("History bulk unarchive", rec, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("History: the age clock's minute tick changes ages in place; the rows keep their places", async () => {
  const app = await openHistory();
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("minute", true);
  await app.clock!.runFor(60_000);
  rec.mark();
  await rec.run(10);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("History minute tick", rec, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

/**
 * The search field's own width, y and height, frame by frame. The list below is not asserted: the summary row
 * gains a "Search: …" chip while the search is set, and that content-driven move is intended (the flicker check still
 * covers the list: nothing may bounce back).
 */
test("History: typing in the search field keeps the field's width, y and height in place", async () => {
  const app = await openHistory();
  const probe: SweepProbe = { anchors: { field: "id:sessions-search-input", list: "id:sessions-content" } };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("type webhook", false);
  await app.type("id:sessions-search-input", "webhook");
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  const widths = [...new Set(rec.frames.map((f) => f.layouts.field?.width))];
  const ys = [...new Set(rec.frames.map((f) => f.layouts.field?.y))];
  const heights = [...new Set(rec.frames.map((f) => f.layouts.field?.height))];
  console.log("WIDTH " + JSON.stringify({ scenario: "History typed", widths, ys, heights }));
  report("History search field typed", rec, flickers);
  expect({ widths, ys, heights }).toEqual({
    widths: [rec.frames[0]!.layouts.field?.width],
    ys: [rec.frames[0]!.layouts.field?.y],
    heights: [rec.frames[0]!.layouts.field?.height],
  });
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
