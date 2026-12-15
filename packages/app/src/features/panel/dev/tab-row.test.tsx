// The side panel's tab row over the integrated app (dev/FixtureApp.tsx): a session tab's status mark on its
// glyph (side-panel/tab-row.tsx through workspace-tab-presentation.tsx `PanelTabIcon`, components/status-icon.tsx).
//   nsh test src/features/panel/dev/tab-row.test.tsx
import { expect, open, test } from "nsh/test";

const FIXTURE_APP = "../../../../dev/FixtureApp.tsx";
const WINDOW = { platform: "macos" as const, width: 1440, height: 900 };
const CHILD = "Subagent: scan npm licenses";

test("a running subagent opened in the side panel: its tab's glyph carries the running ring", async () => {
  using app = await open(FIXTURE_APP, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_parent");
  await app.press("id:sidebar-session-row-ses_fx_parent");
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_running");
  await app.press("id:subagents-track-row-ses_fx_child_running");
  await app.waitFor(`role:tab[${CHILD}]`);
  const tab = `role:tab[${CHILD}]`;
  // The kind's `status` (sessionActivityState: running) reaches the row as the ring, past the glyph's corner.
  await app.waitFor(`${tab} >> label:Agent running`);
  const ring = app.layout(`${tab} >> label:Agent running`)!;
  const tabBox = app.layout(tab)!;
  expect(ring.width).toBe(14);
  expect(ring.x).toBeGreaterThan(tabBox.x);
  // Files, the fixed tab, has no activity.
  expect(app.count("role:tab[Files] >> label:Agent running")).toBe(0);
});
