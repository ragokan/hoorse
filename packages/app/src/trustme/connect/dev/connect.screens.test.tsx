// Frames of Trustme's first run, sign-in and Devices page on the real targets (nothing here runs in headless tests: the probes stand
// down when the target is not theirs). Same entry and fake daemon as connect-ui.test.tsx.
//   Web (desktop layout at 1200 x 800 and phone layout at 390 x 844, headless Chrome on the GUI build host):
//     mkdir -p artifacts/connect/web artifacts/connect/web-phone && cd packages/app && nsh test --target web --browser <chrome-headless-shell> src/trustme/connect/dev/connect.screens.test.tsx
//   Mac window (a Mac with a GUI session):
//     mkdir -p artifacts/connect/macos && nsh test --target macos src/trustme/connect/dev/connect.screens.test.tsx
//   Android emulator (phone):
//     mkdir -p artifacts/mobile/android && scripts/device-test.sh android src/trustme/connect/dev/connect.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";

const SCENARIO_KEY = "@hoorse:dev/trustme-connect-scenario";
type Target = "web" | "web-phone" | "macos" | "android";

function options(target: Target, scenario: string, storage: Record<string, string> = {}) {
  const base = { storage: { ...storage, [SCENARIO_KEY]: scenario }, colorScheme: "dark" as const };
  switch (target) {
    case "web":
      return { ...base, platform: "macos" as const, width: 1200, height: 800 };
    case "web-phone":
      // The phone layout is the compact one, under 600 pt (as the other Trustme frames do on the web).
      return { ...base, platform: "macos" as const, width: 390, height: 844 };
    case "macos":
      return { ...base, platform: "macos" as const, width: 1200, height: 800 };
    default:
      return { ...base, platform: "android" as const };
  }
}

/** Opens the entry on `target`, or returns null when this run is on another target. */
async function start(target: Target, scenario: string, selector: string, storage?: Record<string, string>): Promise<App | null> {
  let app: App;
  try {
    app = await open("./Entry.tsx", options(target, scenario, storage));
  } catch (error) {
    // Another target's test: open() refuses what this target cannot honor. Any other failure is this test's.
    if ((error as { code?: unknown }).code === "ERR_NSH_TEST_UNSUPPORTED") return null;
    throw error;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  const platform = app.storage()["harness.platform"];
  const here = target === "android" ? platform === "android" : target === "macos" ? platform === "macos" : platform === "web";
  if (!here) {
    app.dispose();
    return null;
  }
  await app.waitFor(selector, { timeout: 30_000 });
  return app;
}

/**
 * One press of Sign in, with the keyboard still up from typing the code: that press signs in (the screen's scroller lets taps
 * through while the keyboard shows, `keyboardShouldPersistTaps="handled"`), not just closes the keyboard.
 */
async function submit(app: App, selector: string, timeout: number) {
  await app.press("id:sign-in-submit");
  await app.waitFor(selector, { timeout });
}

async function shot(app: App, target: Target, name: string) {
  await app.wait(600);
  await app.screenshot(target === "android" ? `artifacts/mobile/android/connect-${name}.png` : `artifacts/connect/${target}/${name}.png`);
}

for (const target of ["web", "web-phone", "macos", "android"] as const) {
  test(`${target}: sign-in, a wrong code, the right one landing in Trustme, then a relaunch`, async () => {
    const first = await start(target, "sign-in", "id:sign-in-code");
    if (!first) return;
    await shot(first, target, "01-sign-in");
    await first.type("id:sign-in-code", "zzzzz-zzzzz");
    await first.waitUntil(() => first.accessibility("id:sign-in-submit")?.disabled !== true, { timeout: 10_000 });
    await submit(first, "id:sign-in-error", 15_000);
    await shot(first, target, "02-wrong-code");
    await first.clear("id:sign-in-code");
    await first.type("id:sign-in-code", "abcde-fghjk");
    await first.waitUntil(() => first.accessibility("id:sign-in-submit")?.disabled !== true, { timeout: 10_000 });
    await shot(first, target, "03-code-typed");
    await submit(first, "id:trustme-dashboard", 30_000);
    await first.wait(1200);
    await shot(first, target, "04-signed-in");
    const kept = first.storage();
    first.dispose();
    const second = await start(target, "sign-in", "id:trustme-dashboard", kept);
    if (!second) return;
    using _second = second;
    expect(second.count("id:sign-in-screen")).toBe(0);
    await second.wait(1200);
    await shot(second, target, "05-relaunch");
  }, 240_000);

  test(`${target}: a code from a sign-in link`, async () => {
    const app = await start(target, "linked", "id:sign-in-code");
    if (!app) return;
    using _app = app;
    await app.waitUntil(() => app.accessibility("id:sign-in-submit")?.disabled !== true);
    await shot(app, target, "06-sign-in-linked");
  }, 120_000);

  test(`${target}: Settings → Devices, and Add a device with its code and QR`, async () => {
    const app = await start(target, "devices", "id:device-row-dev_phone");
    if (!app) return;
    using _app = app;
    await shot(app, target, "07-devices");
    await app.press("id:devices-add");
    await app.waitFor("id:devices-pairing-qr", { timeout: 15_000 });
    await shot(app, target, "08-add-a-device");
  }, 120_000);
}
