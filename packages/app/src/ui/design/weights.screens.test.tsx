// Frames of the Font weight setting on the real app: a session (chat text, bold, a heading, code) with the sidebar,
// and Settings › Appearance, at −50, 0 and +50, on the Mac window and the phone width. A screens test: the sweep skips it.
//   nsh test --target macos src/ui/design/weights.screens.test.tsx
//   nsh test --target web src/ui/design/weights.screens.test.tsx     (the 390×844 phone frames)
import { type App, open, test } from "nsh/test";
import { APP_SETTINGS_KEY } from "../appearance/settings";

const FIXTURE = "../../../dev/FixtureApp.tsx";
const SETTINGS_ENTRY = "../../features/settings/dev/Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", sessionId: "ses_fx_timeline", hostId: "local" });
const OFFSETS = [-50, 0, 50] as const;
const FRAMES = [
  ["mac", 1280, 900],
  ["phone", 390, 844],
] as const;

const name = (offset: number) => (offset === 0 ? "0" : offset > 0 ? `p${offset}` : `m${-offset}`);

async function shot(app: App, file: string): Promise<void> {
  await app.screenshot(`artifacts/font-weight/${file}.png`);
}

for (const [frame, width, height] of FRAMES) {
  test(`${frame}: the session and the sidebar at −50, 0 and +50`, async () => {
    for (const offset of OFFSETS) {
      const app = await open(FIXTURE, {
        platform: "macos",
        width,
        height,
        colorScheme: "dark",
        storage: { [ROUTE_KEY]: SESSION, [APP_SETTINGS_KEY]: JSON.stringify({ fontWeightOffset: offset }) },
      });
      await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 });
      await app.waitFor("text:Finish the loop conversion and run the whole suite.", { timeout: 30_000 });
      await app.wait(700);
      await shot(app, `session-${frame}-${name(offset)}`);
      app.dispose();
    }
  }, 240_000);

  test(`${frame}: Settings › Appearance at −50, 0 and +50`, async () => {
    for (const offset of OFFSETS) {
      const app = await open(SETTINGS_ENTRY, {
        platform: "macos",
        width,
        height,
        colorScheme: "dark",
        storage: {
          "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page: "appearance" }),
          [APP_SETTINGS_KEY]: JSON.stringify({ fontWeightOffset: offset }),
        },
      });
      await app.waitFor("id:appearance-weight", { timeout: 30_000 });
      await app.wait(500);
      await shot(app, `settings-${frame}-${name(offset)}`);
      app.dispose();
    }
  }, 240_000);
}
