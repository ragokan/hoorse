// SegmentedControl is a `ToggleGroup` of `Toggle`s (nsh/base): one Tab stop per control, arrow keys between its
// segments (skipping disabled ones), Space presses; a segment is a toggle button, pressed when selected.
import { expect, open, test } from "nsh/test";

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
