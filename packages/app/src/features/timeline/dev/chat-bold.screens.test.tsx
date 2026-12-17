// Frames of the stream's bold (600 at the default Font weight): the Markdown page (bold text, a heading, a table, code inside
// bold) and the fixture session's reply. A screens test: the sweep skips it.
//   nsh test --target web --browser <chrome-headless-shell> --filter macos src/features/timeline/dev/chat-bold.screens.test.tsx
//   sh scripts/device-test.sh android src/features/timeline/dev/chat-bold.screens.test.tsx --filter android   (saves to artifacts/mobile/android/)
import { type App, open, test } from "nsh/test";
import { APP_SETTINGS_KEY } from "../../../ui/appearance/settings";

const FIXTURE = "../../../../dev/FixtureApp.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", sessionId: "ses_fx_timeline", hostId: "local" });
const DIR = (platform: string) => (platform === "android" ? "artifacts/mobile/android" : "artifacts/chat-bold-600"); // a device run has no other folder to save in (device-test.sh makes this one)
/** The window's options: the Mac's is a web window; the android test is the device run (the device's own screen, no size or platform). */
const windowOptions = (platform: string, width: number, height: number) => (platform === "android" ? {} : { platform: platform as "macos", width, height });
const PLAN = "id:agent-stream-list >> text:Here's the plan for hardening the dispatcher: >> nth=0";

async function scrollToPlan(app: App, height: number): Promise<void> {
  const inView = () => {
    const y = app.layout(PLAN)?.y ?? -1e9;
    return y >= 120 && y < height - 420;
  };
  for (let i = 0; i < 80 && !inView(); i++) {
    await app.scroll("id:agent-stream-list", (app.layout(PLAN)?.y ?? -1e9) < 200 ? -300 : 300);
  }
  await app.wait(500);
}

for (const [platform, width, height] of [["macos", 1280, 900], ["android", 384, 850]] as const) {
  test(platform + ": the Markdown page and the session's reply at Font weight 0 and +100", async () => {
    for (const offset of [0, 100]) {
      const storage = { [APP_SETTINGS_KEY]: JSON.stringify({ fontWeightOffset: offset }) };
      const tag = `${platform}-${offset === 0 ? "0" : "p" + offset}`;
      const page = await open("./HeavierBoldEntry.tsx", { ...windowOptions(platform, width, height), colorScheme: "dark", storage });
      await page.waitFor("text:Header cell", { timeout: 30_000 });
      await page.wait(700);
      await page.screenshot(`${DIR(platform)}/${tag}-markdown.png`);
      page.dispose();
      const app = await open(FIXTURE, { ...windowOptions(platform, width, height), colorScheme: "dark", storage: { ...storage, [ROUTE_KEY]: SESSION } });
      await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
      await app.waitFor("text:Finish the loop conversion and run the whole suite.", { timeout: 30_000 });
      await scrollToPlan(app, platform === "android" ? 2200 : height);
      await app.screenshot(`${DIR(platform)}/${tag}-reply.png`);
      app.dispose();
    }
  }, 240_000);
}
