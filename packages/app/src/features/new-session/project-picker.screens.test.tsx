// Real mobile rendering (the script supplies the device's viewport):
// scripts/device-test.sh ios|android src/features/new-session/project-picker.screens.test.tsx
// The Mac popover's pixels (a headless run draws nothing, so it stands down there):
// nsh test --target web --browser <chrome-headless-shell> src/features/new-session/project-picker.screens.test.tsx
import { expect, open, test } from "nsh/test";
import { pngSize, readPng } from "../timeline/dev/png";

const ENTRY = "../../../dev/MobileFixtureApp.tsx";

test("project picker search: one tap on a result picks it (keyboard up)", async () => {
  using app = await open(ENTRY, { storage: { "@hoorse:app/last-route": JSON.stringify({ kind: "new", hostId: "local" }) }, colorScheme: "dark" });
  await app.waitFor("id:message-input", { timeout: 10000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
  await app.waitUntil(() => Boolean(app.storage()["harness.platform"]));
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1);
    await app.waitFor("id:sidebar-close");
    await app.press("id:sidebar-close");
    await app.waitUntil(() => (app.viewStyle(drawer)?.effectiveOpacity ?? 0) === 0);
  }
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("id:new-workspace-project-picker-search", { timeout: 10000 });
  await app.type("id:new-workspace-project-picker-search", "harb");
  await app.waitFor("id:new-workspace-project-picker-option-srv_fixture:prj_harbor");
  await app.wait(450);
  await app.screenshot("artifacts/mobile/android/project-picker-search-before.png");
  // One tap while the keyboard is up must pick the project and close the picker.
  // Regression: the combobox results Scroll (keyboardShouldPersistTaps default) ate the tap to dismiss the keyboard instead.
  await app.press("id:new-workspace-project-picker-option-srv_fixture:prj_harbor");
  await app.waitUntil(() => !app.shows("id:new-workspace-project-picker-search"), { timeout: 10000 });
  await app.wait(450);
  await app.screenshot("artifacts/mobile/android/project-picker-search-after.png");
}, 120000);

// The popover's search is NSH Command's field, which draws nothing of its own: unstyled, its text is the platform's
// near-black on a dark theme. The headless runner cannot read an input's text colour, so this reads the pixels.
test("the Mac popover's search text is drawn light on the dark popover", async () => {
  using app = await open("../composer/dev/Entry.tsx", {
    platform: "macos",
    width: 1200,
    height: 800,
    storage: { "@hoorse:dev/composer-route": "new" },
    colorScheme: "dark",
  });
  await app.waitFor("id:new-workspace-screen");
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("label:Search projects");
  // No project matches, so no row text sits in the field's box.
  await app.type("label:Search projects", "zzqzzq");
  await app.wait(300);
  const box = app.layout("label:Search projects")!;
  let shot: Uint8Array;
  try {
    shot = await app.screenshot();
  } catch (error) {
    if (/real platform/.test(String(error))) return;
    throw error;
  }
  if (shot[25] !== 6 && shot[25] !== 2) return;
  const scale = pngSize(shot).width / 1200;
  const image = readPng(shot, { width: Math.round((box.x + box.width) * scale), height: Math.round((box.y + box.height) * scale) });
  let light = 0;
  for (let y = Math.round(box.y * scale); y < image.height; y++) {
    for (let x = Math.round(box.x * scale); x < image.width; x++) {
      const at = (y * image.width + x) * image.channels;
      if (Math.min(image.data[at]!, image.data[at + 1]!, image.data[at + 2]!) >= 0xb0) light++;
    }
  }
  console.log(`picker-search-text light pixels ${light} in ${JSON.stringify(box)} at ${scale}x`);
  expect(light).toBeGreaterThan(40);
}, 60000);
