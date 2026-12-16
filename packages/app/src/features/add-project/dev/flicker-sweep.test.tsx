// P5 flicker sweep, Add project: the folder search typed through three result sets. Frame by frame on a manual clock
// (src/testing/frame-sweep.ts). The result list must not blank between result sets: T5 owns the fix, so on the base this
// sweep is red and its frames are the evidence. The search field holds its place.
//   nsh test src/features/add-project/dev/flicker-sweep.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, clock: {}, storage: { "@hoorse:dev/add-project-suggestions": "100" } };
const HOME = "/Users/demo";
const PATHS = Array.from({ length: 30 }, (_, i) => `${HOME}/Code/project-${String(i + 1).padStart(3, "0")}`);
const pathRow = (path: string) => `id:add-project-flow-path-${encodeURIComponent(path)}`;

await warmUp(ENTRY, { platform: "macos", width: 1200, height: 800 });

async function openDirectorySearch(): Promise<App> {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:open-project-screen");
  await app.waitFor("id:open-project-submit");
  await app.press("id:open-project-submit");
  await app.waitFor("id:add-project-flow-page-method");
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-input");
  await app.wait(300);
  return app;
}

// Red on base (evidence: the folder rows go 26 -> 0 -> 26 over about 15 frames when the query is refined; the results box is
// absent for the same frames). Green with the fix in AddProjectFlow.tsx: the rows stay until the new set lands.
// Skipped (red, T5): the "Loading..." line sits above the list and pushes it 50 pt down while a query loads (frames 61
// and 101). It waits on the user's choice of loading line: options 2 and 4 pass this sweep (see
// ~/.local/state/hoorse/instant/t5-loading/README.md). Un-skip with that choice.
test.skip("add project: the folder search typed through three result sets; the result list does not blank between them", async () => {
  const app = await openDirectorySearch();
  const probe: SweepProbe = {
    counts: { folderRows: () => PATHS.filter((p) => app.count(pathRow(p)) > 0).length },
    anchors: { input: "id:add-project-flow-input", results: "id:add-project-flow-results" },
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("type Code/", false);
  await app.type("id:add-project-flow-input", "Code/");
  await rec.run(40);
  rec.phase("replace with Code/project-00", false);
  await app.clear("id:add-project-flow-input");
  await app.type("id:add-project-flow-input", "Code/project-00");
  await rec.run(40);
  rec.phase("refine to Code/project-001", false);
  await app.type("id:add-project-flow-input", "1");
  await rec.run(40);
  rec.phase("settled", true);
  await rec.run(10);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  console.log("SWEEP " + JSON.stringify({ scenario: "add project folder search", frames: rec.frames.length, flickers, resultsShown: rec.frames.map((f) => (f.layouts.results ? 1 : 0)).join(""), rowsPerFrame: rec.frames.map((f) => f.counts.folderRows).join("") }));
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
