// What the work-shell*.test.tsx files share: the windows, the routes and opening the Work fixture.
import { type App, open } from "nsh/test";

export const ENTRY = "./WorkEntry.tsx";
export const MAC_1200 = { platform: "macos" as const, width: 1200, height: 800 };
export const MAC_1280 = { platform: "macos" as const, width: 1280, height: 720 };
export const PHONE = { platform: "ios" as const, width: 390, height: 844, safeArea: { top: 47, bottom: 34 } };

/** The mockup's 220 pt sidebar: content width 1055 pt at 1280 leaves room for the 240 pt card column. */
export const SIDEBAR_220 = { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 220 }) };

export const SURFACE2 = "#282828ff";

/** The width the Work column's setting asks for: its pane less the 28 pt of its sides (WORK_COLUMN_SIDES less the gap). */
export const cardWidth = (app: App) => {
  const pane = app.layout("id:work-column >> id:work-card");
  return pane ? pane.width - 28 : undefined;
};

export async function openWork(options: Parameters<typeof open>[1] = {}, header = "id:session-header"): Promise<App> {
  const app = await open(ENTRY, { ...MAC_1200, ...options });
  await app.waitFor(header, { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  return app;
}

// The Work column width setting reaches the column through SessionScreen. A 1280 pt window beside the 220 pt sidebar has 1055 pt of
// content (the panes' gaps take 5): Narrow (952), Standard (992), +10% (1016) and +25% (1052) fit as a column, +40% (1088) does not and is the popover.
export const appSettings = (workWidth: unknown) => ({ "@hoorse:app-settings": JSON.stringify({ workWidth }) });

/** The widths in the order a user walks them, with the card each draws: 240 pt plus N percent, fixed, but 0, which is Standard's 264 on a window this wide. */
export const WIDTH_STEPS = [[-17, 199], [10, 264], [25, 300], [40, 336], [60, 384], [100, 480], [1, 242], [0, 264]] as const;

/** The side panel lists Files and Git, and no Work. */
export const panelTabs = (app: App) => ["files", "git", "work"].map((tab) => app.count(`id:side-panel-tab-${tab}`));
