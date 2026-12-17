// Frames of the phone side-panel sheet (Git clean and dirty, Files, Work) at its opening height and expanded,
// at 390 x 844. Frames land in artifacts/phone-panel-compact/.
//   nsh test --target web --browser <chrome-headless-shell> src/features/panel/dev/sheet-frames.screens.test.tsx
//   scripts/device-test.sh android src/features/panel/dev/sheet-frames.screens.test.tsx   (the emulator frames)
// Frames go to artifacts/phone-panel-compact/web/, or artifacts/mobile/<platform>/ on a device. Headless runs draw nothing: there the tests only walk the screens (the last one also measures).
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds, WORK_IDS } from "../../../core/fixtures";
import { createShot } from "../../../testing/screenshot";
import { SHEET_ROUTE_KEY } from "./SheetFramesEntry";

const ENTRY = "./SheetFramesEntry.tsx";
const PHONE = { platform: "web" as const, width: 390, height: 844, colorScheme: "dark" as const, safeArea: { top: 24, bottom: 24 } };
const PREFIX = "after";
/** The platform the entry runs on, which names the frames' folder. */
let platformName = "web";
// A device run keeps the screenshots under artifacts/mobile/<platform> (the runner makes that folder).
const shot = createShot(600, (name: string) =>
  platformName === "web"
    ? `artifacts/phone-panel-compact/web/${PREFIX}-${name}.png`
    : `artifacts/mobile/${platformName}/phone-panel-compact-${PREFIX}-${name}.png`,
);

async function openSheet(sessionId: string = fixtureIds.idle): Promise<App> {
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
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-sheet-header");
  return app;
}

/** Drags the sheet's top up to the next detent; with one detent nothing moves. */
async function expand(app: App): Promise<void> {
  await app.drag("id:side-panel-sheet-header", { x: 0, y: -400 });
  await app.wait(400);
}

test("frames: Git, clean and with changes", async () => {
  using app = await openSheet();
  await app.press("id:side-panel-tab-git");
  await app.waitFor("id:changes-tab");
  await app.waitFor("id:git-file-list");
  await shot(app, "git-dirty-open");
  await expand(app);
  await shot(app, "git-dirty-expanded");
  await app.host.send("sheet.git", { clean: true });
  await app.waitFor("id:git-clean-tree", { timeout: 15_000 });
  await shot(app, "git-clean-expanded");
}, 120_000);

test("frames: Git, a clean repository at the opening height", async () => {
  using app = await openSheet();
  await app.host.send("sheet.git", { clean: true });
  await app.press("id:side-panel-tab-git");
  await app.waitFor("id:git-clean-tree", { timeout: 15_000 });
  await shot(app, "git-clean-open");
}, 120_000);

test("frames: Files", async () => {
  using app = await openSheet();
  await app.press("id:side-panel-tab-files");
  await app.waitFor("id:file-explorer-row-0", { timeout: 15_000 });
  await shot(app, "files-open");
  await expand(app);
  await shot(app, "files-expanded");
}, 120_000);

test("frames: Work", async () => {
  // The header button opens the sheet on Work: no tab is pressed here.
  using app = await openSheet(WORK_IDS.card);
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  await app.waitFor("id:side-panel-sheet >> text:Repositories");
  await shot(app, "work-open");
  await expand(app);
  await shot(app, "work-expanded");
}, 120_000);

// The sheet holds the card to its own width: a need title and a commit subject far wider than the phone ellipsize in their rows,
// so the dismiss ✓ and the section's count stay on screen. The side-panel body lays its child out as a row, where a Scroll
// without a width grows to its widest row; headless and the device both measure it (the card is 1023 pt wide in 390 without its w-full).
test("frames: Work, a need title and a commit subject wider than the phone stay inside the sheet", async () => {
  using app = await openSheet(WORK_IDS.long);
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  await app.waitFor("id:side-panel-sheet >> id:work-tree-commit");
  await shot(app, "work-long");
  const sheet = app.layout("id:side-panel-sheet")!;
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
  inside("work-tree-commit");
  inside("work-tree-sha");
  await expand(app);
  await shot(app, "work-long-expanded");
}, 120_000);
