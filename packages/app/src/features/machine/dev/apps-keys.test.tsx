// The Machine apps list keys its rows by app (apps.tsx: keyExtractor on MachineGroup.id, and an app whose figures did
// not change keeps its object). A poll of equal apps then updates no row, so its mounts do not grow with the list, and
// a changed app updates its own row only. Counted with workCounts().mountItems: items the commits sent, deterministic.
//   nsh test src/features/machine/dev/apps-keys.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
// 18 apps; the list shows 15, the first 4 and g_extra_0..g_extra_10. The Entry changes g_extra_0's CPU from the third read.
const LONG = { "@hoorse:dev/machine-groups": "14", "@hoorse:dev/machine-churn": "one" };

/** The mounts of the next poll: from the read before it to the read after it, once the frame is drawn. */
async function nextPoll(app: App, reads: () => number) {
  const before = app.workCounts();
  const started = reads();
  await app.waitUntil(() => reads() > started, { timeout: 6_000 });
  await app.wait(200);
  const after = app.workCounts();
  return { mounts: after.mountItems - before.mountItems, commits: after.commits - before.commits };
}

test("an equal poll costs the same at 4 apps and at 18; a changed app adds only its own row", async () => {
  let app = await open(ENTRY, { clock: {}, ...WINDOW, storage: LONG });
  await app.waitFor("id:machine-app-g_extra_0");
  let reads = () => Number(app.storage()["@hoorse:dev/machine-reads"] ?? 0);
  await app.waitUntil(() => reads() >= 1);
  // Read 2 brings equal apps (new objects, same ids); read 3 changes g_extra_0's CPU to 8%.
  const equal18 = await nextPoll(app, reads);
  const changed18 = await nextPoll(app, reads);
  expect(reads()).toBe(3);
  expect(app.texts()).toContain("8.0%");
  console.log(`APPS 18 apps: equal-poll mounts=${equal18.mounts} commits=${equal18.commits}; changed-poll mounts=${changed18.mounts} commits=${changed18.commits}`);
  app.dispose();

  // The same equal polls with 4 apps (no extra groups: no churn either).
  app = await open(ENTRY, { clock: {}, ...WINDOW, storage: { "@hoorse:dev/machine-churn": "one" } });
  await app.waitFor("id:machine-app-g_code");
  reads = () => Number(app.storage()["@hoorse:dev/machine-reads"] ?? 0);
  await app.waitUntil(() => reads() >= 1);
  const equal4 = await nextPoll(app, reads);
  console.log(`APPS 4 apps: equal-poll mounts=${equal4.mounts} commits=${equal4.commits}`);
  expect(equal18.mounts).toBe(equal4.mounts);
  expect(changed18.mounts - equal18.mounts).toBeLessThanOrEqual(12);
  app.dispose();
});
