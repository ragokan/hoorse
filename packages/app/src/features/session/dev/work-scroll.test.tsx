// The Work card scrolls inside its own area in every placement: the column and the popover stay inside the
// window and their body scrolls with the wheel, the phone sheet's body scrolls with a finger. The fixture
// session "many" has 6 needs, 8 links and a folder of 50 checkouts, so the card is taller than any window here.
//   nsh test src/features/session/dev/work-scroll.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { WORK_ROUTE_KEY } from "./WorkEntry";

const ENTRY = "./WorkEntry.tsx";
const MAC_1280 = { platform: "macos" as const, width: 1280, height: 720 };
const MAC_1200 = { platform: "macos" as const, width: 1200, height: 800 };
const PHONE = { platform: "ios" as const, width: 390, height: 844, safeArea: { top: 47, bottom: 34 } };
const SIDEBAR_220 = { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 220 }) };
const MANY = { [WORK_ROUTE_KEY]: WORK_IDS.many };
const LAST = "id:work-more-checkouts";

await warmUp(ENTRY, { ...MAC_1200, storage: MANY });

async function openWork(options: Parameters<typeof open>[1]): Promise<App> {
  const app = await open(ENTRY, options);
  await app.waitFor("id:session-header", { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  return app;
}

/** The card ends inside `bound` (the slot, popover or sheet that holds it), and moving `gesture` over it brings its last row (the "47 more checkouts" toggle) inside the card. */
async function expectScrolls(app: App, card: string, bound: string, gesture: () => Promise<void>): Promise<void> {
  await app.waitFor(card + " >> text:Repositories");
  const box = app.layout(card)!;
  const holder = app.layout(bound)!;
  expect(box.y + box.height).toBeLessThanOrEqual(holder.y + holder.height + 1);
  const before = app.layout(LAST)!;
  // Before the gesture the toggle sits below the card's bottom edge (the content is taller than the card).
  expect(before.y).toBeGreaterThan(box.y + box.height - before.height);
  await gesture();
  await app.waitUntil(() => {
    const row = app.layout(LAST);
    return row !== null && row.y + row.height <= box.y + box.height + 1;
  });
  expect(app.layout(LAST)!.y).toBeLessThan(before.y);
}

test("column: a card taller than the window stays inside it and scrolls with the wheel", async () => {
  // Shorter than the other windows: the pane has the window's full height and the card would fit.
  using app = await openWork({ ...MAC_1280, height: 560, storage: { ...MANY, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column >> id:work-card");
  await expectScrolls(app, "id:work-column >> id:work-card", "id:work-pane", () => app.wheel("id:work-column >> id:work-card", { y: 4000 }));
}, 90_000);

test("popover: a card taller than the window stays inside it and scrolls with the wheel", async () => {
  using app = await openWork({ ...MAC_1200, height: 640, storage: MANY });
  await app.waitFor("id:header-work-button");
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover >> id:work-card");
  await expectScrolls(app, "id:work-popover >> id:work-card", "id:work-popover", () => app.wheel("id:work-popover >> id:work-card", { y: 4000 }));
}, 90_000);

test("phone sheet: the Work tab scrolls with a finger", async () => {
  using app = await openWork({ ...PHONE, storage: MANY });
  await app.waitFor("id:session-header >> id:compact-header");
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-work");
  await app.press("id:workspace-header-work");
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  const card = "id:side-panel-sheet >> id:work-card";
  await expectScrolls(app, card, "id:side-panel-sheet", () => app.drag(card, { y: -3000 }));
  // A finger back down scrolls the card back and leaves the sheet where it is.
  const sheet = app.layout("id:side-panel-sheet")!;
  const scrolled = app.layout(LAST)!.y;
  await app.drag(card, { y: 200 });
  expect(app.layout(LAST)!.y).toBeGreaterThan(scrolled);
  expect(app.layout("id:side-panel-sheet")!.y).toBe(sheet.y);
}, 90_000);

test("phone sheet: a drag on the header still dismisses it", async () => {
  using app = await openWork({ ...PHONE, storage: MANY });
  await app.waitFor("id:session-header >> id:compact-header");
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-work");
  await app.press("id:workspace-header-work");
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  await app.drag("id:side-panel-sheet-header", { y: 500 });
  await app.waitUntil(() => !app.shows("id:side-panel-sheet"));
}, 90_000);

test("side panel tab: the Work tab scrolls with the wheel", async () => {
  using app = await openWork({ ...MAC_1280, height: 560, storage: { ...MANY, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column");
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-tab-work");
  await app.press("id:side-panel-tab-work");
  await app.waitFor("id:side-panel-body >> id:work-card");
  await expectScrolls(app, "id:side-panel-body >> id:work-card", "id:side-panel-body", () => app.wheel("id:side-panel-body >> id:work-card", { y: 4000 }));
}, 90_000);
