// Waits out the late commit NSH's NavStack sends after a route change, so a pin that counts mounts is not straddled by it.
//
// About 4.6 s after the main column swaps its page (`MainSlot`, `pages.setRoutes`), a headless run gets one more commit: it
// sends the new page's items again (workCounts: +1 commit, about +10 mount items in the app, one per top-level item of the
// page). Nothing on screen changes: no text, accessibility node, style or layout, and no component runs again. The wait is real
// time, so a manual clock does not move it, and under load it lands inside whatever a test is measuring. It comes from NSH,
// not from the app: a bare `NavStack` page swap does the same.
import type { App } from "nsh/test";

/**
 * Call it once the new page is on screen and before the first press a pin counts. Resolves after the late commit and a short
 * quiet, or after `timeout` when none comes (a build of NSH without it).
 */
export async function settleNavigation(app: App, timeout = 12_000): Promise<void> {
  await app.wait(500);
  const seen = app.workCounts().commits;
  const late = await app.waitUntil(() => app.workCounts().commits > seen, { timeout }).then(
    () => true,
    () => false,
  );
  if (late) await app.wait(300);
}
