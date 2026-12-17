// Popup behaviors checked on a real macOS window (a real pointer rests where the last press left it):
//   nsh test --target macos src/ui/gallery/Gallery.macos.test.tsx
// They hold headless too, so the file also runs without --target.
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../testing/warm-up";

await warmUp("./entry.tsx", { platform: "macos", width: 1200, height: 800 });

async function openGallery(page: string): Promise<App> {
  const app = await open("./entry.tsx", { clock: {}, platform: "macos", width: 1200, height: 800 });
  await app.waitFor("id:page-typography");
  await app.press(`id:nav-${page}`);
  await app.waitFor(`id:page-${page}`);
  return app;
}

/**
 * Opens the popup, brings the pointer back onto its trigger (where a tooltip would show again over the
 * open popup and take the first Escape), then expects one Escape to close it.
 */
async function escapeClosesWithPointerOnTrigger(app: App, trigger: string, content: string, tooltip: string) {
  await app.press(trigger);
  await app.waitFor(content);
  await app.hover("id:tip-last");
  await app.wait(100);
  await app.hover(trigger);
  await app.wait(600);
  expect(app.shows(`text:${tooltip}`)).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(content), { timeout: 1500 });
  // Closed, the trigger's tooltip is back.
  await app.hover("id:tip-last");
  await app.wait(100);
  await app.hover(trigger);
  await app.waitFor(`text:${tooltip}`);
  await app.hover("id:tip-last");
  await app.wait(200);
}

test("one Escape closes a menu, popover, select or combobox while the pointer rests on its trigger", async () => {
  const app = await openGallery("picker-kit");
  await escapeClosesWithPointerOnTrigger(app, "id:tip-menu-trigger", "id:tip-menu-rename", "More actions");
  await escapeClosesWithPointerOnTrigger(app, "id:tip-popover-trigger", "id:tip-popover-content", "Show details");
  await escapeClosesWithPointerOnTrigger(app, "id:tip-select-trigger", "id:tip-select-opus", "Choose model");
  await escapeClosesWithPointerOnTrigger(app, "id:branch-trigger", "id:branch-search", "Switch folder branch");
});
