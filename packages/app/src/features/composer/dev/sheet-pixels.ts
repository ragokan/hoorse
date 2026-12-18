// Where a sheet's backdrop starts and ends in a screenshot. `app.layout` reports a sheet's bounds where layout placed
// them, not where the sheet is drawn, so the sheet-root tests read the drawn pixels: they decode one row of the PNG
// `app.screenshot` returns (an 8-bit RGB or RGBA, non-interlaced one, as NSH writes) and compare it with the same
// row before the sheet opened.

import { pngSize, readPng } from "../../timeline/dev/png";

/** The brightness (0-255) of every pixel in row `y` of a PNG, decoding only the rows down to it. */
function rowLuma(png: Uint8Array, y: number): number[] {
  const { width, height } = pngSize(png);
  if (y >= height) throw new Error(`row ${y} is outside the ${height}-row screenshot`);
  const { channels, data } = readPng(png, { width, height: y + 1 });
  const start = y * width * channels;
  const luma: number[] = [];
  for (let x = 0; x < width; x++) luma.push((data[start + x * channels]! + data[start + x * channels + 1]! + data[start + x * channels + 2]!) / 3);
  return luma;
}

/**
 * Where the backdrop that came with `after` (a screenshot with the sheet open) starts and ends on the row `rowDp`
 * points down a window `widthDp` wide, in dp: the first and last pixel that is darker by a fifth or more than it
 * was in `before` (the same screen without it; black stays black). Null when no pixel of the row dimmed. A sheet
 * that covers the window dims from 0 to the window's width.
 */
export function backdropSpan(before: Uint8Array, after: Uint8Array, rowDp: number, widthDp: number): { left: number; right: number } | null {
  const scale = pngSize(before).width / widthDp;
  const y = Math.round(rowDp * scale);
  const a = rowLuma(before, y);
  const b = rowLuma(after, y);
  let left = -1;
  let right = -1;
  for (let x = 0; x < a.length; x++) {
    if (a[x]! >= 12 && b[x]! <= a[x]! * 0.8) {
      if (left < 0) left = x;
      right = x;
    }
  }
  return left < 0 ? null : { left: Math.round((left / scale) * 10) / 10, right: Math.round(((right + 1) / scale) * 10) / 10 };
}
