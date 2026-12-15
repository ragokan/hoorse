// The Usage modal on the Android emulator: the OpenDesign card's Refresh button at 44 pt on a real phone.
// Screenshots go to artifacts/mobile/android/*.png (device-test.sh makes that folder):
//   cd packages/app && scripts/device-test.sh android src/features/usage/dev/modal.device.test.tsx
import { expect, open, test } from "nsh/test";
import { readPng } from "../../timeline/dev/png";

const ENTRY = "./Entry.tsx";
const DRAG_ENTRY = "./SheetDragEntry.tsx";
const DIR = "artifacts/mobile/android";
/** 44 pt, to half a point: the device's pixels round a frame (44.19 pt on the emulator). */
const touch44 = (width?: number) => Math.abs((width ?? 0) - 44) < 0.5;

test("the Usage modal has a 44 pt OpenDesign refresh button on Android", async () => {
  const app = await open(ENTRY, {
    platform: "android",
    storage: {
      "@hoorse:dev/usage-open": "modal",
      "@hoorse:dev/usage-opencode": "go",
      "@hoorse:dev/usage-opendesign": "quota",
      "@hoorse:dev/usage-azure": "reports",
    },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await app.waitFor("id:usage-modal", { timeout: 15_000 });
  await app.waitFor("id:usage-opendesign-refresh");
  expect(touch44(app.layout("id:usage-opendesign-refresh")?.width)).toBe(true);
  await app.screenshot(`${DIR}/modal.png`);
  app.dispose();
});

/** Consecutive rows of the sheet's empty surface (surface0, RGB 30 30 30) at the bottom of the drawn frame. */
function bottomGapPx(png: Uint8Array): number {
  const { width, height, channels, data } = readPng(png);
  const isSurface = (at: number) =>
    Math.abs(data[at]! - 30) <= 2 && Math.abs(data[at + 1]! - 30) <= 2 && Math.abs(data[at + 2]! - 30) <= 2;
  let gap = 0;
  for (let y = height - 1; y >= 0; y--) {
    let blank = true;
    for (let x = Math.floor(width * 0.1); x < Math.floor(width * 0.9); x += 8) {
      if (!isSurface((y * width + x) * channels)) {
        blank = false;
        break;
      }
    }
    if (!blank) break;
    gap++;
  }
  return gap;
}

test("a dragged bottom sheet fills to its bottom in every frame, without JS layout churn", async () => {
  const app = await open(DRAG_ENTRY, { platform: "android" });
  await app.waitFor("id:probe-row-0", { timeout: 15_000 });
  await app.wait(900);
  const layoutsOf = () => Number((app.texts().find((t) => t.startsWith("layouts:")) ?? "layouts:-1").slice(8));
  const baseLayouts = layoutsOf();
  const frames: Array<{ name: string; gap: number; height: number }> = [];
  const capture = async (name: string) => {
    const png = await app.screenshot(`${DIR}/sheet-drag-${name}.png`);
    frames.push({ name, gap: bottomGapPx(png), height: app.layout("id:probe-sheet")!.height });
  };
  await capture("rest");
  // A small upward drag that springs back to 65 %.
  await app.dragAndHold("label:Bottom sheet handle", { x: 0, y: -100 }, { hold: 0 });
  await app.wait(100);
  await capture("small-up-mid");
  await app.drop();
  await app.wait(900);
  await capture("small-up-after");
  // Up to 90 %.
  await app.dragAndHold("label:Bottom sheet handle", { x: 0, y: -200 }, { hold: 0 });
  await app.wait(100);
  await capture("up-mid");
  await app.drop();
  await app.wait(900);
  await capture("up-after");
  // Down from 90 % back to 65 %.
  await app.dragAndHold("label:Bottom sheet handle", { x: 0, y: 120 }, { hold: 0 });
  await app.wait(100);
  await capture("down-mid");
  await app.drop();
  await app.wait(900);
  await capture("down-after");
  for (const frame of frames) console.log(`sheet-drag ${frame.name}: gap ${frame.gap}px, frame ${frame.height.toFixed(1)} pt`);
  // The content reaches the sheet's bottom edge in every frame (no empty surface band under it).
  expect(frames.every((frame) => frame.gap <= 1)).toBe(true);
  // The frame is sized once to the panel (as tall as the largest detent): its height does not change on a drag or release.
  const heights = frames.map((frame) => frame.height);
  expect(Math.max(...heights) - Math.min(...heights) < 0.5).toBe(true);
  // And no JS/layout pass runs on the sheet's frame during the drags or releases.
  expect(layoutsOf() - baseLayouts).toBe(0);
  app.dispose();
}, 120_000);
