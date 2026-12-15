// The compact combobox picker sheet on Android: its footer sits at the visible bottom with an opaque surface, and
// the 60 % rest still scrolls to its last row (the panel is as tall as the 90 % detent; the hidden bottom is padded).
//   scripts/device-test.sh android src/ui/controls/dev/combobox-sheet.device.test.tsx
import { expect, open, test } from "nsh/test";
import { readPng } from "../../../features/timeline/dev/png";

const ENTRY = "./ComboboxSheetEntry.tsx";
const DIR = "artifacts/mobile/android";
/** The sheet surface0 colour (RGB 30 30 30) and the last row's marker (#ff00ff). */
const isSurface0 = (r: number, g: number, b: number) => Math.abs(r - 30) <= 3 && Math.abs(g - 30) <= 3 && Math.abs(b - 30) <= 3;
const isMagenta = (r: number, g: number, b: number) => r > 200 && g < 90 && b > 200;
/** Counts magenta marker pixels in the visible content region (below the sheet top, above the footer); every
 * third pixel in a row and every third row, so the scan stays well inside the device host's 2 s JS call budget. */
function magenta(pixels: ReturnType<typeof readPng>, footerBandTopDp: number, pxPerDp: number): number {
  let count = 0;
  for (let y = Math.floor(pixels.height * 0.2); y < Math.floor(footerBandTopDp * pxPerDp); y += 3) {
    for (let x = 0; x < pixels.width; x += 3) {
      const at = (y * pixels.width + x) * pixels.channels;
      if (isMagenta(pixels.data[at]!, pixels.data[at + 1]!, pixels.data[at + 2]!)) count++;
    }
  }
  return count;
}

test("the compact combobox picker's footer is opaque at the visible bottom and its last row is reachable at 60 %", async () => {
  const app = await open(ENTRY, { platform: "android" });
  await app.waitFor("id:probe-option-0", { timeout: 15_000 });
  await app.waitFor("id:probe-footer");
  await app.wait(900);
  // Parse the entry's insets text ("<w>x<h>/<safeBottom>") without a regex (the device engine's regex test was
  // unreliable on the 411 dp text).
  const insets =
    app.texts().find((t) => {
      const parts = t.split("/");
      if (parts.length !== 2) return false;
      const dims = parts[0]!.split("x");
      return dims.length === 2 && dims.every((n) => n !== "" && Number.isFinite(Number(n))) && parts[1] !== "" && Number.isFinite(Number(parts[1]));
    }) ?? "0x0/0";
  const [size, safeText] = insets.split("/");
  const win = Number(size!.split("x")[1]);
  const safeBottom = Number(safeText);
  const box = app.layout("id:probe-root")!;
  const shot = await app.screenshot(`${DIR}/combobox-sheet.png`);
  const pixels = readPng(shot);
  const pxPerDp = pixels.width / box.width;
  const heightDp = pixels.height / pxPerDp;

  // The sheet rests at 60 %: its top is at 40 % of the window.
  const centerX = Math.floor(pixels.width / 2);
  const lumaAt = (x: number, y: number) => {
    const at = (y * pixels.width + x) * pixels.channels;
    return (pixels.data[at]! + pixels.data[at + 1]! + pixels.data[at + 2]!) / 3;
  };
  let sheetTop = -1;
  for (let y = Math.floor(heightDp * 0.2 * pxPerDp); y < pixels.height; y++) {
    if (lumaAt(centerX, y) >= 24) {
      sheetTop = y;
      break;
    }
  }
  expect(sheetTop >= 0).toBe(true);
  console.log(`combobox picker sheet top ${(sheetTop / pxPerDp).toFixed(1)} dp of ${heightDp.toFixed(1)} dp (safe bottom ${safeBottom}, win ${win})`);
  expect(Math.abs(sheetTop / pxPerDp - heightDp * 0.4) < 3).toBe(true);

  // The footer band at the bottom (44 dp above the safe inset, after its 1 dp top border) is opaque surface0 across
  // the width left of its right-aligned label: content rows behind the translated footer never show through.
  const footerTop = heightDp - safeBottom - 44 + 4;
  const footerBottom = heightDp - safeBottom - 4;
  let ink = 0;
  let opaque = true;
  for (let yDp = footerTop; yDp <= footerBottom; yDp += 1) {
    const y = Math.round(yDp * pxPerDp);
    for (let x = Math.floor(pixels.width * 0.08); x < Math.floor(pixels.width * 0.62); x += 2) {
      const at = (y * pixels.width + x) * pixels.channels;
      const [r, g, b] = [pixels.data[at]!, pixels.data[at + 1]!, pixels.data[at + 2]!];
      if (!isSurface0(r, g, b)) opaque = false;
    }
    for (let x = Math.floor(pixels.width * 0.7); x < Math.floor(pixels.width * 0.97); x += 2) {
      if (lumaAt(x, y) > 100) ink++;
    }
  }
  expect(opaque).toBe(true);
  expect(ink).toBeGreaterThan(50);

  // Scroll the rows to their end: the last row (its magenta marker) comes into view above the footer, and the sheet
  // stays at its 60 % rest.
  expect(magenta(pixels, heightDp - safeBottom - 44, pxPerDp)).toBe(0);
  await app.host.send("probe:scroll-end", {});
  await app.wait(400);
  const afterBytes = await app.screenshot(`${DIR}/combobox-sheet-last.png`);
  const after = readPng(afterBytes);
  const topAfter = (() => {
    for (let y = Math.floor(heightDp * 0.2 * pxPerDp); y < after.height; y++) {
      const at = (y * after.width + Math.floor(after.width / 2)) * after.channels;
      if ((after.data[at]! + after.data[at + 1]! + after.data[at + 2]!) / 3 >= 24) return y;
    }
    return -1;
  })();
  expect(Math.abs(topAfter / pxPerDp - heightDp * 0.4) < 3).toBe(true);
  const marker = magenta(after, heightDp - safeBottom - 44, pxPerDp);
  console.log(`combobox picker magenta marker pixels above footer after scroll-end: ${marker}`);
  expect(marker > 50).toBe(true);
  app.dispose();
}, 120_000);
