// Frames of the sidebar's links line (frames/sidebar-links): Mac 1280x800 with the 6-link row selected and the review
// row hovered, and the phone at 390x844, over the "links" fixture (dev/links-fixture.ts).
//   nsh test --target web --browser <chrome-headless-shell> src/features/sidebar/dev/links.screens.test.tsx
import { open, test, type App } from "nsh/test";
import { openDrawer } from "./drawer";

const ENTRY = "./Entry.tsx";
const STORAGE = { "@hoorse:dev/sidebar-scenario": "links" };
const SELECTED = "id:sidebar-session-row-ses_fx_question";

async function phone(): Promise<App> {
  try {
    return await open(ENTRY, { platform: "android" as const, width: 390, height: 844, storage: STORAGE });
  } catch {
    // The web target has no android platform: at 390 pt the compact drawer layout is the phone's.
    return await open(ENTRY, { width: 390, height: 844, storage: STORAGE });
  }
}

test("links line: Mac selected and hovered, phone", async () => {
  const mac = await open(ENTRY, { platform: "macos" as const, width: 1280, height: 800, storage: STORAGE });
  await mac.waitFor(SELECTED, { timeout: 15_000 });
  await mac.press(SELECTED);
  await mac.hover("text:Session >> nth=1");
  await mac.wait(800);
  await mac.screenshot("artifacts/sidebar-links/mac.png");
  await mac.hover("id:sidebar-session-row-ses_fx_review");
  await mac.wait(150);
  await mac.screenshot("artifacts/sidebar-links/mac-hover.png");
  mac.dispose();

  const app = await phone();
  await openDrawer(app);
  await app.waitFor(SELECTED, { timeout: 15_000 });
  await app.press(SELECTED);
  await app.wait(400);
  await openDrawer(app);
  await app.waitFor(SELECTED);
  await app.wait(600);
  await app.screenshot("artifacts/sidebar-links/phone.png");
  app.dispose();
}, 120_000);
