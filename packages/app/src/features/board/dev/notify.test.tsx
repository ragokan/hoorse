// Sources › This device › "Notify me on this device" (PLAN-v2 §1.10): on by default, saved at once in the device's
// Board prefs. iOS shows no notifications, so it has no This device group.
//   nsh test src/features/board/dev/notify.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../sources/dev/Entry.tsx";
const PREFS_KEY = "@hoorse:board";

const prefs = (app: App): { notify?: boolean } | null => {
  const raw = app.storage()[PREFS_KEY];
  return raw ? (JSON.parse(raw) as { notify?: boolean }) : null;
};

async function start(platform: "macos" | "android" | "ios", storage: Record<string, string> = {}): Promise<App> {
  const size = platform === "macos" ? { width: 1280, height: 800 } : { width: 390, height: 844 };
  const app = await open(ENTRY, { platform, ...size, storage: { "@hoorse:dev/board-sources": "{}", ...storage } });
  await app.waitFor("id:sources-sheet", { timeout: 20_000 });
  await app.waitFor("id:sources-device-group", { timeout: 20_000 });
  return app;
}

test("the Notify row is on by default, and a toggle saves the device's prefs at once", async () => {
  using app = await start("macos");
  await app.waitFor("id:sources-notify-row");
  expect(app.texts()).toContain("THIS DEVICE");
  expect(app.texts()).toContain("Notify me on this device");
  expect(app.accessibility("id:sources-notify")?.checked).toBe("true");
  await app.press("id:sources-notify");
  await app.waitUntil(() => prefs(app)?.notify === false);
  expect(app.accessibility("id:sources-notify")?.checked).toBe("false");
  await app.press("id:sources-notify");
  await app.waitUntil(() => prefs(app)?.notify === true);
});

test("a saved Notify off loads off", async () => {
  using app = await start("android", { [PREFS_KEY]: JSON.stringify({ notify: false }) });
  await app.waitFor("id:sources-notify-row");
  await app.waitUntil(() => app.accessibility("id:sources-notify")?.checked === "false");
  await app.press("id:sources-notify");
  await app.waitUntil(() => prefs(app)?.notify === true);
});

test("iOS shows no notifications, so the sheet has no This device group", async () => {
  using app = await open(ENTRY, { platform: "ios", width: 390, height: 844, storage: { "@hoorse:dev/board-sources": "{}" } });
  await app.waitFor("id:sources-sheet", { timeout: 20_000 });
  await app.wait(300);
  expect(app.count("id:sources-device-group")).toBe(0);
  expect(app.count("id:sources-notify-row")).toBe(0);
});
