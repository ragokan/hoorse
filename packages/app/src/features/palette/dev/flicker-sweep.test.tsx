// P5 flicker sweep, the palette (mod+p): opened, its query typed and cleared, the results changing with each query. Frame by
// frame on a manual clock (src/testing/frame-sweep.ts). A query may change the results once; they must not blank or bounce
// back within the query. The panel and the input hold their places while the results change size.
//   nsh test src/features/palette/dev/flicker-sweep.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, clock: {} };
const RESULTS = ["id:command-center-session-local:ses_fx_idle", "id:command-center-result-root:history", "id:command-center-file-row-README.md"];

await warmUp(ENTRY, { platform: "macos", width: 1200, height: 800 });

function probeOf(app: App): SweepProbe {
  return {
    counts: { results: () => RESULTS.filter((id) => app.count(id) > 0).length },
    anchors: { input: "id:command-center-input" },
  };
}

function report(scenario: string, frames: unknown[], flickers: unknown[]) {
  console.log("SWEEP " + JSON.stringify({ scenario, frames: frames.length, flickers }));
}

test("palette: opened, the query typed and cleared; the results change without a blank or a bounce, the input holds", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("open", false);
  await app.keyboard.press("mod+p");
  await rec.run(30);
  rec.phase("settled", true);
  await rec.run(10);
  rec.phase("type idle", false);
  await app.type("id:command-center-input", "idle");
  await rec.run(40);
  rec.phase("clear", false);
  await app.clear("id:command-center-input");
  await rec.run(40);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("palette open, type and clear", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
