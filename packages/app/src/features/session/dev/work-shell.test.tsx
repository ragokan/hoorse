// The Work shell over the Work fixture: placement decisions through SessionScreen and the header:
// the 1200 pt popover with the Work button and count, the column at 1280 pt beside a 220 pt sidebar, its width
// setting, and one of Work and the side panel at a time. The rest: work-shell.phone and work-shell.tasks.
//   nsh test src/features/session/dev/work-shell.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { WORK_ROUTE_KEY } from "./WorkEntry";
import { ENTRY, MAC_1200, MAC_1280, SIDEBAR_220, SURFACE2, cardWidth, openWork, appSettings, WIDTH_STEPS, panelTabs } from "./work-shell-kit";

await warmUp(ENTRY, { ...MAC_1200, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });

const near = (a: number, b: number, slack = 1) => Math.abs(a - b) <= slack;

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
