// Frames for the Work card's kept state across a refresh: an unfolded link and a hidden column at 1280 x 720
// (the Mac window), and an unfolded link in the phone sheet at 390 x 844 (headless Chrome). A refresh is a new app
// over the storage the first one wrote. Saved to artifacts/work-card-state/.
//   nsh test --target macos src/features/session/dev/work-card-state.screens.test.tsx   (the Mac frames)
//   nsh test --target web --browser <chrome-headless-shell> src/features/session/dev/work-card-state.screens.test.tsx   (the phone frames)
import { type App, expect, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { createShot } from "../../../testing/screenshot";
import { WORK_ROUTE_KEY } from "./WorkEntry";

const LABEL = "after";
const LINK = "rendair/rendair#680";
const MAC_1280 = { platform: "macos" as const, width: 1280, height: 720 };
const PHONE = { platform: "macos" as const, width: 390, height: 844 };
const SIDEBAR_220 = { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 220 }) };
const shot = createShot(500, (name: string) => `artifacts/work-card-state/${LABEL}-${name}.png`);
const windowAt = (width: number, height: number) => ({
  "nsh.window:main": JSON.stringify({ mode: "normal", bounds: { origin: { x: 0, y: 0 }, size: { width, height } } }),
});
const platformOf = (app: App) => app.storage()["harness.platform"] ?? "headless";
/** What the Work card kept: its own keys, which a refresh finds again. */
const kept = (app: App) => Object.fromEntries(Object.entries(app.storage()).filter(([key]) => key.startsWith("@hoorse:work-card/")));

async function openWork(options: Parameters<typeof open>[1], size: { width: number; height: number }): Promise<App> {
  const app = await open("./WorkEntry.tsx", { colorScheme: "dark", ...options });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  if (platformOf(app) === "macos") await app.setViewport(size.width, size.height);
  return app;
}
const desktop = (saved: Record<string, string> = {}) =>
  openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220, ...windowAt(1280, 720), ...saved } }, MAC_1280);

test("desktop: an unfolded link and a hidden column across a refresh", async () => {
  let saved: Record<string, string> = {};
  {
    using app = await desktop();
    await app.waitFor("id:work-card >> text:Repositories");
    await app.press("id:work-link-" + LINK);
    await app.waitFor("id:work-link-details-" + LINK);
    await app.hover("id:workspace-header-title");
    await shot(app, "desktop-01-link-unfolded");
    await app.wait(400);
    saved = kept(app);
  }
  {
    using app = await desktop(saved);
    await app.waitFor("id:work-card >> text:Repositories");
    await app.hover("id:workspace-header-title");
    await shot(app, "desktop-02-after-refresh");
    await app.press("id:header-work-button");
    await app.waitUntil(() => app.count("id:work-column") === 0);
    await app.hover("id:workspace-header-title");
    await shot(app, "desktop-03-column-hidden");
    await app.wait(400);
    saved = kept(app);
  }
  using app = await desktop(saved);
  await app.waitFor("id:header-work-button");
  await app.wait(1000);
  expect(app.count("id:work-column")).toBe(0);
  await app.hover("id:workspace-header-title");
  await shot(app, "desktop-04-hidden-after-refresh");
}, 180_000);

test("desktop: hiding the column in one session leaves another session with no saved choice showing it", async () => {
  let saved: Record<string, string> = {};
  {
    using app = await desktop();
    await app.waitFor("id:work-column >> id:work-card");
    await app.press("id:header-work-button");
    await app.waitUntil(() => app.count("id:work-column") === 0);
    await app.hover("id:workspace-header-title");
    await shot(app, "desktop-05-session-a-hidden");
    await app.wait(400);
    saved = kept(app);
  }
  using other = await openWork(
    { ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.noGh, ...SIDEBAR_220, ...windowAt(1280, 720), ...saved } },
    MAC_1280,
  );
  await other.waitFor("id:header-work-button");
  await other.wait(1000);
  await other.hover("id:workspace-header-title");
  await shot(other, "desktop-06-session-b-after-hide");
  expect(other.count("id:work-column")).toBe(1);
}, 180_000);

async function openSheet(app: App) {
  await app.waitFor("id:session-header >> id:compact-header");
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-work");
  await app.press("id:workspace-header-work");
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  await app.waitFor("id:side-panel-sheet >> text:Repositories");
}

test("phone 390 x 844: an unfolded link in the sheet across a refresh", async () => {
  let saved: Record<string, string> = {};
  {
    using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } }, PHONE);
    if (platformOf(app) === "macos") return;
    await openSheet(app);
    await app.press("id:work-link-" + LINK);
    await app.waitFor("id:work-link-details-" + LINK);
    await shot(app, "phone-01-link-unfolded");
    await app.wait(400);
    saved = kept(app);
  }
  using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...saved } }, PHONE);
  await app.waitFor("id:session-header >> id:compact-header");
  await shot(app, "phone-02-after-refresh");
  await openSheet(app);
  await shot(app, "phone-03-sheet-after-refresh");
}, 180_000);
