// The phone's Work card stays inside its sheet, at 390 x 844, with its frames in artifacts/phone-panel-compact/.
//   nsh test --target web --browser <chrome-headless-shell> src/features/panel/dev/sheet-frames.screens.test.tsx
//   scripts/device-test.sh android src/features/panel/dev/sheet-frames.screens.test.tsx   (the emulator frames)
// Frames go to artifacts/phone-panel-compact/web/, or artifacts/mobile/<platform>/ on a device. Headless runs draw nothing: there the tests only walk the screens (the last one also measures).
import { type App, expect, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { createShot } from "../../../testing/screenshot";
import { SHEET_ROUTE_KEY } from "./SheetFramesEntry";

const ENTRY = "./SheetFramesEntry.tsx";
const PHONE = { platform: "web" as const, width: 390, height: 844, colorScheme: "dark" as const, safeArea: { top: 24, bottom: 24 } };
const PREFIX = "after";
/** The platform the entry runs on, which names the frames' folder. */
let platformName = "web";
// A device run keeps the screenshots under artifacts/mobile/<platform> (the runner makes that folder).
const shot = createShot(600, (_app, name: string) =>
  platformName === "web"
    ? `artifacts/phone-panel-compact/web/${PREFIX}-${name}.png`
    : `artifacts/mobile/${platformName}/phone-panel-compact-${PREFIX}-${name}.png`,
);

async function openSheet(sessionId: string): Promise<App> {
  const options = { ...PHONE, storage: { [SHEET_ROUTE_KEY]: sessionId } };
  let app: App;
  try {
    app = await open(ENTRY, options);
  } catch {
    // On a device the app fills the screen: the platform is the device's.
    try {
      app = await open(ENTRY, { platform: "android", storage: options.storage });
    } catch {
      app = await open(ENTRY, { platform: "ios", storage: options.storage });
    }
  }
  platformName = app.storage()["harness.platform"] ?? "headless";
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.press("id:composer-work-pill");
  await app.waitFor("id:work-sheet");
  return app;
}

/** Drags the sheet's top up to the next detent; with one detent nothing moves. */
async function expand(app: App): Promise<void> {
  await app.drag("label:Bottom sheet handle", { x: 0, y: -400 });
  await app.wait(400);
}

// The sheet holds the card to its own width: a need title and a linked PR title far wider than the phone ellipsize in their rows,
// so the dismiss ✓ and the section's count stay on screen; headless and the device both measure it.
test("frames: Work, a need title and a PR title wider than the phone stay inside the sheet", async () => {
  using app = await openSheet(WORK_IDS.long);
  await app.waitFor("id:work-sheet >> id:work-card");
  await app.waitFor("id:work-sheet >> id:work-tree-pr");
  await shot(app, "work-long");
  const sheet = app.layout("id:work-sheet")!;
  expect(sheet).not.toBeNull();
  const inside = (id: string) => {
    const box = app.layout("id:" + id);
    if (!box) throw new Error(id + " is not laid out");
    // Named, so a failure says which row ran past the sheet.
    expect([id, box.x >= sheet.x - 0.5, box.x + box.width <= sheet.x + sheet.width + 0.5]).toEqual([id, true, true]);
    return box;
  };
  const key = "needs_user:" + WORK_IDS.long + ":need_fx_long";
  inside("work-card");
  inside("work-need-" + key);
  inside("work-need-title-" + key);
  expect(inside("work-need-dismiss-need_fx_long").width).toBeGreaterThanOrEqual(30);
  inside("work-tree-pr");
  await expand(app);
  await shot(app, "work-long-expanded");
}, 120_000);

// One of the two sheets at a time: the Work sheet leaves as the side panel's comes up, with no wait for the first one's exit.
test("frames: a repository row takes the Work sheet down and the side panel up on Git, and the Work pill opens Work again after it", async () => {
  using app = await openSheet(WORK_IDS.card);
  await app.waitFor("id:work-sheet >> id:work-card");
  await app.press("id:work-checkout-rendair-next-v1");
  await app.waitFor("id:side-panel-sheet-header");
  await app.waitUntil(() => app.count("id:work-sheet") === 0);
  expect(app.accessibility("id:side-panel-tab-git")?.selected).toBe(true);
  await shot(app, "panel-after-work");
  await app.press("id:side-panel-sheet-close");
  await app.waitUntil(() => app.count("id:side-panel-sheet-header") === 0);
  await app.press("id:composer-work-pill");
  await app.waitFor("id:work-sheet >> id:work-card");
  await shot(app, "work-after-panel");
}, 120_000);
