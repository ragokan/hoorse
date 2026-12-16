// The Mac's 28 pt press floor, added to small icon buttons invisibly (frames and glyphs stay as they
// are). The headless press delivers to the named view wherever the point falls (files/README.md), so the
// resolved hitSlop values are checked here, and the visible frames are pinned in the feature suites.
import { expect, test } from "nsh/test";
import {
  ICON_BUTTON_GLYPH_SIZE,
  ICON_BUTTON_GLYPH_SIZING,
  resolveIconButtonGapHitSlop,
  resolveIconButtonHitSlop,
} from "./icon-button";
import { ICON_BUTTON_SIZING, OVERLAY_TOOLBAR_GAPS, OVERLAY_TOOLBAR_INSET } from "../mobile/sizing";
import { rowActionHitSlop as historyRowActionHitSlop } from "../../features/history/ui/rows";
import { findButtonHitSlop } from "../../features/timeline/find/chat-find-widget";
import { fileToolbarButtonHitSlop } from "../../features/files/components/text-file";
import { explorerToolbarHitSlop } from "../../features/files/components/FileExplorerPane";
import { showMoreHitSlop } from "../../features/timeline/rows/messages";

test("IconButton hitSlop: a small pointer frame grows 4 pt a side to 28; touch, large, overlay and a caller's own value stay", () => {
  expect(resolveIconButtonHitSlop("pointer", "small")).toBe(4);
  expect(resolveIconButtonHitSlop("pointer", "large")).toBeUndefined();
  expect(resolveIconButtonHitSlop("pointer", "overlay")).toBeUndefined();
  expect(resolveIconButtonHitSlop("touch", "small")).toBeUndefined();
  expect(resolveIconButtonHitSlop("touch", "large")).toBeUndefined();
  expect(resolveIconButtonHitSlop("touch", "overlay")).toBeUndefined();
  expect(resolveIconButtonHitSlop("pointer", "small", 8)).toBe(8);
  expect(resolveIconButtonHitSlop("touch", "small", 8)).toBe(8);
  const capped = { top: 4, bottom: 4, left: 2, right: 2 };
  expect(resolveIconButtonHitSlop("pointer", "small", capped)).toEqual(capped);
  expect(resolveIconButtonHitSlop("pointer", "small", 0)).toBe(0);
});

test("IconButton frames and glyphs: small 20 / 14 pointer, large 28 / 16 pointer, overlay 40 / 22 pointer and its 12 gap, 16 inset; touch stays 44 / 20", () => {
  expect(ICON_BUTTON_SIZING).toEqual({
    large: { touch: 44, pointer: 28 },
    small: { touch: 44, pointer: 20 },
    overlay: { touch: 44, pointer: 40 },
  });
  expect(ICON_BUTTON_GLYPH_SIZE).toEqual({ large: 16, small: 14, overlay: 22 });
  expect(ICON_BUTTON_GLYPH_SIZING).toEqual({
    large: { touch: 20, pointer: 16 },
    small: { touch: 20, pointer: 14 },
    overlay: { touch: 20, pointer: 22 },
  });
  expect(OVERLAY_TOOLBAR_GAPS).toEqual({ touch: 4, pointer: 12 });
  expect(OVERLAY_TOOLBAR_INSET).toEqual({ touch: 8, pointer: 16 });
});

test("neighbours capped at half their gap: horizontal slop never overlaps; vertical keeps the 28 pt floor; touch stays none", () => {
  expect([historyRowActionHitSlop, findButtonHitSlop, fileToolbarButtonHitSlop].map((resolve) => resolve("pointer"))).toEqual([
    { top: 4, bottom: 4, left: 4, right: 4 },
    { top: 4, bottom: 4, left: 2, right: 2 },
    { top: 4, bottom: 4, left: 2, right: 2 },
  ]);
  // History row actions sit 8 pt apart on a pointer: 4 pt each side brings the 20 pt frame to 28 wide.
  const slop = historyRowActionHitSlop("pointer")!;
  expect(ICON_BUTTON_SIZING.small.pointer + (slop.left ?? 0) + (slop.right ?? 0)).toBeGreaterThanOrEqual(28);
  for (const resolve of [historyRowActionHitSlop, findButtonHitSlop, fileToolbarButtonHitSlop]) {
    expect(resolve("touch")).toBeUndefined();
  }
  // 4 pt gap, 2 pt each side: the two press areas meet at the middle and do not cross.
  expect(resolveIconButtonGapHitSlop(4, "pointer")).toEqual({ top: 4, bottom: 4, left: 2, right: 2 });
  expect(resolveIconButtonGapHitSlop(2, "pointer")).toEqual({ top: 4, bottom: 4, left: 1, right: 1 });
  expect(resolveIconButtonGapHitSlop(8, "pointer")).toEqual({ top: 4, bottom: 4, left: 4, right: 4 });
  expect(resolveIconButtonGapHitSlop(4, "touch")).toBeUndefined();
});

test("the Files explorer pair takes 8 pt only outward, keeping each 28 wide and 36 tall without meeting in the 1 pt gap", () => {
  const left = explorerToolbarHitSlop("left");
  const right = explorerToolbarHitSlop("right");
  expect(left).toEqual({ top: 8, bottom: 8, left: 8, right: 0 });
  expect(right).toEqual({ top: 8, bottom: 8, left: 0, right: 8 });
  expect(right.left + left.right).toBeLessThan(1);
  // 20 + 8 horizontal = 28, 20 + 8 + 8 vertical = 36 on the Mac's pointer frame.
  expect(20 + left.left + left.right).toBeGreaterThanOrEqual(28);
  expect(20 + right.left + right.right).toBeGreaterThanOrEqual(28);
  expect(20 + left.top + left.bottom).toBeGreaterThanOrEqual(28);
});

test("Show more reaches 28 by its bottom slop on the Mac and 44 on touch, never upward over the text above", () => {
  expect(showMoreHitSlop(16, false)).toEqual({ bottom: 12 });
  expect(showMoreHitSlop(18, true)).toEqual({ bottom: 26 });
  // The type scale's line heights: compact 13 pt -> 18, touch base 15 pt -> 21 (lineHeightOf's UI ratio).
  expect(showMoreHitSlop(18, false)).toEqual({ bottom: 10 });
  expect(showMoreHitSlop(21, true)).toEqual({ bottom: 23 });
  expect(showMoreHitSlop(0, false)).toBeUndefined();
  expect(showMoreHitSlop(28, false)).toBeUndefined();
  expect(showMoreHitSlop(44, true)).toBeUndefined();
  // The gap to the next message is 38 pt; every slop above stays clear of it.
  for (const slop of [12, 26, 10, 23]) expect(38 - slop).toBeGreaterThan(0);
});
