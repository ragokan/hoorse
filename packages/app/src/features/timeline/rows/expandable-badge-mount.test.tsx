// A tool row's mount cost and its hover open-file control. The control is laid over the header from the
// measured labels instead of a second, invisible copy of the row; its box matches the copy's position.
//   nsh test src/features/timeline/rows/expandable-badge-mount.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./badge-mount-entry.tsx";
const LONG_TARGET = "src/dispatch/a-very-long-module-path-that-cannot-fit-beside-the-label-and-diff-counts-in-one-row.ts";

function delta(before: ReturnType<App["workCounts"]>, after: ReturnType<App["workCounts"]>) {
  return { ops: after.ops - before.ops, commits: after.commits - before.commits, mountItems: after.mountItems - before.mountItems, layouts: after.layouts - before.layouts, textMeasures: after.textMeasures - before.textMeasures };
}

async function show(app: App, toggle: string, target: string) {
  const before = app.workCounts();
  await app.press("id:" + toggle);
  await app.waitFor("id:" + target);
  await app.wait(100);
  return delta(before, app.workCounts());
}

test("a tool row with the hover open-file control mounts without a duplicate row and places the control after the labels", async () => {
  const app = await open(ENTRY, { clock: {}, platform: "macos", width: 800, height: 600 });
  await app.waitFor("id:badge-mount-toggle");
  await app.wait(200);
  // Base: 127 mount items, 122 layouts, 140 ops (the copy adds 4 hidden texts and their views).
  const first = await show(app, "badge-mount-toggle", "badge-mount-target");
  expect(first.mountItems).toBeLessThanOrEqual(112);
  expect(first.layouts).toBeLessThanOrEqual(100);
  expect(first.ops).toBeLessThanOrEqual(130);
  const headerBox = app.layout("id:tool-call-badge-header")!;
  const label = app.layout("id:badge-mount-target >> id:tool-call-badge-header >> text:Edit")!;
  const secondary = app.layout("id:badge-mount-target >> id:tool-call-badge-header >> text:src/dispatch/backoff.ts")!;
  const button = app.layout("id:badge-mount-target >> id:tool-call-open-file")!;
  // Header 608 x 27 at 12, 82; the control is 22 x 22, vertically centred and 4 pt after the diff counts.
  expect([headerBox.x, headerBox.y, headerBox.width, headerBox.height]).toEqual([12, 82, 608, 27]);
  expect([button.x, button.y, button.width, button.height]).toEqual([310, 84, 22, 22]);
  expect(button.x).toBeGreaterThan(secondary.x + secondary.width);
  expect(label.x).toBe(39);
  await app.press("id:badge-mount-toggle");
  await app.waitUntil(() => app.count("id:badge-mount-target") === 0);
  // A remount costs the same (text measurements now come from the cache).
  const again = await show(app, "badge-mount-toggle", "badge-mount-target");
  expect(again.mountItems).toBeLessThanOrEqual(112);
  expect(again.layouts).toBeLessThanOrEqual(100);
  await app.press("id:badge-mount-toggle");
  await app.waitUntil(() => app.count("id:badge-mount-target") === 0);
  // A target too long for the row keeps the control at the row's right content edge, as the copy was clipped there.
  await show(app, "badge-long-toggle", "badge-long-target");
  const longSecondary = app.layout("id:badge-long-target >> id:tool-call-badge-header >> text:" + LONG_TARGET)!;
  const longButton = app.layout("id:badge-long-target >> id:tool-call-open-file")!;
  expect([longButton.x, longButton.y, longButton.width, longButton.height]).toEqual([587, 84, 22, 22]);
  expect(longButton.x).toBeGreaterThan(longSecondary.x + longSecondary.width);
  app.dispose();
}, 60_000);

test("an open row keeps its details, and its images are made once, while other rows open", async () => {
  using app = await open(ENTRY, { clock: {}, platform: "macos", width: 800, height: 600 });
  await app.waitFor("id:badge-mount-toggle");
  await app.host.send("badge.open", "first");
  await app.waitFor("id:badge-details");
  for (const id of ["second", "third"]) {
    await app.host.send("badge.open", id);
    await app.wait(50);
  }
  expect(app.texts("id:badge-details")).toEqual(["details 1"]);
  expect(app.texts("id:badge-images")).toEqual(["images 1"]);
});
