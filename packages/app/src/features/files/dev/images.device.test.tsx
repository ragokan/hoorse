// On the phone: a Markdown document's relative image and an image tab draw from their blob: URLs on the Android
// emulator, where the image's bytes reach the platform's loader as a URI (crates/nsh-core/src/image.rs, InlineImages).
//   scripts/device-test.sh android src/features/files/dev/images.device.test.tsx
// Screenshots go to artifacts/mobile/android/n04-*.png (the folder device-test.sh makes in its mirror).
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const ROUTE_KEY = "@hoorse:app/last-route";
const SESSION_ROUTE = JSON.stringify({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };

async function launch(): Promise<App> {
  const storage = { [ROUTE_KEY]: SESSION_ROUTE };
  let app: App;
  try {
    app = await open(ENTRY, { ...PHONE, storage });
  } catch (error) {
    if (!/unsupported/i.test(String(error))) throw error;
    app = await open(ENTRY, { platform: "android", storage });
  }
  await app.waitFor("id:placeholder-session");
  await app.waitFor("id:launch-cover", { state: "gone" });
  return app;
}

test("android phone: a document's relative image and an image tab draw from blob: URLs", async () => {
  const app = await launch();
  await app.host.send("files.openLine", { path: "docs/with-image.md" });
  await app.waitFor("id:markdown-preview-image");
  expect(app.layout("id:markdown-preview-image")?.width).toBeGreaterThan(0);
  await app.screenshot("artifacts/mobile/android/n04-markdown-relative-image.png");

  await app.host.send("files.openLine", { path: "assets/logo.png" });
  await app.waitFor("id:image-file-preview");
  expect(app.layout("id:image-file-preview")?.width).toBeGreaterThan(0);
  await app.screenshot("artifacts/mobile/android/n04-image-tab.png");
  app.dispose();
});
