// Frames of the default weights on the real app: a session (chat text, bold, a heading, code) with the sidebar,
// and Settings › Appearance, on the Mac window and the phone width. A screens test: the sweep skips it.
//   nsh test --target web --browser <chrome-headless-shell> src/ui/design/weights.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";

const FIXTURE = "../../../dev/FixtureApp.tsx";
const SETTINGS_ENTRY = "../../features/settings/dev/Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", sessionId: "ses_fx_timeline", hostId: "local" });
const FRAMES = [
  ["mac", 1280, 900],
  ["phone", 390, 844],
] as const;

const PLAN = "id:agent-stream-list >> text:Here's the plan for hardening the dispatcher: >> nth=0";

/** Scrolls the stream until the reply with the heading, bold text and code block is in view. */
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

async function shot(app: App, file: string): Promise<void> {
  await app.screenshot(`artifacts/font-weight/${file}.png`);
}

for (const [frame, width, height] of FRAMES) {
  test(`${frame}: the session and the sidebar at the default weights`, async () => {
    const app = await open(FIXTURE, {
      platform: "macos",
      width,
      height,
      colorScheme: "dark",
      storage: { [ROUTE_KEY]: SESSION },
    });
    await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
    await app.waitFor("text:Finish the loop conversion and run the whole suite.", { timeout: 30_000 });
    await app.wait(700);
    await shot(app, `session-${frame}`);
    await scrollToPlan(app, height);
    await shot(app, `reply-${frame}`);
    if (frame === "phone") {
      // The phone's sidebar is the drawer the header's menu button opens.
      await app.press("id:header-menu-button");
      await app.waitFor("id:sidebar-close", { timeout: 10_000 });
      await app.wait(500);
      await shot(app, `sidebar-${frame}`);
    }
    app.dispose();
  }, 240_000);

  test(`${frame}: Settings › Appearance at the default weights, without a Font weight row`, async () => {
    const app = await open(SETTINGS_ENTRY, {
      platform: "macos",
      width,
      height,
      colorScheme: "dark",
      storage: {
        "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page: "appearance" }),
      },
    });
    await app.waitFor("id:appearance-theme-row", { timeout: 30_000 });
    expect(app.shows("text:Font weight")).toBe(false);
    expect(app.shows("id:appearance-weight-row")).toBe(false);
    await app.wait(500);
    await shot(app, `settings-${frame}`);
    app.dispose();
  }, 240_000);
}
