// Frames of Trustme's first run (Cloudflare's sign-in page, here a stand-in), the landing and the Devices page on the real
// targets (nothing here runs in headless tests: the probes stand down when the target is not theirs). Same entry and fake daemon
// as connect-ui.test.tsx.
//   Web (desktop layout at 1200 x 800 and phone layout at 390 x 844, headless Chrome on the GUI build host):
//     mkdir -p artifacts/connect/web artifacts/connect/web-phone && cd packages/app && nsh test --target web --browser <chrome-headless-shell> src/trustme/connect/dev/connect.screens.test.tsx
//   Mac window (a Mac with a GUI session):
//     mkdir -p artifacts/connect/macos && nsh test --target macos src/trustme/connect/dev/connect.screens.test.tsx
//   Android emulator (phone):
//     mkdir -p artifacts/mobile/android && scripts/device-test.sh android src/trustme/connect/dev/connect.screens.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { createShot } from "../../../testing/screenshot";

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

const shot = createShot(600, (_app, target: Target, name: string) =>
  target === "android" ? `artifacts/mobile/android/connect-${name}.png` : `artifacts/connect/${target}/${name}.png`,
);

for (const target of ["web", "web-phone", "macos", "android"] as const) {
  test(`${target}: signed out, Cloudflare's sign-in page; then the page signs the person in and a relaunch stays in`, async () => {
    const signedOut = await start(target, "sign-in", "id:sign-in-cloudflare-page");
    if (!signedOut) return;
    await shot(signedOut, target, "01-sign-in");
    signedOut.dispose();
    const first = await start(target, "returns", "id:trustme-dashboard");
    if (!first) return;
    await first.wait(1200);
    await shot(first, target, "03-signed-in");
    const kept = first.storage();
    first.dispose();
    const second = await start(target, "sign-in", "id:trustme-dashboard", kept);
    if (!second) return;
    using _second = second;
    expect(second.count("id:sign-in-screen")).toBe(0);
    await second.wait(1200);
    await shot(second, target, "04-relaunch");
  }, 240_000);

  test(`${target}: the page says the account isn't part of this Trustme`, async () => {
    const app = await start(target, "refused", "id:sign-in-error");
    if (!app) return;
    using _app = app;
    await shot(app, target, "02-refused");
  }, 120_000);

  test(`${target}: Google refuses its sign-in in the web view: the email code`, async () => {
    const app = await start(target, "google-refused", "id:sign-in-cloudflare-page");
    if (!app) return;
    using _app = app;
    await app.wait(1_000);
    await shot(app, target, "09-google-refused");
  }, 120_000);

  test(`${target}: Settings → Devices`, async () => {
    const app = await start(target, "devices", "id:device-row-dev_phone");
    if (!app) return;
    using _app = app;
    await shot(app, target, "05-devices");
  }, 120_000);

  test(`${target}: the Access sign-in ends soon (Settings → Devices); once it ended, Sign in again; another account refused`, async () => {
    const soon = await start(target, "renew-soon", "id:devices-sign-in");
    if (!soon) return;
    await shot(soon, target, "06-devices-sign-in-ends");
    soon.dispose();
    const ended = await start(target, "renew-shown", "id:sign-in-renew-hint");
    if (!ended) return;
    await shot(ended, target, "07-sign-in-again");
    ended.dispose();
    const other = await start(target, "renew-other", "id:sign-in-error");
    if (!other) return;
    using _other = other;
    await shot(other, target, "08-sign-in-again-other-account");
  }, 240_000);
}
