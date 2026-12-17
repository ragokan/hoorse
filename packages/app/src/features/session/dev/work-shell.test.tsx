// The Work shell over the Work fixture: placement decisions through SessionScreen and the header —
// the 1200 pt popover with the Work button and count, the column at 1280 pt beside a 220 pt sidebar,
// the side panel's fixed Work tab, the phone's toggle count and Agent actions Work item, and no Work
// UI without content or on a folder screen.
//   nsh test src/features/session/dev/work-shell.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { WORK_ROUTE_KEY } from "./WorkEntry";

const ENTRY = "./WorkEntry.tsx";
const MAC_1200 = { platform: "macos" as const, width: 1200, height: 800 };
const MAC_1280 = { platform: "macos" as const, width: 1280, height: 720 };
const MAC_940 = { platform: "macos" as const, width: 940, height: 640 };
const PHONE = { platform: "ios" as const, width: 390, height: 844, safeArea: { top: 47, bottom: 34 } };
/** The mockup's 220 pt sidebar: content width 1060 pt at 1280 leaves room for the 240 pt card column. */
const SIDEBAR_220 = { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 220 }) };
const SURFACE0 = "#171717ff";
const SURFACE1 = "#202020ff";
const SURFACE2 = "#282828ff";
const near = (a: number, b: number, slack = 1) => Math.abs(a - b) <= slack;

await warmUp(ENTRY, { ...MAC_1200, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });

async function openWork(options: Parameters<typeof open>[1] = {}, header = "id:session-header"): Promise<App> {
  const app = await open(ENTRY, { ...MAC_1200, ...options });
  await app.waitFor(header, { timeout: 20_000 });
  if (app.count("id:launch-cover") > 0) await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  return app;
}

test("1200 pt with the sidebar open: the card is a popover, the Work button sits left of the toggle with its count", async () => {
  using app = await openWork({ storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await app.waitFor("id:header-work-button");
  expect(app.count("id:work-column")).toBe(0);
  expect(app.count("id:work-popover")).toBe(0);
  expect(app.shows("id:header-work-badge >> text:2")).toBe(true);
  // Work is directly left of the side panel toggle.
  const work = app.layout("id:header-work-button")!;
  const toggle = app.layout("id:side-panel-toggle")!;
  expect(work.x + work.width).toBeLessThanOrEqual(toggle.x);
  expect(toggle.x - (work.x + work.width)).toBeLessThanOrEqual(12);
  expect(app.viewStyle("id:header-work-button")?.backgroundColor ?? null).toBe(null);

  // Press: the popover opens under the button, right edges aligned; pressed fill, no badge.
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover");
  await app.waitFor("id:work-popover >> id:work-card");
  expect(app.shows("id:header-work-badge")).toBe(false);
  expect(app.viewStyle("id:header-work-button")?.backgroundColor).toBe(SURFACE2);
  const anchor = app.layout("id:header-work-anchor")!;
  const popover = app.layout("id:work-popover")!;
  expect(Math.abs(popover.x + popover.width - (anchor.x + anchor.width))).toBeLessThanOrEqual(1.5);
  expect(popover.y).toBeGreaterThanOrEqual(anchor.y + anchor.height);

  // A press outside (the composer's Attach button) closes it; the count returns.
  await app.press("label:Attach a file");
  await app.waitUntil(() => !app.shows("id:work-popover"));
  await app.waitFor("id:header-work-badge");
  expect(app.viewStyle("id:header-work-button")?.backgroundColor ?? null).toBe(null);

  // Escape closes it too.
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:work-popover"));

  // A jump closes the popover first.
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover");
  await app.press("id:work-popover >> text:Pick the admin route slug");
  await app.waitUntil(() => !app.shows("id:work-popover"));
  await app.waitFor("id:header-work-badge");
}, 60_000);

test("a resize that takes the card out of the popover closes it, and it stays closed on the way back", async () => {
  using app = await openWork({ storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await app.waitFor("id:header-work-button");
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover");
  // 1280 pt: the card is its own column and the popover is gone.
  await app.setViewport(MAC_1280.width, MAC_1280.height);
  await app.waitFor("id:work-column");
  expect(app.count("id:work-popover")).toBe(0);
  // Back at 1200 pt the popover is not open again: the Work button shows its count.
  await app.setViewport(MAC_1200.width, MAC_1200.height);
  await app.waitUntil(() => app.count("id:work-column") === 0);
  await app.waitFor("id:header-work-badge");
  expect(app.count("id:work-popover")).toBe(0);
}, 60_000);

test("a resize that keeps the popover as the card's place leaves it open", async () => {
  using app = await openWork({ storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await app.waitFor("id:header-work-button");
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover");
  await app.setViewport(MAC_1200.width - 60, MAC_1200.height);
  await app.waitFor("id:work-popover >> id:work-card");
  expect(app.count("id:work-column")).toBe(0);
}, 60_000);

test("1280 pt beside a 220 pt sidebar: the card is its own column, the Work button toggles cardHidden", async () => {
  using app = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column");
  await app.waitFor("id:work-column >> id:work-card");
  const column = app.layout("id:work-column")!;
  const card = app.layout("id:work-card")!;
  const body = app.layout("id:session-body-row")!;
  const header = app.layout("id:session-header")!;
  expect(column.width).toBe(272);
  expect(card.width).toBe(240);
  expect(column.x).toBeGreaterThanOrEqual(header.x);
  expect(body.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
  expect(body.height).toBeGreaterThan(300);
  // 16 pt from the column's right edge, 12 pt under the header; the slot spans the area below the header.
  expect(near(column.x + column.width - (card.x + card.width), 16)).toBe(true);
  expect(near(card.y, body.y + 12)).toBe(true);
  expect(near(column.y, body.y)).toBe(true);
  expect(near(column.height, body.height)).toBe(true);
  // The transcript centres in what is left of the chat: beside the column, not under it.
  const stream = app.layout("id:agent-stream")!;
  expect(stream.x + stream.width).toBeLessThanOrEqual(column.x + 1);
  // The Work button is pressed and has no count while the column shows.
  expect(app.viewStyle("id:header-work-button")?.backgroundColor).toBe(SURFACE2);
  expect(app.shows("id:header-work-badge")).toBe(false);

  // Press toggles the user's cardHidden choice off: the column leaves, the count returns; press again brings it back.
  await app.press("id:header-work-button");
  await app.waitUntil(() => app.count("id:work-column") === 0);
  await app.waitFor("id:header-work-badge >> text:2");
  expect(app.viewStyle("id:header-work-button")?.backgroundColor ?? null).toBe(null);
  await app.press("id:header-work-button");
  await app.waitFor("id:work-column");
  expect(app.shows("id:header-work-badge")).toBe(false);
}, 60_000);

const STATE_KEY = "@hoorse:work-card/session-state";
const CARD_KEY = "local\u0000" + WORK_IDS.card;

test("1280 pt: a hidden column stays hidden after a relaunch, from the first frame, and shows again when shown", async () => {
  let saved: Record<string, string>;
  {
    using app = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
    await app.waitFor("id:work-column");
    await app.press("id:header-work-button");
    await app.waitUntil(() => app.count("id:work-column") === 0);
    await app.waitUntil(() => (app.storage()[STATE_KEY] ?? "").includes('"hidden":true'));
    saved = { [STATE_KEY]: app.storage()[STATE_KEY]! };
  }
  // Relaunch over the same storage. The Work button only draws once the saved state is in, and the column never drew before it.
  using app = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220, ...saved } }, "id:header-work-button");
  expect(app.count("id:work-column")).toBe(0);
  await app.waitFor("id:header-work-badge >> text:2");
  expect(app.count("id:work-column")).toBe(0);
  await app.press("id:header-work-button");
  await app.waitFor("id:work-column");
  await app.waitUntil(() => (app.storage()[STATE_KEY] ?? "").includes('"hidden":false'));
  using shown = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220, [STATE_KEY]: app.storage()[STATE_KEY]! } });
  await shown.waitFor("id:work-column");
}, 90_000);

test("1280 pt: a column hidden for one session leaves another session's column showing", async () => {
  // The device default is not set: only the card session has a saved choice.
  const saved = { [STATE_KEY]: JSON.stringify({ version: 1, entries: [[CARD_KEY, { hidden: true }]] }) };
  using hiddenCard = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220, ...saved } }, "id:header-work-button");
  await hiddenCard.waitFor("id:header-work-badge");
  expect(hiddenCard.count("id:work-column")).toBe(0);
  using other = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.noGh, ...SIDEBAR_220, ...saved } }, "id:header-work-button");
  await other.waitFor("id:work-column");
  // A session that has no saved choice follows the per-device one.
  using device = await openWork(
    { ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.noGh, ...SIDEBAR_220, ...saved, "@hoorse:work-card/card-hidden": "true" } },
    "id:header-work-button",
  );
  // This session has no needs, so no count; the button is unpressed because the column is hidden.
  expect(device.viewStyle("id:header-work-button")?.backgroundColor ?? null).toBe(null);
  expect(device.count("id:work-column")).toBe(0);
}, 90_000);

test("side panel open: the Work column yields to the Work tab, and the Work button selects it", async () => {
  using app = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column");
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel");
  await app.waitUntil(() => app.count("id:work-column") === 0);
  // Files is selected first: the card is not visible, so the button shows the count.
  await app.waitFor("id:side-panel-tab-work");
  expect(app.count("id:side-panel-body >> id:work-card")).toBe(0);
  expect(app.shows("id:header-work-badge >> text:2")).toBe(true);
  // The Work tab is after Files, with the count after its label.
  const files = app.layout("id:side-panel-tab-files")!;
  const workTab = app.layout("id:side-panel-tab-work")!;
  expect(workTab.x).toBeGreaterThanOrEqual(files.x + files.width);
  expect(app.shows("id:side-panel-tab-work >> id:side-panel-work-count >> text:2")).toBe(true);

  // Pressing the header Work button selects the Work tab: the card shows in the body, pressed, no count.
  await app.press("id:header-work-button");
  await app.waitFor("id:side-panel-work-count");
  await app.waitFor("id:side-panel-body >> id:work-card");
  expect(app.shows("id:header-work-badge")).toBe(false);
  expect(app.viewStyle("id:header-work-button")?.backgroundColor).toBe(SURFACE2);
  // Fixed tab: no close cross and no context menu.
  expect(app.count("id:side-panel-tab-work-close")).toBe(0);

  // Selecting Files again brings the count back and leaves the button unpressed.
  await app.press("id:side-panel-tab-files");
  await app.waitUntil(() => app.shows("id:header-work-badge"));
  expect(app.viewStyle("id:header-work-button")?.backgroundColor ?? null).toBe(null);
}, 60_000);

test("phone: the toggle carries the count, Agent actions starts with Work, and Work opens the sheet on its tab", async () => {
  using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await app.waitFor("id:session-header >> id:compact-header");
  expect(app.count("id:header-work-button")).toBe(0);
  expect(app.count("id:work-column")).toBe(0);
  await app.waitFor("id:side-panel-toggle-badge >> text:2");
  expect(app.layout("id:side-panel-toggle-badge")!.width).toBeGreaterThanOrEqual(16);

  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-menu");
  await app.waitFor("id:workspace-header-work");
  expect(app.shows("id:workspace-header-work >> text:2 need you")).toBe(true);
  expect(app.shows("id:workspace-header-work >> id:workspace-header-work-chevron")).toBe(true);
  await app.press("id:workspace-header-work");
  await app.waitFor("id:side-panel-sheet");
  await app.waitFor("id:side-panel-sheet >> id:work-card");
  expect(app.shows("id:side-panel-tab-work >> id:side-panel-work-count >> text:2")).toBe(true);
  expect(app.shows("id:side-panel-sheet-header >> text:Work")).toBe(true);

  // A tap on a need closes the sheet before the jump.
  await app.press("id:side-panel-sheet >> text:Pick the admin route slug");
  await app.waitUntil(() => !app.shows("id:side-panel-sheet"));
}, 60_000);

test("phone: the header button opens the sheet on Work, whichever tab was open last; the column keeps its tab", async () => {
  using phone = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await phone.waitFor("id:session-header >> id:compact-header");
  const selected = (app: App, tab: string) => app.accessibility(`id:side-panel-tab-${tab}`)?.selected === true;
  await phone.press("id:side-panel-toggle");
  await phone.waitFor("id:side-panel-sheet >> id:work-card");
  expect(selected(phone, "work")).toBe(true);
  // Switching inside the open sheet works as before.
  await phone.press("id:side-panel-tab-git");
  await phone.waitUntil(() => selected(phone, "git"));
  await phone.press("id:side-panel-sheet-close");
  await phone.waitUntil(() => !phone.shows("id:side-panel-sheet"));
  // The next press lands on Work again, not on Git.
  await phone.press("id:side-panel-toggle");
  await phone.waitFor("id:side-panel-sheet");
  await phone.waitUntil(() => selected(phone, "work"));
  expect(selected(phone, "git")).toBe(false);

  // The column (desktop, iPad) keeps the tab it had.
  using mac = await openWork({ storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await mac.press("id:side-panel-toggle");
  await mac.waitFor("id:side-panel-tab-git");
  await mac.press("id:side-panel-tab-git");
  await mac.waitUntil(() => selected(mac, "git"));
  await mac.press("id:side-panel-toggle");
  await mac.waitUntil(() => !mac.shows("id:side-panel-tab-git"));
  await mac.press("id:side-panel-toggle");
  await mac.waitFor("id:side-panel-tab-git");
  expect(selected(mac, "git")).toBe(true);
}, 60_000);
test("no content: no Work button, no Work tab, no phone count and no Work menu item", async () => {
  using mac = await openWork({ storage: { [WORK_ROUTE_KEY]: "ses_fx_idle" } });
  await mac.waitFor("id:session-header");
  expect(mac.count("id:header-work-button")).toBe(0);
  expect(mac.count("id:work-column")).toBe(0);
  await mac.press("id:side-panel-toggle");
  await mac.waitFor("id:side-panel");
  await mac.waitFor("id:side-panel-tab-files");
  expect(mac.count("id:side-panel-tab-work")).toBe(0);

  using phone = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: "ses_fx_idle" } });
  await phone.waitFor("id:session-header >> id:compact-header");
  expect(phone.count("id:side-panel-toggle-badge")).toBe(0);
  await phone.press("id:workspace-header-menu-trigger");
  await phone.waitFor("id:workspace-header-menu");
  expect(phone.count("id:workspace-header-work")).toBe(0);
}, 60_000);

test("a folder screen has no Work tab or button", async () => {
  using app = await openWork({ storage: { [WORK_ROUTE_KEY]: "folder:/Users/demo/code/aurora" } }, "id:folder-header");
  expect(app.count("id:header-work-button")).toBe(0);
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-tab-files");
  expect(app.count("id:side-panel-tab-work")).toBe(0);
}, 60_000);

test("940 x 640: the popover stays under its anchor, right-aligned and inside the window", async () => {
  using app = await openWork({ ...MAC_940, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await app.waitFor("id:header-work-button");
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover >> id:work-card");
  const anchor = app.layout("id:header-work-anchor")!;
  const popover = app.layout("id:work-popover")!;
  expect(popover.y).toBeGreaterThanOrEqual(anchor.y + anchor.height);
  expect(popover.y + popover.height).toBeLessThanOrEqual(640);
  expect(Math.abs(popover.x + popover.width - (anchor.x + anchor.width))).toBeLessThanOrEqual(1.5);
}, 60_000);

test("the column card sits on the page (no fill of its own), the popover keeps the lowest surface fill", async () => {
  using column = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await column.waitFor("id:work-column >> id:work-card");
  expect(column.viewStyle("id:work-column >> id:work-card")?.backgroundColor).toBe(SURFACE0);
  using popover = await openWork({ storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await popover.press("id:header-work-button");
  await popover.waitFor("id:work-popover >> id:work-card");
  expect(popover.viewStyle("id:work-popover >> id:work-card")?.backgroundColor).toBe(SURFACE1);
}, 60_000);
