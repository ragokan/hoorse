// SegmentedControl is a `ToggleGroup` of `Toggle`s (nsh/base): one Tab stop per control, arrow keys between its
// segments (skipping disabled ones), Space presses; a segment is a toggle button, pressed when selected.
import { expect, open, test } from "nsh/test";
import { type SegmentedSize, segmentHitSlop } from "../segmented";

const WINDOW = { platform: "macos" as const, width: 900, height: 700 };

test("one Tab stop per control, arrows move between segments and skip disabled ones, Space picks", async () => {
  const app = await open("./OverlaysEntry.tsx", WINDOW);
  await app.waitFor("text:build list grid list build list");
  // The dialog and panel buttons, then the first control's selected segment.
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("right");
  await app.keyboard.press("space");
  await app.waitFor("text:plan list grid list build list");
  // Tab leaves the whole control (not the next segment) for the next control, at its selected segment.
  await app.keyboard.press("tab");
  await app.keyboard.press("right");
  await app.keyboard.press("space");
  await app.waitFor("text:plan grid grid list build list");
  // The disabled "Plan" in the fifth control is skipped.
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("right");
  await app.keyboard.press("space");
  await app.waitFor("text:plan grid grid list ask list");
  app.dispose();
});

test("a segment is a toggle button: pressed when selected, disabled ones take no presses", async () => {
  const app = await open("./OverlaysEntry.tsx", WINDOW);
  await app.waitFor("id:seg-md");
  expect(app.accessibility("id:md-build")).toMatchObject({ role: "button", pressed: "true" });
  expect(app.accessibility("id:md-plan")).toMatchObject({ role: "button", pressed: "false" });
  expect(app.accessibility("id:off-plan")?.disabled).toBe(true);
  expect(app.accessibility("id:seg-md")?.role).toBe("toolbar");
  await app.press("id:md-ask");
  await app.waitFor("text:ask list grid list build list");
  expect(app.accessibility("id:md-ask")?.pressed).toBe("true");
  expect(app.accessibility("id:md-build")?.pressed).toBe("false");
  await app.press("id:off-ask");
  await app.waitFor("text:ask list grid list ask list");
  app.dispose();
});

// Press areas: a segment's frame (its pill, as drawn) plus its hit slop reaches 44 pt on touch and 28 pt on the pointer.
const FRAME: Record<SegmentedSize, number> = { xs: 26, sm: 28, md: 38 };
const SEGMENTS: { size: SegmentedSize; ids: string[] }[] = [
  { size: "md", ids: ["md-build", "md-plan", "md-ask"] },
  { size: "md", ids: ["off-build", "off-plan", "off-ask"] },
  { size: "sm", ids: ["sm-list", "sm-grid", "sm-table"] },
  { size: "xs", ids: ["xs-list", "xs-grid", "xs-table"] },
  { size: "sm", ids: ["icons-list", "icons-grid"] },
  { size: "sm", ids: ["wrap-list", "wrap-grid", "wrap-table"] },
];

test("segment hit slop: the vertical sides reach the press floor on touch (44) and the pointer (28), nothing else", () => {
  expect(segmentHitSlop("md", "touch")).toEqual({ top: 3, bottom: 3 });
  expect(segmentHitSlop("sm", "touch")).toEqual({ top: 8, bottom: 8 });
  expect(segmentHitSlop("xs", "touch")).toEqual({ top: 9, bottom: 9 });
  expect(segmentHitSlop("md", "pointer")).toEqual({ top: 0, bottom: 0 });
  expect(segmentHitSlop("sm", "pointer")).toEqual({ top: 0, bottom: 0 });
  expect(segmentHitSlop("xs", "pointer")).toEqual({ top: 1, bottom: 1 });
});

const TOUCH = { platform: "ios" as const };
for (const [sizing, window, floor] of [
  ["touch", TOUCH, 44],
  ["pointer", WINDOW, 28],
] as const) {
  test(`every segment's press area reaches ${floor} pt on ${sizing} sizing, with its pill frame unchanged`, async () => {
    const app = await open("./OverlaysEntry.tsx", window);
    await app.waitFor("id:seg-md");
    for (const { size, ids } of SEGMENTS) {
      for (const id of ids) {
        const height = app.layout(`id:${id}`)?.height ?? 0;
        const slop = segmentHitSlop(size, sizing);
        expect({ id, height }).toEqual({ id, height: FRAME[size] });
        const press = height + (slop.top ?? 0) + (slop.bottom ?? 0);
        expect({ id, reaches: press >= floor }).toEqual({ id, reaches: true });
      }
    }
    app.dispose();
  });
}
