// Headless tests of the quit lifecycle (quit.ts) over testing/quit-app.tsx: the three cases of the old
// quit-lifecycle.test.ts that the inlined lifecycle keeps, on NSH's quit request. A cleanup that never settles
// (the deadline), a cleanup that throws (the failed stop) and a repeated request while the cleanups run.
//   nsh test src/app/lifecycle/quit.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "../testing/quit-app.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const QUIT_DEADLINE_MS = 22_000;

test("a cleanup that never settles: the app quits at the deadline, not before", async () => {
  const app = await open(ENTRY, { ...WINDOW, clock: {}, storage: { "probe:quit-mode": "hang" } });
  await app.waitFor("id:quit-app");
  await app.quitRequest();
  await app.clock!.runFor(QUIT_DEADLINE_MS - 1);
  expect(Boolean(app.quit())).toBe(false);
  await app.clock!.runFor(1);
  await app.waitUntil(() => app.quit());
  expect(app.storage()["probe:quit-b"]).toBe("cleaned");
  app.dispose();
});

test("a cleanup that throws is logged; the others still run and the app still quits", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "probe:quit-mode": "throw" } });
  await app.waitFor("id:quit-app");
  await app.quitRequest();
  await app.waitUntil(() => app.quit());
  expect(app.storage()["probe:quit-b"]).toBe("cleaned");
  app.dispose();
});

test("a repeated request while the cleanups run starts them once and quits once", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "probe:quit-mode": "slow" } });
  await app.waitFor("id:quit-app");
  await app.quitRequest();
  await app.quitRequest();
  await app.waitUntil(() => app.quit());
  expect(app.storage()["probe:quit-runs"]).toBe("1");
  app.dispose();
});
