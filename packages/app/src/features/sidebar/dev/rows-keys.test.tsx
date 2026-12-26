// Pin (SessionList keys its rows by entry key; sidebar/components/SessionList.tsx): marking one session unread
// updates that row and mounts no other row. The menu's own mounts are counted apart (workCounts().mountItems).
//   nsh test src/features/sidebar/dev/rows-keys.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const idle = "id:sidebar-session-row-ses_fx_idle";

test("marking one session unread updates its row; the other rows keep their cells", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor(idle);
  await app.wait(300);
  const before = app.workCounts();
  await app.rightClick(idle);
  await app.waitFor("id:sidebar-workspace-menu-mark-as-unread-ses_fx_idle");
  const menu = app.workCounts();
  await app.press("id:sidebar-workspace-menu-mark-as-unread-ses_fx_idle");
  await app.waitUntil(() => (app.accessibility(idle)?.label ?? "").includes("Ready to review"));
  await app.wait(200);
  const after = app.workCounts();
  console.log(`SIDEBAR menu-open mounts=${menu.mountItems - before.mountItems}; mark-unread mounts=${after.mountItems - menu.mountItems}`);
  // Pinned at the mounts of this update on the base commit (94) plus the 5 of the fake daemon's
  // session.metadata.updated event after annotations.apply (as the real daemon emits on session.update).
  // NSH 0.11.1 sends 16 more updates here (99 before). No other row is built and nothing more is laid out.
  expect(after.mountItems - menu.mountItems).toBeLessThanOrEqual(115);
});
