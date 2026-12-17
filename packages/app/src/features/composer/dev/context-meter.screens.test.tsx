// Frames of the composer's context meter: the ring and its detail on the Mac (hover card) and the phone's width (sheet).
// "default" is the fixture session as it is (no scripted window): the same figures before and after the change.
//   nsh test --target web src/features/composer/dev/context-meter.screens.test.tsx
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const FRAMES = "artifacts/context-meter/after";
const MAC = { platform: "macos" as const, width: 1200, height: 800, colorScheme: "dark" as const };
// The web target cannot run as a phone: the compact layout (a phone's width) with a pointer's sizing.
const PHONE = { platform: "macos" as const, width: 412, height: 915, colorScheme: "dark" as const };
const CONTEXT = "@hoorse:dev/composer-context";
const scripted = (measured: number) => JSON.stringify({ sessionID: "ses_fx_idle", measured, limit: 432_000, compactionTrigger: 367_200 });

async function shot(app: App, name: string) {
  await app.wait(450);
  await app.screenshot(`${FRAMES}/${name}.png`);
}

for (const [label, usage] of [["default", 0], ["half", 216_000], ["near", 340_000], ["over", 380_000]] as const) {
  const storage: Record<string, string> = usage > 0 ? { [CONTEXT]: scripted(usage) } : {};
  test(`Mac: the context ring and its hover card at ${label}`, async () => {
    using app = await open(ENTRY, { ...MAC, storage });
    await app.waitFor("id:context-window-meter");
    if (usage > 0) await app.waitFor(`label:Context window ${Math.round((usage / 432_000) * 100)}% used`);
    await app.wait(600);
    await shot(app, `mac-${label}-ring`);
    await app.hover("id:context-window-meter");
    await app.waitFor("id:context-window-details");
    await shot(app, `mac-${label}-detail`);
  });
  test(`Phone: the context ring and its sheet at ${label}`, async () => {
    using app = await open(ENTRY, { ...PHONE, storage });
    await app.waitFor("id:context-window-meter");
    if (usage > 0) await app.waitFor(`label:Context window ${Math.round((usage / 432_000) * 100)}% used`);
    await app.wait(600);
    await shot(app, `phone-${label}-ring`);
    await app.press("id:context-window-meter");
    await app.waitFor("id:context-window-details", { timeout: 10000 });
    await shot(app, `phone-${label}-detail`);
  });
}
