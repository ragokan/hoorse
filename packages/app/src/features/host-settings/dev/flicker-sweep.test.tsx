// P5 flicker sweep, host settings: the daemon's logs refreshed by hand. Frame by frame on a manual clock
// (src/testing/frame-sweep.ts). A refresh re-reads the list: its rows must not blank while it reads, and the section and the
// buttons hold their places (a gesture: one change may stay, nothing may bounce back; the settled tail is steady).
//   nsh test src/features/host-settings/dev/flicker-sweep.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, clock: {} };
const LOGS_ROUTE = JSON.stringify({ kind: "settings", page: "logs" });
const storage = { "@hoorse:dev/host-settings-route": LOGS_ROUTE };

await warmUp(ENTRY, { platform: "macos", width: 1200, height: 800 });

function probeOf(app: App): SweepProbe {
  return {
    counts: { problemRow: () => (app.count("id:problem-row-prb_daemon_1") > 0 ? 1 : 0) },
    anchors: { section: "id:logs-section", refresh: "id:logs-refresh", clearAll: "id:logs-clear-all", firstRow: "id:problem-row-prb_daemon_1" },
  };
}

function report(scenario: string, frames: unknown[], flickers: unknown[]) {
  console.log("SWEEP " + JSON.stringify({ scenario, frames: frames.length, flickers }));
}

test("host settings: Logs refreshed by hand: the rows never blank while the list reads, the section holds", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage });
  await app.waitFor("id:logs-section");
  await app.waitFor("id:problem-row-prb_daemon_1");
  const probe = probeOf(app);
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("refresh", false);
  await app.press("id:logs-refresh");
  await rec.run(30);
  rec.phase("refreshed settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("host settings logs refresh", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);

test("host settings: a project removed from the list; the rows that stay hold and nothing blanks", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/host-settings-route": JSON.stringify({ kind: "settings", page: "projects", hostId: "local" }) } });
  await app.waitFor("id:projects-list");
  await app.waitFor("id:project-remove-prj_lab");
  const rows = ["prj_harbor", "prj_lab"].map((id) => "id:project-open-" + id);
  const probe: SweepProbe = {
    counts: { projects: () => rows.filter((r) => app.count(r) > 0).length },
    anchors: { list: "id:projects-list", harbor: "id:project-open-prj_harbor" },
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("remove prj_lab", false);
  await app.press("id:project-remove-prj_lab");
  await rec.run(40);
  rec.phase("removed settled", true);
  await rec.run(20);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("host settings projects remove", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
