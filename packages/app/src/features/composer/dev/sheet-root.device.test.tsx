// The phone's sheets cover the whole window. NSH's Sheet places its root where it would sit in its parent's flow
// (after the sibling before it in a row, at a padded column's inset, at a Scroll's offset), so the beta 2 phone
// drew the attach sheet 34 dp, the model sheet 219 dp and a track sheet 264 dp to the right with the panel cut
// off, while `app.layout` still said x 0. So these read the drawn pixels (sheet-pixels.ts): on a row above the
// panel, the backdrop must dim from x 0 to the window's width. The frames are in artifacts/mobile/android.
//   scripts/device-test.sh android src/features/composer/dev/sheet-root.device.test.tsx
// at 384 dp (wm size 1080x2340, wm density 450: a test phone) and at the emulator's own 411 dp.
import { type App, expect, open, test } from "nsh/test";
import { backdropSpan } from "./sheet-pixels";
import { readPng, type Pixels } from "../../timeline/dev/png";

const SHOT = "artifacts/mobile/android/sheet-root-";
const FIXTURES = "../../../../dev/MobileFixtureApp.tsx";
const ROUTE = "@hoorse:app/last-route";
/** Below the status bar and above every sheet's top (the tallest, the side panel's, rests at 92 %). */
const ROW_DP = 40;

/** `before` is the screen without the sheet, `after` with it open: the backdrop covers the window's whole width. */
function expectCoversWindow(before: Uint8Array, after: Uint8Array, widthDp: number) {
  const span = backdropSpan(before, after, ROW_DP, widthDp);
  expect(span).toEqual({ left: 0, right: widthDp });
}

/** Where the sheet's drawn top is on the centre column, in dp, and the window height in dp: `after`'s sheet surface
 * (bright paper over the dimmed screen) stands at 24 or more luma and no darker than `before` there. The PNGs are
 * decoded in separate awaited steps by the caller: two decodes in one step exceed the device's 2 s JS call budget. */
function sheetTopDp(b: Pixels, a: Pixels, widthDp: number): { top: number; height: number } {
  const x = Math.floor(a.width / 2);
  const luma = (png: Pixels, y: number) => {
    const at = (y * png.width + x) * png.channels;
    return (png.data[at]! + png.data[at + 1]! + png.data[at + 2]!) / 3;
  };
  for (let y = 0; y < a.height; y++) {
    const la = luma(a, y);
    if (la >= 24 && la >= luma(b, y) - 4) return { top: y / (a.width / widthDp), height: a.height / (a.width / widthDp) };
  }
  throw new Error("the sheet's top was not found");
}

for (const kind of ["column", "row", "scroll", "clipped"]) {
  test(`android: a BottomSheet in a ${kind} parent covers the window, and its button works`, async () => {
    using app = await open("./SheetRootEntry.tsx");
    await app.waitFor(`id:open-${kind}`, { timeout: 30000 });
    const width = Math.round(app.layout("id:sheet-root-screen")!.width);
    const before = await app.screenshot();
    await app.press(`id:open-${kind}`);
    await app.waitFor(`id:panel-${kind}`);
    await app.wait(900);
    const after = await app.screenshot(`${SHOT}${kind}-${width}.png`);
    expectCoversWindow(before, after, width);
    await app.press(`id:close-${kind}`);
    await app.waitFor(`id:panel-${kind}`, { state: "gone", timeout: 5000 });
  }, 120_000);
}

async function session(sessionId: string) {
  const app = await open(FIXTURES, { storage: { [ROUTE]: JSON.stringify({ kind: "session", sessionId, hostId: "local" }) } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30000 });
  await app.waitFor("id:message-input", { timeout: 30000 });
  await app.wait(1500);
  return app;
}

/** Opens a sheet with `open` and checks the frame it draws against `before`, the screen as it was (taken now by default). */
async function sheetCoversWindow(app: App, frame: string, open: () => Promise<void>, before?: Uint8Array) {
  const width = Math.round(app.layout("id:app-shell")!.width);
  const base = before ?? (await app.screenshot(`${SHOT}${frame}-${width}-before.png`));
  await open();
  await app.wait(900);
  expectCoversWindow(base, await app.screenshot(`${SHOT}${frame}-${width}.png`), width);
}

test("android: the attach sheet covers the window", async () => {
  using app = await session("ses_fx_idle");
  await sheetCoversWindow(app, "attach", async () => {
    await app.press("id:message-input-attach-button");
    await app.waitFor("id:message-input-attachment-menu");
  });
}, 120_000);

test("android: the model sheet covers the window and rests at 72 %", async () => {
  using app = await session("ses_fx_idle");
  const width = Math.round(app.layout("id:app-shell")!.width);
  const before = await app.screenshot(`${SHOT}model-${width}-before.png`);
  const beforePixels = readPng(before);
  await app.press("id:combined-model-selector");
  await app.waitFor("id:agent-settings-bottom-sheet");
  await app.wait(900);
  const after = await app.screenshot(`${SHOT}model-${width}.png`);
  const afterPixels = readPng(after);
  expectCoversWindow(before, after, width);
  // Its narrowest detent is 72 % of the window (the frame fills the panel, 90 %, and the panel rests lower).
  const { top, height } = sheetTopDp(beforePixels, afterPixels, width);
  console.log(`model sheet top ${top.toFixed(1)} dp of ${height.toFixed(1)} dp`);
  expect(Math.abs(top - (height - Math.round(height * 0.72))) < 3).toBe(true);
}, 120_000);

test("android: the subagents sheet and the child's side panel cover the window", async () => {
  using app = await session("ses_fx_parent");
  await app.waitFor("id:subagents-track-header");
  const before = await app.screenshot(`${SHOT}subagents-${Math.round(app.layout("id:app-shell")!.width)}-before.png`);
  await sheetCoversWindow(
    app,
    "subagents",
    async () => {
      await app.press("id:subagents-track-header");
      await app.waitFor("id:subagents-track-row-ses_fx_child_running");
    },
    before,
  );
  await sheetCoversWindow(
    app,
    "side-panel",
    async () => {
      await app.press("id:subagents-track-row-ses_fx_child_running");
      await app.waitFor("id:side-panel-sheet");
    },
    before,
  );
}, 150_000);

test("android: after a draft, the drawer and the keyboard, the attach and model sheets still cover the window", async () => {
  using app = await session("ses_fx_idle");
  await app.type("id:message-input", "a draft that raises the keyboard");
  await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-close");
  await app.press("id:sidebar-close");
  await app.wait(1200);
  await sheetCoversWindow(app, "used-attach", async () => {
    await app.press("id:message-input-attach-button");
    await app.waitFor("id:message-input-attachment-menu");
  });
  await app.back();
  await app.waitFor("id:message-input-attachment-menu", { state: "gone", timeout: 5000 });
  await app.wait(700);
  await sheetCoversWindow(app, "used-model", async () => {
    await app.press("id:combined-model-selector");
    await app.waitFor("id:agent-settings-bottom-sheet");
  });
}, 150_000);
