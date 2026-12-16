// Frames of the agent settings sheet, new agent dialog and sharing on the real targets (nothing here runs in headless
// tests: the probes stand down when the target is not theirs). Web (Mac desktop layout, headless Chrome on the GUI build host):
//   cd packages/app && mkdir -p artifacts/trustme-b/web && nsh test --target web src/trustme/agents/settings/dev/settings.screens.test.tsx
//   → artifacts/trustme-b/web/*.png
// Android emulator (phone):
//   mkdir -p artifacts/mobile/android && scripts/device-test.sh android src/trustme/agents/settings/dev/settings.screens.test.tsx
//   → artifacts/mobile/android/trustme-b-*.png
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SCENARIO_KEY = "@hoorse:dev/trustme-settings-scenario";

type Size = { width: number; height: number; dir: string };
const DESKTOP: Size = { width: 1200, height: 800, dir: "web" };
// The phone's width in the web target: the compact layout and the bottom sheet, with pointer sizing (the emulator frames
// need scripts/device-test.sh; a stand-in while that build fails).
const PHONE_WIDTH: Size = { width: 412, height: 915, dir: "web-phone" };

async function start(platform: "macos" | "android", scenario: string, dialog: string, size = DESKTOP): Promise<App | null> {
  let app: App;
  const storage = { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }), [SCENARIO_KEY]: scenario };
  try {
    app =
      platform === "macos"
        ? await open(ENTRY, { platform: "macos", width: size.width, height: size.height, storage, colorScheme: "dark" })
        : await open(ENTRY, { platform: "android", storage, colorScheme: "dark" });
  } catch (error) {
    // Another target's test: open() refuses what this target cannot honor. Any other failure is this test's.
    if ((error as { code?: unknown }).code === "ERR_NSH_TEST_UNSUPPORTED") return null;
    throw error;
  }
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]), { timeout: 20_000 });
  const real = app.storage()["harness.platform"];
  if ((platform === "android" && real !== "android") || (platform === "macos" && real !== "web" && real !== "macos")) {
    app.dispose();
    return null;
  }
  await app.waitFor(`id:${dialog}`, { timeout: 30_000 });
  return app;
}

async function shot(app: App, platform: "macos" | "android", name: string, size = DESKTOP) {
  await app.wait(450);
  await app.screenshot(platform === "android" ? `artifacts/mobile/android/trustme-b-${name}.png` : `artifacts/trustme-b/${size.dir}/${name}.png`);
}

async function tour(platform: "macos" | "android", size = DESKTOP) {
  const owner = await start(platform, "owner", "trustme-settings-general", size);
  if (!owner) return;
  await shot(owner, platform, "01-settings-general", size);
  await owner.press("id:trustme-settings-tab-instructions");
  await owner.waitFor("id:trustme-settings-instructions-text");
  await shot(owner, platform, "02-settings-instructions", size);
  await owner.press("id:trustme-settings-tab-tools");
  await owner.waitFor("id:trustme-settings-gmail");
  await shot(owner, platform, "03-settings-tools", size);
  await owner.press("id:trustme-settings-tab-sharing");
  await owner.waitFor("id:trustme-share-person-robin");
  await shot(owner, platform, "04-settings-sharing-owner", size);
  owner.dispose();
  const shared = await start(platform, "shared", "trustme-settings-dialog", size);
  if (!shared) return;
  await shared.waitFor("id:trustme-settings-readonly");
  await shot(shared, platform, "05-settings-sharing-shared-person", size);
  shared.dispose();
  const creating = await start(platform, "new", "trustme-new-agent-dialog", size);
  if (!creating) return;
  await creating.type("id:trustme-new-agent-name", "Garden Helper");
  await creating.press("id:trustme-new-agent-picture-glyph-heart-pulse");
  await shot(creating, platform, "06-new-agent", size);
  creating.dispose();
  const sharing = await start(platform, "share", "trustme-share-dialog", size);
  if (!sharing) return;
  await sharing.waitFor("id:trustme-share-person-robin");
  await shot(sharing, platform, "07-share-dialog", size);
  sharing.dispose();
}

test("web: agent settings, sharing (owner and shared person), new agent and the share dialog", () => tour("macos"), 300_000);
test("android: agent settings, sharing (owner and shared person), new agent and the share dialog", () => tour("android"), 300_000);test("web at phone width: the same sheets in the compact layout", () => tour("macos", PHONE_WIDTH), 300_000);
