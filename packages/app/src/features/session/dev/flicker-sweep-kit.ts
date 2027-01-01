// P5 flicker sweep, the session screen: what the flicker-sweep.*.test.tsx files share (several files, so that the sweep
// runs them at the same time, docs/testing.md#ci).
// Frame by frame on a manual clock (src/testing/frame-sweep.ts). A host event or an animation is a steady phase: nothing
// stable may change in it. A user gesture may change a view once but nothing may bounce back in it; the phase after it
// is steady, so a change that keeps happening after the gesture is still caught. Each scenario prints a SWEEP line.
import { type App, open } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";
import { type Frame, type SweepProbe } from "../../../testing/frame-sweep";

export const ENTRY = "./Entry.tsx";
export const MAC = { platform: "macos" as const, width: 1280, height: 900 };
export const ROUTE_KEY = "@hoorse:dev/session-route";
export const FIXTURE_KEY = "@hoorse:dev/session-fixture";
export const SIDEBAR_KEY = "@hoorse:dev/session-sidebar";
export const LAST_MESSAGE = "Finish the loop conversion and run the whole suite.";
export const SIDEBAR_ROWS = [fixtureIds.idle, fixtureIds.needsPermission, fixtureIds.working];

export function storage(route: string): Record<string, string> {
  return { [ROUTE_KEY]: route, [FIXTURE_KEY]: "{}", [SIDEBAR_KEY]: "1" };
}

export async function openSwept(route = fixtureIds.longTimeline): Promise<App> {
  const app = await open(ENTRY, { ...MAC, clock: {}, storage: storage(route) });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.waitFor("id:sidebar-session-row-" + fixtureIds.idle, { timeout: 20_000 });
  await app.wait(400);
  return app;
}

/** The sidebar rows, the idle row, two stable views of the session screen, and the last message. */
export function probeOf(app: App): SweepProbe {
  return {
    counts: { sidebarRows: () => SIDEBAR_ROWS.filter((id) => app.count("id:sidebar-session-row-" + id) > 0).length },
    anchors: {
      sidebarHeader: "id:sidebar-sessions-header",
      idleRow: "id:sidebar-session-row-" + fixtureIds.idle,
      header: "id:session-header",
      composer: "id:session-composer",
    },
    texts: [LAST_MESSAGE],
  };
}

/** One line per scenario: the verdict, and the idle row's y on every frame (the trail of a move). */
export function report(scenario: string, frames: Frame[], flickers: unknown[]) {
  const trail = frames.map((f) => f.layouts.idleRow?.y ?? null);
  console.log("SWEEP " + JSON.stringify({ scenario, frames: frames.length, flickers, idleRowY: trail }));
}
