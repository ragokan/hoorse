// P5 flicker sweep, Files: a folder expanded and collapsed, the filter typed and cleared, and a file opened from the tree.
// Frame by frame on a manual clock (src/testing/frame-sweep.ts). Each user gesture may change a stable view once, but nothing
// may bounce back within it. The file preview belongs to `file-preview`: only the explorer is swept.
//   nsh test src/features/files/flicker-sweep.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { pressFile } from "./dev/rows";
import { findFlickers, recorder, type SweepProbe } from "../../testing/frame-sweep";
import { warmUp } from "../../testing/warm-up";

const ENTRY = "./dev/Entry.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, clock: {}, storage: { "@hoorse:app/last-route": SESSION_ROUTE } };
const MAX_ROWS = 40;

await warmUp(ENTRY, { platform: "macos", width: 1200, height: 800 });

async function openExplorer(): Promise<App> {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:placeholder-session");
  await app.keyboard.press("mod+l");
  await app.waitFor("id:file-explorer-pane");
  await app.waitFor("id:file-explorer-row-0");
  await app.wait(300);
  return app;
}

/** Tree rows on screen (their index-keyed testIDs), the explorer pane and its first row. */
function treeProbe(app: App): SweepProbe {
  return {
    counts: {
      treeRows: () => {
        let n = 0;
        for (let i = 0; i < MAX_ROWS; i++) if (app.count("id:file-explorer-row-" + i) > 0) n++;
        return n;
      },
    },
    anchors: { pane: "id:file-explorer-pane", firstRow: "id:file-explorer-row-0" },
  };
}

function report(scenario: string, rec: { frames: unknown[] }, flickers: unknown[]) {
  console.log("SWEEP " + JSON.stringify({ scenario, frames: rec.frames.length, flickers }));
}

test("Files: a folder expands and collapses; its loading row gives way to its children, the rows above hold", async () => {
  const app = await openExplorer();
  const probe = treeProbe(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("expand src", false);
  await app.press("label:src");
  await rec.run(40);
  rec.phase("collapse src", false);
  await app.press("label:src");
  await rec.run(40);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("Files expand and collapse", rec, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("Files: the filter typed and cleared never blanks its results or bounces the explorer", async () => {
  const app = await openExplorer();
  const probe: SweepProbe = {
    counts: { filterResults: () => (app.count("id:files-filter-result-src/retry/backoff.ts") > 0 ? 1 : 0) },
    anchors: { pane: "id:file-explorer-pane", filter: "id:files-filter" },
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("type backoff", false);
  await app.type("id:files-filter", "backoff");
  await rec.run(40);
  rec.phase("clear", false);
  await app.clear("id:files-filter");
  await rec.run(40);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("Files filter typed and cleared", rec, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("Files: a file opened from the tree does not bounce the explorer", async () => {
  const app = await openExplorer();
  await app.press("label:src");
  await app.waitFor("label:retry");
  const probe = treeProbe(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("open retry", false);
  await app.press("label:retry");
  await rec.run(5);
  rec.phase("open backoff.ts", false);
  await pressFile(app, "backoff.ts");
  await rec.run(40);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("Files open a file", rec, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

/** The filter's width, and the first result row (its y is the results' place), frame by frame. */
test("Files: typing in the filter keeps the filter's width and the results in place", async () => {
  const app = await openExplorer();
  const probe: SweepProbe = { anchors: { field: "id:files-filter", row: "id:files-filter-result-src/retry/backoff.ts" } };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("type backoff", false);
  await app.type("id:files-filter", "backoff");
  await rec.run(40);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  const widths = [...new Set(rec.frames.map((f) => f.layouts.field?.width))];
  const ys = [...new Set(rec.frames.map((f) => f.layouts.row?.y).filter((y) => y !== undefined))];
  console.log("WIDTH " + JSON.stringify({ scenario: "Files typed", widths, ys }));
  report("Files filter typed", rec, flickers);
  expect({ widths, ys }).toEqual({ widths: [rec.frames[0]!.layouts.field?.width], ys: [rec.frames.at(-1)!.layouts.row?.y] });
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
