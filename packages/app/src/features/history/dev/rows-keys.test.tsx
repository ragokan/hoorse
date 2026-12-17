// Pin (History rows are keyed by session; history/ui/rows.tsx): a second row's checkbox updates that row and the
// selection count, and mounts no other row. The first press (which shows the boxes and the bulk bar) is not counted.
//   nsh test src/features/history/dev/rows-keys.test.tsx
import { expect, open, test } from "nsh/test";
import { settleNavigation } from "../../../testing/settle-navigation";

const ENTRY = "../../palette/dev/Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };

test("a second row's checkbox updates its row and the count, and mounts no other row", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content");
  await settleNavigation(app);
  await app.press("id:history-checkbox-ses_fx_archived_failed");
  await app.waitFor("id:history-bulk-bar");
  await app.wait(200);
  const before = app.workCounts();
  await app.press("id:history-checkbox-ses_fx_archived_done");
  await app.waitUntil(() => app.accessibility("id:history-selection-count")?.name === "2 selected");
  await app.wait(200);
  const after = app.workCounts();
  console.log(`HISTORY checkbox mounts=${after.mountItems - before.mountItems}`);
  // Pinned at the mounts of this press on the base commit (17).
  expect(after.mountItems - before.mountItems).toBeLessThanOrEqual(17);
  app.dispose();
});

// The gate runs this under load, where the press and its wait take seconds. Nothing after the press, however long the
// wait, may add mounts: the page's late commit (testing/settle-navigation.ts) is waited out first.
test("a second row's checkbox mounts no other row when the press is slow", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-history");
  await app.press("id:sidebar-history");
  await app.waitFor("id:sessions-content");
  await settleNavigation(app);
  await app.press("id:history-checkbox-ses_fx_archived_failed");
  await app.waitFor("id:history-bulk-bar");
  await app.wait(200);
  const before = app.workCounts();
  await app.press("id:history-checkbox-ses_fx_archived_done");
  await app.waitUntil(() => app.accessibility("id:history-selection-count")?.name === "2 selected");
  // A slow machine: the press settles seconds later, past the 5 s the folder hold and the branch reads wait.
  await app.wait(5500);
  const after = app.workCounts();
  console.log(`HISTORY slow checkbox mounts=${after.mountItems - before.mountItems}`);
  expect(after.mountItems - before.mountItems).toBeLessThanOrEqual(17);
  app.dispose();
});
