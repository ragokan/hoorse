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

async function start(platform: "macos" | "android", scenario: string, dialog: string): Promise<App | null> {
  let app: App;
  const storage = { [ROUTE_KEY]: JSON.stringify({ kind: "dashboard" }), [SCENARIO_KEY]: scenario };
  try {
    app =
      platform === "macos"
        ? await open(ENTRY, { platform: "macos", width: 1200, height: 800, storage, colorScheme: "dark" })
        : await open(ENTRY, { platform: "android", storage, colorScheme: "dark" });
  } catch {
    return null;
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

async function shot(app: App, platform: "macos" | "android", name: string) {
  await app.wait(450);
  await app.screenshot(platform === "android" ? `artifacts/mobile/android/trustme-b-${name}.png` : `artifacts/trustme-b/web/${name}.png`);
}

async function tour(platform: "macos" | "android") {
  const owner = await start(platform, "owner", "trustme-settings-general");
  if (!owner) return;
  await shot(owner, platform, "01-settings-general");
  await owner.press("id:trustme-settings-tab-instructions");
  await owner.waitFor("id:trustme-settings-instructions-text");
  await shot(owner, platform, "02-settings-instructions");
  await owner.press("id:trustme-settings-tab-tools");
  await owner.waitFor("id:trustme-settings-gmail");
  await shot(owner, platform, "03-settings-tools");
  await owner.press("id:trustme-settings-tab-sharing");
  await owner.waitFor("id:trustme-share-person-robin");
  await shot(owner, platform, "04-settings-sharing-owner");
  owner.dispose();
  const shared = await start(platform, "shared", "trustme-settings-general");
  if (!shared) return;
  await shared.press("id:trustme-settings-tab-sharing");
  await shared.waitFor("id:trustme-sharing-owned-by");
  await shot(shared, platform, "05-settings-sharing-shared-person");
  shared.dispose();
  const creating = await start(platform, "new", "trustme-new-agent-dialog");
  if (!creating) return;
  await creating.type("id:trustme-new-agent-name", "Garden Helper");
  await creating.press("id:trustme-new-agent-picture-glyph-heart-pulse");
  await shot(creating, platform, "06-new-agent");
  creating.dispose();
  const sharing = await start(platform, "share", "trustme-share-dialog");
  if (!sharing) return;
  await sharing.waitFor("id:trustme-share-person-robin");
  await shot(sharing, platform, "07-share-dialog");
  sharing.dispose();
}

test("web: agent settings, sharing (owner and shared person), new agent and the share dialog", () => tour("macos"), 300_000);
test("android: agent settings, sharing (owner and shared person), new agent and the share dialog", () => tour("android"), 300_000);