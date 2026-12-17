// Frames for the Work card's scroll and look: the desktop column (1280 x 720 beside a 220 pt sidebar), the popover
// (1200 x 640) and the phone sheet (390 x 844) over the "many" session, each at the top and scrolled to its end, and
// the column, popover and sheet at rest in three themes. Saved to artifacts/work-card/scroll/.
//   nsh test --target web --browser <chrome-headless-shell> src/features/session/dev/work-scroll.screens.test.tsx
import { type App, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { createShot } from "../../../testing/screenshot";
import { WORK_ROUTE_KEY } from "./WorkEntry";

const ENTRY = "./WorkEntry.tsx";
const MANY = { [WORK_ROUTE_KEY]: WORK_IDS.many };
const SIDEBAR_220 = { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 220 }) };
const COLUMN = { platform: "macos" as const, width: 1280, height: 720 };
const POPOVER = { platform: "macos" as const, width: 1200, height: 640 };
const PHONE = { platform: "macos" as const, width: 390, height: 844 };
const THEMES = ["monokaiDarker", "dark", "monokaiPro"] as const;
const shot = createShot(500, (name: string) => `artifacts/work-card/scroll/${name}.png`);
const settings = (theme: string) => ({ "@hoorse:app-settings": JSON.stringify({ theme }) });

async function openWork(options: Parameters<typeof open>[1]): Promise<App> {
  const app = await open(ENTRY, { colorScheme: "dark", ...options });
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  return app;
}

/** Scrolls to the end when the card can scroll; a card that cannot (the unfixed one) stays put. */
async function toEnd(app: App, card: string): Promise<void> {
  await app.scroll(card, 5000).catch(() => {});
  await app.wheel(card, { y: 5000 }).catch(() => {});
}

async function openSheet(theme: string): Promise<App> {
  const app = await openWork({ ...PHONE, storage: { ...MANY, ...settings(theme) } });
  await app.waitFor("id:session-header >> id:compact-header");
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-work");
  await app.press("id:workspace-header-work");
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  await app.waitFor("id:side-panel-sheet >> text:Repositories");
  return app;
}

for (const theme of THEMES) {
  test(`column, ${theme}: top, then scrolled to the end`, async () => {
    using app = await openWork({ ...COLUMN, storage: { ...MANY, ...SIDEBAR_220, ...settings(theme) } });
    const card = "id:work-column >> id:work-card";
    await app.waitFor(card + " >> text:Repositories");
    await app.hover("id:workspace-header-title");
    await shot(app, `${theme}-column-top`);
    if (theme !== "monokaiDarker") return;
    await toEnd(app, card);
    await shot(app, `${theme}-column-end`);
  }, 120_000);

  test(`phone sheet, ${theme}: top, then scrolled to the end`, async () => {
    using app = await openSheet(theme);
    await shot(app, `${theme}-sheet-top`);
    if (theme !== "monokaiDarker") return;
    await toEnd(app, "id:side-panel-sheet >> id:work-card");
    await shot(app, `${theme}-sheet-end`);
  }, 120_000);
}

for (const theme of THEMES) {
  test(`popover, ${theme}: top, then scrolled to the end`, async () => {
    using app = await openWork({ ...POPOVER, storage: { ...MANY, ...settings(theme) } });
    await app.press("id:header-work-button");
    await app.waitFor("id:work-popover >> id:work-card");
    await app.waitFor("id:work-popover >> text:Repositories");
    await app.hover("id:workspace-header-title");
    await shot(app, `${theme}-popover-top`);
    if (theme !== "monokaiDarker") return;
    await toEnd(app, "id:work-popover >> id:work-card");
    await shot(app, `${theme}-popover-end`);
  }, 120_000);
}
