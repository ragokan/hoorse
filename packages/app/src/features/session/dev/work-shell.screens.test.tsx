// Frames for the Work card shell (INTERFACES §9.1, §9.5, §9.7, §9.8): the Mac column at
// 1280 x 720 beside a 220 pt sidebar, the default 1200 x 800 popover trigger (Work button with the
// count, then the popover open), the side panel open on the Work tab, the popover at 940 x 640, and
// the phone's three screens at 390 x 844 (header with the toggle count, Agent actions with Work, and
// the side panel sheet on the Work tab). Saved to artifacts/work-card/h4/.
//   nsh test --target macos src/features/session/dev/work-shell.screens.test.tsx   (the Mac frames)
//   nsh test --target web --browser <chrome-headless-shell> src/features/session/dev/work-shell.screens.test.tsx   (all frames, phones included)
import { type App, expect, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { createShot } from "../../../testing/screenshot";
import { WORK_ROUTE_KEY } from "./WorkEntry";

const ENTRY = "./WorkEntry.tsx";
const MAC_1200 = { platform: "macos" as const, width: 1200, height: 800 };
const MAC_1280 = { platform: "macos" as const, width: 1280, height: 720 };
const MAC_940 = { platform: "macos" as const, width: 940, height: 640 };
const PHONE = { platform: "macos" as const, width: 390, height: 844 };
const SIDEBAR_220 = { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 220 }) };
const CARD = { [WORK_ROUTE_KEY]: WORK_IDS.card };
const shot = createShot(500, (name: string) => `artifacts/work-card/h4/${name}.png`);

/** The Mac window's saved placement, so the real AppKit window opens at the frame's size (ignored in the browser). */
const windowAt = (width: number, height: number) => ({
  "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width, height } } }),
});
/** The platform the entry runs on ("macos" for the AppKit window, "web" for headless Chrome). */
const platformOf = (app: App) => app.storage()["harness.platform"] ?? "headless";

async function openWork(options: Parameters<typeof open>[1], size?: { width: number; height: number }): Promise<App> {
  const app = await open(ENTRY, { colorScheme: "dark", ...options });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  // A real Mac window opens at its default 1200 x 800 (the storage placement is ignored there):
  // resize it to the frame's viewport.
  if (size && platformOf(app) === "macos") await app.setViewport(size.width, size.height);
  return app;
}

test("Mac column: 1280 x 720 with the sidebar open, Work button pressed and no count", async () => {
  using app = await openWork({ ...MAC_1280, storage: { ...CARD, ...SIDEBAR_220, ...windowAt(1280, 720) } }, MAC_1280);
  await app.waitFor("id:work-column >> id:work-card");
  await app.waitFor("id:work-card >> text:Repositories");
  expect(app.shows("id:header-work-button")).toBe(true);
  expect(app.shows("id:header-work-badge")).toBe(false);
  await shot(app, "01-mac-column-1280x720");
}, 120_000);

test("1200 pt default: the Work button with its count, then the popover open", async () => {
  using app = await openWork({ ...MAC_1200, storage: { ...CARD, ...windowAt(1200, 800) } }, MAC_1200);
  await app.waitFor("id:header-work-button");
  await app.waitFor("id:header-work-badge >> text:2");
  await shot(app, "02-work-button-count-1200x800");
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover >> id:work-card");
  await app.waitFor("id:work-popover >> text:Repositories");
  // Move the pointer off the button and the card so the frame is at rest (no tooltip, no hovered row).
  await app.hover("id:workspace-header-title");
  await shot(app, "03-popover-open-1200x800");
}, 120_000);

test("side panel open on the Work tab: Files, Work 2, then the card sections", async () => {
  using app = await openWork({ ...MAC_1280, storage: { ...CARD, ...SIDEBAR_220, ...windowAt(1280, 720) } }, MAC_1280);
  await app.waitFor("id:work-column");
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-tab-work");
  await app.press("id:side-panel-tab-work");
  await app.waitFor("id:side-panel-body >> id:work-card");
  await app.waitFor("id:side-panel-body >> text:Repositories");
  expect(app.shows("id:side-panel-tab-work >> id:side-panel-work-count >> text:2")).toBe(true);
  await app.hover("id:workspace-header-title");
  await shot(app, "04-side-panel-work-tab-1280x720");
}, 120_000);

test("popover at 940 x 640", async () => {
  using app = await openWork({ ...MAC_940, storage: { ...CARD, ...windowAt(940, 640) } }, MAC_940);
  await app.waitFor("id:header-work-button");
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover >> id:work-card");
  await app.waitFor("id:work-popover >> text:Repositories");
  await app.hover("id:workspace-header-title");
  await shot(app, "05-popover-940x640");
}, 120_000);

test("phone 390 x 844: header toggle count, Agent actions Work item, side panel sheet on the Work tab", async () => {
  using app = await openWork({ ...PHONE, storage: CARD });
  // A Mac window is never 390 pt wide (its minimum is 600): the phone frames are drawn in headless Chrome.
  if (platformOf(app) === "macos") return;
  await app.waitFor("id:session-header >> id:compact-header");
  await app.waitFor("id:side-panel-toggle-badge >> text:2");
  await app.waitFor("id:composer-work-pill");
  await shot(app, "06-phone-header-390x844");
  // The Work pill opens the sheet on Work, as the Agent actions menu's item does; then back to the menu frames.
  await app.press("id:composer-work-pill");
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  await app.waitFor("id:side-panel-sheet >> text:Repositories");
  await app.press("id:side-panel-sheet-close");
  await app.waitUntil(() => !app.shows("id:side-panel-sheet"));
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-menu");
  await app.waitFor("id:workspace-header-work >> text:2 need you");
  await shot(app, "07-phone-menu-390x844");
  await app.press("id:workspace-header-work");
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  await app.waitFor("id:side-panel-sheet >> text:Repositories");
  await shot(app, "08-phone-sheet-work-390x844");
}, 120_000);
