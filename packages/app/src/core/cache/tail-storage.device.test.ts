// A phone's kept chat pages on the device (cache/tail-storage.ts). The probe app (tail-probe-app.tsx) runs
// inside the app on the Android emulator: each launch reads the page the previous launch kept, keeps its
// own, and reports the backend. The second launch must read the first one's page from the data folder,
// with NSH Storage holding no chat page. The screenshot is the session after the relaunch.
//   scripts/device-test.sh android src/core/cache/tail-storage.device.test.ts
import { type App, expect, open, test } from "nsh/test";

const PROBE = "./tail-probe-app.tsx";
const ENTRY = "../../app/testing/mobile-app.tsx";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const ROUTE_KEY = "@hoorse:app/last-route";

const tailLine = (app: App) => app.texts().find((text) => text.startsWith("tails:")) ?? "";

/** One launch of the app: the probe's line once it has read and kept its page. */
async function launch(): Promise<string> {
  const app = await open(PROBE, { platform: "android" });
  await app.waitUntil(() => tailLine(app).includes("storageKeys="));
  const line = tailLine(app);
  app.dispose();
  return line;
}

test("a page kept on the phone is read back from the data folder, and Storage keeps none", async () => {
  await launch();
  const relaunch = await launch();
  console.log(`N03 device ${relaunch}`);
  expect(relaunch).toContain("data=true");
  expect(relaunch).toContain("roundtrip=true");
  expect(relaunch).toContain("storageKeys=0");
});

test("the session after the relaunch shows on the phone", async () => {
  const app = await open(ENTRY, { platform: "android", storage: { [ROUTE_KEY]: SESSION_ROUTE } });
  await app.waitFor("id:placeholder-session");
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.wait(300);
  await app.screenshot("artifacts/mobile/android/n03-phone-chat-after-restart.png");
});
