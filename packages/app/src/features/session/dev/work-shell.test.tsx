// The Work shell over the Work fixture: placement decisions through SessionScreen and the header —
// the 1200 pt popover with the Work button and count, the column at 1280 pt beside a 220 pt sidebar,
// one of Work and the side panel at a time, the phone's Work sheet from its pill and Agent actions item, and no Work
// UI without content or on a folder screen. The session's tasks: the Tasks section and no composer pill in the column on a
// wide window and in the phone's Work sheet, the pill and no section everywhere else, a column or a sheet for tasks alone, and
// a resize between the places.
//   nsh test src/features/session/dev/work-shell.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { PILL_HIT_SLOP } from "../../composer/tracks/bar";
import { WORK_HOUSEHOLD_KEY, WORK_ROUTE_KEY, WORK_SUBAGENT_INPUT_ROUTE, WORK_SUBAGENT_ROUTE, WORK_TASKS_KEY } from "./WorkEntry";

const ENTRY = "./WorkEntry.tsx";
const MAC_1200 = { platform: "macos" as const, width: 1200, height: 800 };
const MAC_1280 = { platform: "macos" as const, width: 1280, height: 720 };
const MAC_940 = { platform: "macos" as const, width: 940, height: 640 };
const PHONE = { platform: "ios" as const, width: 390, height: 844, safeArea: { top: 47, bottom: 34 } };
/** The mockup's 220 pt sidebar: content width 1055 pt at 1280 leaves room for the 240 pt card column. */
const SIDEBAR_220 = { "@hoorse:app/panel-state": JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 220 }) };
const SURFACE0 = "#171717ff";
const SURFACE1 = "#202020ff";
const SURFACE2 = "#282828ff";
/** The width the Work column's setting asks for: its pane less the 28 pt of its sides (WORK_COLUMN_SIDES less the gap). */
const cardWidth = (app: App) => {
  const pane = app.layout("id:work-column >> id:work-card");
  return pane ? pane.width - 28 : undefined;
};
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
  expect(app.count("id:composer-work-pill")).toBe(0);
  expect(app.shows("id:header-work-badge >> text:2")).toBe(true);
  // The badge: a 14 pt circle in a 1.5 pt ring (17 pt), its centre near the button's top-right corner.
  const badge = app.layout("id:header-work-badge")!;
  const ring = app.layout("id:header-work-badge-ring")!;
  const button = app.layout("id:header-work-button")!;
  expect(near(badge.width, 14, 0.5) && near(badge.height, 14, 0.5)).toBe(true);
  expect(near(ring.width, 17, 0.5) && near(ring.height, 17, 0.5)).toBe(true);
  expect(near(ring.x + ring.width / 2, button.x + button.width, 2) && near(ring.y + ring.height / 2, button.y, 2)).toBe(true);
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

  // A press outside (the composer's input) closes it; the count returns.
  await app.press("id:message-input-surface");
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
  const pane = app.layout("id:work-pane")!;
  const card = app.layout("id:work-card")!;
  const chat = app.layout("id:session-chat")!;
  const header = app.layout("id:session-header")!;
  const screen = app.layout("id:session-screen")!;
  // A pane 4 pt beside the chat's, both the window's height, with the header in the chat's.
  expect(column.width).toBe(272);
  expect([pane.x - (chat.x + chat.width), pane.width]).toEqual([4, 268]);
  expect([pane.y, pane.height, chat.y, chat.height]).toEqual([screen.y, screen.height, screen.y, screen.height]);
  expect(pane.x + pane.width).toBe(screen.x + screen.width);
  expect(header.width).toBe(chat.width);
  expect(app.viewStyle("id:session-screen")?.backgroundColor).toBe("#0c0c0cff");
  // The card fills the pane under its 44 pt title.
  expect([card.x, card.y, card.width, card.height]).toEqual([pane.x, pane.y + 44, pane.width, pane.height - 44]);
  expect(app.shows("id:work-pane >> text:Work")).toBe(true);
  // The line under the title goes on from the one under the chat's header.
  const title = app.layout("id:work-pane-title")!;
  expect(title.y + title.height).toBe(header.y + header.height);
  expect(app.viewStyle("id:work-pane-title")?.borderWidths).toEqual([0, 0, 1, 0]);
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

test("a wide window: the column's card is 264 pt, and follows a resize back to 240 pt", async () => {
  using app = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column >> id:work-card");
  expect(cardWidth(app)).toBe(240);
  // 1500 pt beside a 220 pt sidebar is 1275 pt of content (the panes' gaps take 5): the 900 pt transcript fits beside a 264 pt column.
  await app.setViewport(1500, 800);
  await app.waitUntil(() => cardWidth(app) === 264);
  expect(app.layout("id:work-column")!.width).toBe(296);
  // One point under the wide threshold (1196 + 220 + 5 = 1421 pt window): 240 again.
  await app.setViewport(1420, 800);
  await app.waitUntil(() => cardWidth(app) === 240);
  expect(app.layout("id:work-column")!.width).toBe(272);
  await app.setViewport(1421, 800);
  await app.waitUntil(() => cardWidth(app) === 264);
}, 60_000);

// The Work column width setting reaches the column through SessionScreen. A 1280 pt window beside the 220 pt sidebar has 1055 pt of
// content (the panes' gaps take 5): Narrow (952), Standard (992), +10% (1016) and +25% (1052) fit as a column, +40% (1088) does not and is the popover.
const appSettings = (workWidth: unknown) => ({ "@hoorse:app-settings": JSON.stringify({ workWidth }) });

test("the Work column width: -17 is 199 pt, 0 Standard's 240, 10 264, 25 300, 40 336, 60 384, and a column that does not fit is the popover", async () => {
  const widthOf = async (workWidth: unknown, options: Parameters<typeof open>[1] = MAC_1280) => {
    using app = await openWork({ ...options, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220, ...appSettings(workWidth) } }, "id:header-work-button");
    await app.waitUntil(() => app.count("id:work-column") + app.count("id:header-work-button") > 0);
    if (app.count("id:work-column") === 0) return { column: null, popover: true };
    await app.waitFor("id:work-column >> id:work-card");
    return { column: app.layout("id:work-column")!.width, card: cardWidth(app), popover: false };
  };
  // 1280 pt window, 220 pt sidebar: 1055 pt of content.
  expect(await widthOf(-17)).toEqual({ column: 231, card: 199, popover: false });
  expect(await widthOf(0)).toEqual({ column: 272, card: 240, popover: false });
  expect(await widthOf(10)).toEqual({ column: 296, card: 264, popover: false });
  expect(await widthOf(25)).toEqual({ column: 332, card: 300, popover: false });
  expect(await widthOf(40)).toEqual({ column: null, popover: true });
  // 1277 pt window: 1052 pt of content, +25%'s threshold; 1313 pt: 1088, +40%'s. At each, the column leaves the transcript 720 pt.
  expect(await widthOf(25, { ...MAC_1280, width: 1277 })).toEqual({ column: 332, card: 300, popover: false });
  expect(await widthOf(25, { ...MAC_1280, width: 1276 })).toEqual({ column: null, popover: true });
  expect(await widthOf(40, { ...MAC_1280, width: 1313 })).toEqual({ column: 368, card: 336, popover: false });
  expect(await widthOf(40, { ...MAC_1280, width: 1312 })).toEqual({ column: null, popover: true });
  // +60% is 384 pt and needs 384 + 32 + 720 = 1136 pt of content, a 1361 pt window beside the 220 pt sidebar.
  expect(await widthOf(60)).toEqual({ column: null, popover: true });
  expect(await widthOf(60, { ...MAC_1280, width: 1361 })).toEqual({ column: 416, card: 384, popover: false });
  expect(await widthOf(60, { ...MAC_1280, width: 1360 })).toEqual({ column: null, popover: true });
  // A stored width out of range reads as 0, Standard.
  expect(await widthOf(101)).toEqual({ column: 272, card: 240, popover: false });
  // A name an earlier build saved reads as 0, Standard.
  expect(await widthOf("narrow")).toEqual({ column: 272, card: 240, popover: false });
  expect(await widthOf("wide")).toEqual({ column: 272, card: 240, popover: false });
}, 180_000);

/** The widths in the order a user walks them, with the card each draws: 240 pt plus N percent, fixed, but 0, which is Standard's 264 on a window this wide. */
const WIDTH_STEPS = [[-17, 199], [10, 264], [25, 300], [40, 336], [60, 384], [100, 480], [1, 242], [0, 264]] as const;

test("changing the Work column width re-lays out the open column at once, with the transcript and the card kept", async () => {
  using app = await openWork({ ...MAC_1280, width: 1500, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column >> id:work-card");
  await app.waitUntil(() => cardWidth(app) === 264);
  const before = app.workCounts();
  for (const [choice, card] of WIDTH_STEPS) {
    await app.host.send("dev.session-appearance", { workWidth: choice });
    await app.waitUntil(() => cardWidth(app) === card);
    expect(app.layout("id:work-column")!.width).toBe(card + 32);
    const stream = app.layout("id:agent-stream")!;
    expect(stream.x + stream.width).toBeLessThanOrEqual(app.layout("id:work-column")!.x + 1);
  }
  const after = app.workCounts();
  console.log(`WORK_WIDTH_LIVE ${JSON.stringify({ before, after })}`);
  // One bound value: each change costs three commits at most (the layout, then its settle), no cascade of renders.
  expect(after.commits - before.commits).toBeLessThanOrEqual(WIDTH_STEPS.length * 3);
  // A resize across the +40% fit line swaps the column for the popover and back; +25% keeps its column 36 pt longer.
  await app.host.send("dev.session-appearance", { workWidth: 40 });
  await app.waitUntil(() => cardWidth(app) === 336);
  await app.setViewport(1312, 800);
  await app.waitUntil(() => app.count("id:work-column") === 0);
  await app.waitFor("id:header-work-button");
  await app.setViewport(1313, 800);
  await app.waitFor("id:work-column");
  await app.host.send("dev.session-appearance", { workWidth: 25 });
  await app.setViewport(1312, 800);
  await app.waitUntil(() => cardWidth(app) === 300);
  expect(app.count("id:work-column")).toBe(1);
}, 180_000);

const STATE_KEY = "@hoorse:work-card/session-state";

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

test("1280 pt: hiding the column in one session leaves another session with no saved choice showing it", async () => {
  let saved: Record<string, string>;
  {
    using card = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } }, "id:work-column");
    await card.press("id:header-work-button");
    await card.waitUntil(() => card.count("id:work-column") === 0);
    await card.waitUntil(() => (card.storage()[STATE_KEY] ?? "").includes('"hidden":true'));
    await card.wait(400); // let the saved writes settle, as a relaunch after them finds them
    saved = Object.fromEntries(Object.entries(card.storage()).filter(([key]) => key.startsWith("@hoorse:work-card/")));
  }
  // The session the user hid stays hidden after a relaunch.
  using hiddenCard = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220, ...saved } }, "id:header-work-button");
  await hiddenCard.waitFor("id:header-work-badge >> text:2");
  expect(hiddenCard.count("id:work-column")).toBe(0);
  // Another session with no saved choice shows its column, even with a retired device-wide key left in storage.
  using other = await openWork(
    { ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.noGh, ...SIDEBAR_220, ...saved, "@hoorse:work-card/card-hidden": "true" } },
    "id:header-work-button",
  );
  await other.waitFor("id:work-column");
  expect(other.shows("id:header-work-badge")).toBe(false); // no needs on this session
  expect(other.viewStyle("id:header-work-button")?.backgroundColor).toBe(SURFACE2);
  // Hiding wrote only the per-session choice, never the retired device key.
  expect(saved["@hoorse:work-card/card-hidden"]).toBeUndefined();
}, 90_000);

/** The side panel lists Files and Git, and no Work. */
const panelTabs = (app: App) => ["files", "git", "work"].map((tab) => app.count(`id:side-panel-tab-${tab}`));
const workPressed = (app: App) => app.viewStyle("id:header-work-button")?.backgroundColor === SURFACE2;

test("wide: one of the Work column and the side panel shows at a time, or neither", async () => {
  using app = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column");
  // The side panel takes Work's place. It has no Work tab; the header's button shows the count and is not pressed.
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-tab-files");
  await app.waitUntil(() => app.count("id:work-column") === 0);
  expect(panelTabs(app)).toEqual([1, 1, 0]);
  expect(app.count("id:work-card")).toBe(0);
  expect(app.shows("id:header-work-badge >> text:2")).toBe(true);
  expect(workPressed(app)).toBe(false);
  // Work takes the side panel's.
  await app.press("id:header-work-button");
  await app.waitFor("id:work-column >> id:work-card");
  await app.waitUntil(() => app.count("id:side-panel-tab-files") === 0);
  expect(workPressed(app)).toBe(true);
  // Work's button again: neither.
  await app.press("id:header-work-button");
  await app.waitUntil(() => app.count("id:work-column") === 0);
  expect(app.count("id:side-panel-tab-files")).toBe(0);
  // From a hidden column too, Work's button over the side panel shows Work.
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-tab-files");
  await app.press("id:header-work-button");
  await app.waitFor("id:work-column >> id:work-card");
  await app.waitUntil(() => app.count("id:side-panel-tab-files") === 0);
}, 60_000);

test("narrower than the column: the Work popover and the side panel take each other's place, the popover under its button", async () => {
  // 1200 pt: the chat keeps the wide header beside the panel. 1000 pt: it takes the compact one, and the wide one comes back with the popover.
  for (const width of [1200, 1000]) {
    using app = await openWork({ ...MAC_1200, width, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
    await app.waitFor("id:header-work-button");
    await app.press("id:side-panel-toggle");
    await app.waitFor("id:side-panel-tab-files");
    await app.press("id:header-work-button");
    await app.waitFor("id:work-popover >> id:work-card");
    await app.waitUntil(() => app.count("id:side-panel-tab-files") === 0);
    await app.waitUntil(() => {
      const anchor = app.layout("id:header-work-anchor");
      const popover = app.layout("id:work-popover");
      return !!anchor && !!popover && near(popover.x + popover.width, anchor.x + anchor.width, 1.5) && popover.y >= anchor.y + anchor.height;
    });
    // The side panel (its shortcut: the popover keeps presses outside it) closes the popover.
    await app.keyboard.press("mod+l");
    await app.waitFor("id:side-panel-tab-files");
    await app.waitUntil(() => app.count("id:work-popover") === 0);
  }
}, 90_000);

test("phone: Agent actions starts with Work and its count, and Work opens its own sheet", async () => {
  using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await app.waitFor("id:session-header >> id:compact-header");
  expect(app.count("id:header-work-button")).toBe(0);
  expect(app.count("id:work-column")).toBe(0);
  // A closed sheet holds no card: nothing polls.
  expect(app.count("id:work-card")).toBe(0);

  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-menu");
  await app.waitFor("id:workspace-header-work");
  expect(app.shows("id:workspace-header-work >> text:2 need you")).toBe(true);
  expect(app.shows("id:workspace-header-work >> id:workspace-header-work-chevron")).toBe(true);
  await app.press("id:workspace-header-work");
  await app.waitFor("id:work-sheet >> id:work-card");
  expect(app.shows("id:work-sheet >> text:Work")).toBe(true);
  expect(app.count("id:side-panel-sheet-header")).toBe(0);

  // A tap on a need closes the sheet before the jump.
  await app.press("id:work-sheet >> text:Pick the admin route slug");
  await app.waitUntil(() => !app.shows("id:work-sheet"));
}, 60_000);

test("phone: the Work pill is first in its row with the count, and a tap opens the Work sheet", async () => {
  using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await app.waitFor("id:session-header >> id:compact-header");
  await app.waitFor("id:composer-work-pill");
  // The Work icon, "Work" and the count of what blocks the agent, as the header's Work button has it.
  expect(app.count("id:composer-work-pill >> id:composer-work-pill-icon")).toBe(1);
  expect(app.count("id:composer-work-pill >> text:Work")).toBe(1);
  expect(app.shows("id:composer-work-pill >> text:2")).toBe(true);
  expect(app.accessibility("id:composer-work-pill")?.label).toBe("Work, 2 need you");
  // The existing pill frame and 6 pt row gap: same height as the subagents pill, and first, before it.
  await app.waitFor("id:subagents-track-header");
  const pill = app.layout("id:composer-work-pill")!;
  const subagents = app.layout("id:subagents-track-header")!;
  expect(pill.height).toBe(subagents.height);
  expect(subagents.x - (pill.x + pill.width)).toBe(6);

  // Touch press area: the visible pill plus its vertical slop (PILL_HIT_SLOP, the same every pill takes) reaches 44 pt.
  expect(pill.height + 2 * PILL_HIT_SLOP("touch")).toBeGreaterThanOrEqual(44);
  expect(pill.height).toBeLessThan(44);

  await app.press("id:composer-work-pill");
  await app.waitFor("id:work-sheet >> id:work-card");
  expect(app.shows("id:work-sheet >> text:Pick the admin route slug")).toBe(true);
  await app.press("id:work-sheet-close");
  await app.waitUntil(() => !app.shows("id:work-sheet"));

  // The column has its own Work button, and the wide layout draws no Work pill.
  using mac = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await mac.waitFor("id:work-column >> id:work-card");
  expect(mac.count("id:composer-work-pill")).toBe(0);
}, 60_000);

test("phone: a session whose Work card has content but no needs still shows the Work pill, and it opens the card", async () => {
  using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.tree } });
  await app.waitFor("id:session-header >> id:compact-header");
  // The card holds a repository and no needs: the Work pill is there all the same, with no count.
  await app.waitFor("id:composer-work-pill");
  expect(app.count("id:composer-work-pill-count")).toBe(0);
  expect(app.accessibility("id:composer-work-pill")?.label).toBe("Work");
  await app.press("id:composer-work-pill");
  await app.waitFor("id:work-sheet >> id:work-card");
  expect(app.count("id:work-sheet >> id:work-needs-list")).toBe(0);
  await app.press("id:work-sheet-close");
  await app.waitUntil(() => !app.shows("id:work-sheet"));
}, 60_000);

test("phone: the header button opens the side panel on the tab it had, with no Work tab and no count", async () => {
  using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await app.waitFor("id:session-header >> id:compact-header");
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-sheet-header");
  expect(panelTabs(app)).toEqual([1, 1, 0]);
  expect(app.count("id:work-card")).toBe(0);
  await app.press("id:side-panel-tab-git");
  await app.waitUntil(() => app.accessibility("id:side-panel-tab-git")?.selected === true);
  await app.press("id:side-panel-sheet-close");
  await app.waitUntil(() => !app.shows("id:side-panel-sheet"));
  await app.press("id:side-panel-toggle");
  await app.waitFor("id:side-panel-sheet-header");
  expect(app.accessibility("id:side-panel-tab-git")?.selected).toBe(true);
}, 60_000);

test("phone: a repository row in the Work sheet closes it and opens the side panel on Git", async () => {
  using app = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await app.waitFor("id:composer-work-pill");
  await app.press("id:composer-work-pill");
  await app.waitFor("id:work-sheet >> id:work-checkout-rendair-next-v1");
  await app.press("id:work-checkout-rendair-next-v1");
  await app.waitFor("id:side-panel-sheet-header");
  await app.waitUntil(() => !app.shows("id:work-sheet"));
  expect(app.accessibility("id:side-panel-tab-git")?.selected).toBe(true);
}, 60_000);

test("no content: no Work button, pill or menu item", async () => {
  using mac = await openWork({ storage: { [WORK_ROUTE_KEY]: "ses_fx_idle" } });
  await mac.waitFor("id:session-header");
  expect(mac.count("id:header-work-button")).toBe(0);
  expect(mac.count("id:work-column")).toBe(0);

  using phone = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: "ses_fx_idle" } });
  await phone.waitFor("id:session-header >> id:compact-header");
  expect(phone.count("id:composer-work-pill")).toBe(0);
  await phone.press("id:workspace-header-menu-trigger");
  await phone.waitFor("id:workspace-header-menu");
  expect(phone.count("id:workspace-header-work")).toBe(0);
}, 60_000);

test("a subagent session has no Work button, column, pill or menu item, whatever its record and repository hold", async () => {
  using mac = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_SUBAGENT_ROUTE, ...SIDEBAR_220 } });
  await mac.waitFor("id:session-header");
  await mac.waitFor("text:Review PR 2 of 3");
  // The fixture subagent holds a needs_user item and a repository: give a card the time to draw.
  await mac.wait(1500);
  expect(mac.count("id:header-work-button")).toBe(0);
  expect(mac.count("id:work-column")).toBe(0);
  expect(mac.count("id:work-card")).toBe(0);

  using phone = await openWork({ ...PHONE, storage: { [WORK_ROUTE_KEY]: WORK_SUBAGENT_ROUTE } });
  await phone.waitFor("id:session-header >> id:compact-header");
  await phone.wait(1500);
  expect(phone.count("id:composer-work-pill")).toBe(0);
  await phone.press("id:workspace-header-menu-trigger");
  await phone.waitFor("id:workspace-header-menu");
  expect(phone.count("id:workspace-header-work")).toBe(0);
}, 60_000);

test("a subagent's pending permission shows in the root's card and its badge, and its row opens the subagent in the side panel", async () => {
  using app = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_SUBAGENT_INPUT_ROUTE, ...SIDEBAR_220 } });
  await app.waitFor("id:work-column >> id:work-card");
  const row = "id:work-need-permission:ses_fx_work_child:per_fx_work_child";
  await app.waitFor(row);
  expect(app.shows(`${row} >> text:Review PR 2 of 3`)).toBe(true);
  expect(app.count("id:side-chat-session")).toBe(0);
  await app.press(row);
  await app.waitFor("id:side-chat-session");
  // The count: the card's two needs_user items, the subagent's permission and its human question.
  using narrow = await openWork({ ...MAC_1200, storage: { [WORK_ROUTE_KEY]: WORK_SUBAGENT_INPUT_ROUTE } });
  await narrow.waitFor("id:header-work-badge >> text:4");
}, 60_000);

test("a folder screen has no Work button", async () => {
  using app = await openWork({ storage: { [WORK_ROUTE_KEY]: "folder:/Users/demo/code/aurora" } }, "id:folder-header");
  expect(app.count("id:header-work-button")).toBe(0);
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

test("the column's pane has the page's fill, the popover keeps the lowest surface fill", async () => {
  using column = await openWork({ ...MAC_1280, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card, ...SIDEBAR_220 } });
  await column.waitFor("id:work-column >> id:work-card");
  expect(column.viewStyle("id:work-pane")?.backgroundColor).toBe(SURFACE0);
  using popover = await openWork({ storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });
  await popover.press("id:header-work-button");
  await popover.waitFor("id:work-popover >> id:work-card");
  expect(popover.viewStyle("id:work-popover >> id:work-card")?.backgroundColor).toBe(SURFACE1);
}, 60_000);

// ---- Tasks: the Work column's section on a wide window, the composer's pill everywhere else ----

const PILL = "id:agent-task-list-header";
const SECTION = "id:work-column >> id:work-tasks";
const OPEN = { [WORK_TASKS_KEY]: "open" };
const withTasks = (route: string, extra: Record<string, string> = {}) => ({ [WORK_ROUTE_KEY]: route, ...OPEN, ...extra });
/** Where the tasks are: the column's section and the composer's pill. One of them, never both and never neither. */
const places = (app: App) => ({ section: app.count("id:work-tasks"), pill: app.count(PILL) });

test("wide: the Tasks section sits in the column after Attention, and the composer has no Tasks pill", async () => {
  using app = await openWork({ ...MAC_1280, storage: withTasks(WORK_IDS.card, SIDEBAR_220) });
  await app.waitFor(SECTION);
  expect(app.count("id:work-task-row")).toBe(7);
  expect(places(app)).toEqual({ section: 1, pill: 0 });
  // The card's order: Attention, Tasks, Links.
  const needs = app.layout("id:work-needs-list")!;
  const tasks = app.layout("id:work-tasks")!;
  const links = app.layout("id:work-links-list")!;
  expect(needs.y + needs.height).toBeLessThanOrEqual(tasks.y + 1);
  expect(tasks.y + tasks.height).toBeLessThanOrEqual(links.y + 1);
  // The progress is the section's note ("3 of 7"); the running task reads as it does in the pill.
  expect(app.shows("id:work-tasks >> text:Tasks")).toBe(true);
  expect(app.shows("id:work-tasks >> text:3/7")).toBe(true);
  expect(app.shows("id:work-tasks >> text:Port the admin routes to the adapter")).toBe(true);
});

test("the Tasks section draws in the card's own scale and weight, not the pill's", async () => {
  using app = await openWork({ ...MAC_1280, storage: withTasks(WORK_IDS.card, SIDEBAR_220) });
  await app.waitFor(SECTION);
  // Settings > Appearance > Work card size: 16 by default, so a title row is sm (14) and the section label xs-medium (13.5).
  const row = app.spanStyle("id:work-task-row >> nth=0 >> text:Read the auth session helpers");
  expect(row.fontSize).toBe(14);
  expect(row.fontWeight).toBeLessThanOrEqual(550);
  expect(app.spanStyle("id:work-tasks >> text:Tasks").fontSize).toBe(13.5);
  expect(app.spanStyle("id:work-tasks >> text:Tasks").fontWeight).toBeLessThanOrEqual(550);
  // The same size as a need title beside it.
  expect(app.spanStyle("text:Pick the admin route slug").fontSize).toBe(14);
});

test("narrower than the column: the composer keeps its Tasks pill, and the Work popover has no Tasks section", async () => {
  using app = await openWork({ storage: withTasks(WORK_IDS.card) });
  await app.waitFor(PILL);
  expect(app.shows("text:3/7 tasks")).toBe(true);
  expect(app.count("id:work-column")).toBe(0);
  expect(places(app)).toEqual({ section: 0, pill: 1 });
  await app.press("id:header-work-button");
  await app.waitFor("id:work-popover >> id:work-card");
  expect(app.count("id:work-tasks")).toBe(0);
  // The pill's panel lists the same seven tasks.
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:work-popover"));
  await app.press(PILL);
  await app.waitFor("id:agent-task-list-header-panel");
  expect(app.count("id:task-list-row")).toBe(7);
});

test("the side panel in the column's place: the tasks are the pill's, for tasks alone too, and Work brings them back to the column", async () => {
  for (const route of [WORK_IDS.card, WORK_IDS.tasks]) {
    using app = await openWork({ ...MAC_1280, storage: withTasks(route, SIDEBAR_220) });
    await app.waitFor(SECTION);
    await app.press("id:side-panel-toggle");
    await app.waitFor("id:side-panel-tab-files");
    await app.waitFor(PILL);
    expect(places(app)).toEqual({ section: 0, pill: 1 });
    await app.press("id:header-work-button");
    await app.waitFor(SECTION);
    await app.waitUntil(() => app.count(PILL) === 0);
  }
});

test("phone: the Work sheet lists the tasks after Attention, on touch-sized rows, and the composer has no Tasks pill", async () => {
  using app = await openWork({ ...PHONE, storage: withTasks(WORK_IDS.card) });
  await app.waitFor("id:session-header >> id:compact-header");
  await app.waitFor("id:composer-work-pill");
  expect(places(app)).toEqual({ section: 0, pill: 0 });
  await app.press("id:composer-work-pill");
  await app.waitFor("id:work-sheet >> id:work-card >> id:work-tasks");
  expect(app.shows("id:work-tasks >> text:3/7")).toBe(true);
  expect(app.count("id:work-task-row")).toBe(7);
  const needs = app.layout("id:work-needs-list")!;
  const tasks = app.layout("id:work-tasks")!;
  expect(needs.y + needs.height).toBeLessThanOrEqual(tasks.y + 1);
  expect(app.layout("id:work-section-tasks")!.height).toBeGreaterThanOrEqual(44);
  expect(app.count(PILL)).toBe(0);
});

test("phone: tasks alone have the Work pill, the menu item and the sheet, which holds the tasks and nothing else", async () => {
  using app = await openWork({ ...PHONE, storage: withTasks(WORK_IDS.tasks) });
  await app.waitFor("id:session-header >> id:compact-header");
  await app.waitFor("id:composer-work-pill");
  expect(app.count(PILL)).toBe(0);
  expect(app.count("id:composer-work-pill-count")).toBe(0);
  await app.press("id:workspace-header-menu-trigger");
  await app.waitFor("id:workspace-header-work");
  await app.press("id:workspace-header-work");
  await app.waitFor("id:work-sheet >> id:work-card >> id:work-tasks");
  expect(app.count("id:work-task-row")).toBe(7);
  expect(app.count("id:work-needs-list")).toBe(0);
  expect(app.count("id:work-links-list")).toBe(0);
});

test("a household chat lists no tasks: no column on a wide window, no Work entry or pill on a phone", async () => {
  for (const window of [MAC_1280, PHONE]) {
    using app = await openWork({ ...window, storage: { ...withTasks(WORK_IDS.tasks), [WORK_HOUSEHOLD_KEY]: "1" } });
    await app.waitFor("id:message-input");
    await app.wait(1000);
    expect(places(app)).toEqual({ section: 0, pill: 0 });
    for (const id of ["work-column", "composer-work-pill", "header-work-button"]) expect([id, app.count("id:" + id)]).toEqual([id, 0]);
  }
});

test("tasks alone make a column on a wide window, and the Work button hides it and brings the pill back", async () => {
  using app = await openWork({ ...MAC_1280, storage: withTasks(WORK_IDS.tasks, SIDEBAR_220) });
  await app.waitFor(SECTION);
  expect(app.count("id:work-task-row")).toBe(7);
  expect(app.count("id:work-needs-list")).toBe(0);
  expect(app.count("id:work-links-list")).toBe(0);
  expect(app.count("id:work-repo-section")).toBe(0);
  expect(places(app)).toEqual({ section: 1, pill: 0 });
  // The button is there (no count: no needs), pressed while the column shows.
  expect(app.viewStyle("id:header-work-button")?.backgroundColor).toBe(SURFACE2);
  expect(app.shows("id:header-work-badge")).toBe(false);
  // Hidden: the tasks are the composer's again, and the button stays to show the column.
  await app.press("id:header-work-button");
  await app.waitUntil(() => app.count("id:work-column") === 0);
  await app.waitFor(PILL);
  expect(places(app)).toEqual({ section: 0, pill: 1 });
  expect(app.viewStyle("id:header-work-button")?.backgroundColor ?? null).toBe(null);
  await app.press("id:header-work-button");
  await app.waitFor(SECTION);
  await app.waitUntil(() => app.count(PILL) === 0);
});

test("tasks alone, narrower than the column: the pill, and no Work button, popover or column", async () => {
  using app = await openWork({ storage: withTasks(WORK_IDS.tasks) });
  await app.waitFor(PILL);
  expect(app.count("id:header-work-button")).toBe(0);
  expect(app.count("id:work-column")).toBe(0);
  expect(places(app)).toEqual({ section: 0, pill: 1 });
});

test("a list with every task done stays, as the pill does: the section reads 7/7, and so does the pill", async () => {
  const done = { [WORK_ROUTE_KEY]: WORK_IDS.tasks, [WORK_TASKS_KEY]: "done" };
  using wide = await openWork({ ...MAC_1280, storage: { ...done, ...SIDEBAR_220 } });
  await wide.waitFor(SECTION);
  expect(wide.shows("id:work-tasks >> text:7/7")).toBe(true);
  expect(wide.count("id:work-task-row")).toBe(7);
  using narrow = await openWork({ storage: done });
  await narrow.waitFor(PILL);
  expect(narrow.shows("text:7/7 tasks")).toBe(true);
});

test("a resize across the column threshold moves the tasks between the column and the pill, never both and never neither", async () => {
  for (const route of [WORK_IDS.card, WORK_IDS.tasks]) {
    using app = await openWork({ ...MAC_1280, storage: withTasks(route, SIDEBAR_220) });
    await app.waitFor(SECTION);
    // Every look at the window while it moves counts one place.
    const seen: string[] = [];
    const look = () => {
      const now = places(app);
      seen.push(`${now.section}+${now.pill}`);
      return now;
    };
    // 1200 pt beside the 220 pt sidebar is 975 pt of content: under the column's 992.
    await app.setViewport(MAC_1200.width, MAC_1200.height);
    await app.waitUntil(() => look().pill === 1 && look().section === 0);
    expect(places(app)).toEqual({ section: 0, pill: 1 });
    await app.setViewport(MAC_1280.width, MAC_1280.height);
    await app.waitUntil(() => look().section === 1 && look().pill === 0);
    expect(places(app)).toEqual({ section: 1, pill: 0 });
    // Across again, with the pill's panel closed: the same seven tasks in the same order on both sides.
    await app.setViewport(MAC_1200.width, MAC_1200.height);
    await app.waitUntil(() => look().pill === 1);
    expect(seen.filter((place) => place !== "1+0" && place !== "0+1")).toEqual([]);
  }
}, 120_000);

// The Tasks section is part of the column: it takes the Work column width setting with the card, and the fit rule is the column's.
test("the Tasks section fills the column at every Work column width, and the composer keeps no pill", async () => {
  using app = await openWork({ ...MAC_1280, width: 1500, storage: withTasks(WORK_IDS.card, SIDEBAR_220) });
  await app.waitFor(SECTION);
  await app.waitUntil(() => cardWidth(app) === 264);
  // The section sits inside the pane by the card's padding, the same at every width.
  const pane = app.layout("id:work-pane")!.width;
  expect(pane - app.layout("id:work-tasks")!.width).toBe(20);
  const tasksWidth = (card: number) => card + 28 - 20;
  const heights: Record<number, number> = {};
  for (const [choice, card] of WIDTH_STEPS) {
    await app.host.send("dev.session-appearance", { workWidth: choice });
    await app.waitUntil(() => cardWidth(app) === card && app.layout("id:work-tasks")?.width === tasksWidth(card));
    for (const row of ["nth=0", "nth=6"]) expect(app.layout(`id:work-task-row >> ${row}`)!.width).toBe(tasksWidth(card));
    expect(places(app)).toEqual({ section: 1, pill: 0 });
    heights[choice] = app.layout("id:work-tasks")!.height;
  }
  // The rows use the room: a long title takes fewer lines in the wider column.
  console.log(`WORK_TASKS_HEIGHT ${JSON.stringify(heights)}`);
  expect(heights[-17]).toBeGreaterThan(heights[40]!);
  expect(heights[10]).toBeGreaterThanOrEqual(heights[25]!);
  expect(heights[25]).toBeGreaterThanOrEqual(heights[40]!);
}, 120_000);

test("tasks alone: each Work column width keeps its column to its own fit line, and the pill is back where it does not fit", async () => {
  // 1280 pt window, 220 pt sidebar: 1055 pt of content, so +40% (1088) does not fit and has no popover to fall back to.
  for (const [choice, column] of [[-17, true], [0, true], [10, true], [25, true], [40, false], [20, true], [60, false]] as const) {
    using app = await openWork({ ...MAC_1280, storage: { ...withTasks(WORK_IDS.tasks, SIDEBAR_220), ...appSettings(choice) } });
    if (column) {
      await app.waitFor(SECTION);
      expect(places(app)).toEqual({ section: 1, pill: 0 });
    } else {
      await app.waitFor(PILL);
      expect(places(app)).toEqual({ section: 0, pill: 1 });
      expect(app.count("id:work-column")).toBe(0);
      expect(app.count("id:header-work-button")).toBe(0);
    }
  }
}, 120_000);
