// Headless tests of the Board's section in the sidebar and its Sources row, over the fake Board source (no daemon, no gh).
//   nsh test src/features/board/dev/sidebar-section.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1440, height: 860 };
const PHONE = { clock: {}, platform: "android" as const, width: 384, height: 832, safeArea: { top: 24, bottom: 24 } };
const HISTORY_ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "history" }) };
const BOARD_ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "board" }) };
const BOARD_PREFS = "@hoorse:board";
const AURORA = "northwind/aurora";
const HARBOR = "northwind/harbor-api";
/** The fixture's Needs you, newest update first: #691 (a session's need), #702, #1129 and #387 (not shown: the fourth). */
const ROWS = [`${AURORA}#691`, `${AURORA}#702`, `${HARBOR}#1129`];
const row = (ref: string) => `id:sidebar-board-row-${ref}`;
const reads = (app: App) => Number(app.storage()["@hoorse:dev/board-mine-reads"] ?? "0");
const MINE_OFF = { assigned: false, authored: false, reviews: false };

function at(storage: Record<string, string>, options: object = {}, window: object = WINDOW) {
  return { ...window, storage: { ...storage, "@hoorse:dev/board": JSON.stringify(options) } };
}

const hiddenRow = { "@hoorse:app-settings": JSON.stringify({ sidebarNavItems: [{ key: "board", visible: false }] }) };

async function openSidebar(storage: Record<string, string> = HISTORY_ROUTE, options: object = {}) {
  const app = await open(ENTRY, at(storage, options));
  await app.waitFor("id:sidebar-machine", { timeout: 10000 });
  return app;
}

/** The app on an Android phone with the session drawer open. */
async function openDrawer(options: object = {}) {
  const app = await open(ENTRY, at(HISTORY_ROUTE, options, PHONE));
  await app.waitFor("id:launch-cover", { state: "gone" });
  const shown = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
  await app.waitUntil(() => shown() || app.shows("id:header-menu-button"));
  if (!shown()) await app.press("id:header-menu-button");
  await app.waitUntil(shown);
  return app;
}

test("the section shows three Needs you items with their reasons, then one summary row", async () => {
  using app = await openSidebar();
  await app.waitFor("id:sidebar-board-section", { timeout: 10000 });
  // The header counts what needs you as text.
  expect(app.accessibility("id:sidebar-board-section-count")?.label).toBe("4 need you");
  expect(app.texts()).toContain("GitHub");
  expect(app.texts()).toContain("4 need you");
  // Three rows, newest update first; the fourth is in the summary.
  const tops = ROWS.map((ref) => app.layout(row(ref))?.y ?? -1);
  expect(tops.every((y) => y >= 0)).toBe(true);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  expect(app.count(row(`${AURORA}#387`))).toBe(0);
  expect(app.accessibility(row(`${AURORA}#702`))?.label).toMatch(/^#702 Move the product into apps\/web \(#691\), Deploy – aurora-web failed, aurora, (\d+[mhd]|now)$/);
  expect(app.accessibility(row(`${AURORA}#691`))?.label).toContain("session needs you");
  expect(app.accessibility(row(`${HARBOR}#1129`))?.label).toContain("2 unresolved review threads");
  // A failing check's reason is red text; the others are muted.
  expect(app.spanStyle("text:Deploy – aurora-web failed").color).not.toBe(app.spanStyle("text:2 unresolved review threads").color);
  // 1 more needs you, then what waits (3 waiting and 1 approved) and what shipped.
  expect(app.accessibility("id:sidebar-board-summary")?.label).toBe("1 more needs you · 4 waiting · 5 shipped today");
  // Sits above the Sessions header.
  expect(app.layout("id:sidebar-board-summary")!.y < app.layout("id:sidebar-sessions-header")!.y).toBe(true);
  // Text only: nothing draws the Board row's old dot, and no text is under 12 pt.
  expect(app.count("id:sidebar-board-dot")).toBe(0);
  for (const text of ["4 need you", "Deploy – aurora-web failed", "1 more needs you · 4 waiting · 5 shipped today"])
    expect(app.spanStyle(`text:${text}`).fontSize).toBeGreaterThanOrEqual(12);
});

test("fewer than four need you: no \"more\" part, and the header counts them", async () => {
  using app = await openSidebar(HISTORY_ROUTE, { sources: { mine: { assigned: true, authored: false, reviews: true } } });
  await app.waitFor("id:sidebar-board-section", { timeout: 10000 });
  expect(app.accessibility("id:sidebar-board-section-count")?.label).toBe("2 need you");
  expect(app.count(row(`${AURORA}#691`))).toBe(1);
  expect(app.count(row(`${AURORA}#387`))).toBe(1);
  expect(app.accessibility("id:sidebar-board-summary")?.label).not.toContain("more");
});

test("nothing needs you, gh can't read, or the host is older: no section, no gap", async () => {
  const quiet = await openSidebar(HISTORY_ROUTE, { sources: { mine: MINE_OFF } });
  await quiet.waitUntil(() => reads(quiet) >= 1);
  await quiet.wait(300);
  expect(quiet.count("id:sidebar-board-section")).toBe(0);
  expect(quiet.shows("id:sidebar-board-summary")).toBe(false);
  quiet.dispose();
  const signedOut = await openSidebar(HISTORY_ROUTE, { gh: "signed-out" });
  await signedOut.waitUntil(() => reads(signedOut) >= 1);
  await signedOut.wait(300);
  expect(signedOut.count("id:sidebar-board-section")).toBe(0);
  signedOut.dispose();
  const older = await openSidebar(HISTORY_ROUTE, { outdated: true });
  await older.wait(500);
  expect(older.count("id:sidebar-board-section")).toBe(0);
  older.dispose();
});

test("pressing a row opens its item page and marks the row; the summary row opens My work", async () => {
  using app = await openSidebar();
  await app.waitFor(row(`${AURORA}#702`), { timeout: 10000 });
  await app.press(row(`${AURORA}#702`));
  await app.waitFor("id:board-item-slot");
  await app.waitUntil(() => app.accessibility(row(`${AURORA}#702`))?.selected === true);
  expect(app.accessibility(row(`${AURORA}#691`))?.selected).toBe(false);
  // The summary row leaves the item for the list.
  await app.press("id:sidebar-board-summary");
  await app.waitFor("id:board-mine-list");
  expect(app.shows("id:board-item-slot")).toBe(false);
});

test("rows keep the pointer's 28 pt press area and the sidebar's row type", async () => {
  using app = await openSidebar();
  await app.waitFor(row(`${AURORA}#702`), { timeout: 10000 });
  for (const ref of ROWS) expect(app.layout(row(ref))!.height).toBeGreaterThanOrEqual(28);
  expect(app.layout("id:sidebar-board-summary")!.height).toBeGreaterThanOrEqual(28);
  // The same inset as the nav rows beside them: the sessions list's 8 pt.
  expect(app.layout(row(`${AURORA}#702`))!.x).toBe(app.layout("id:sidebar-history")!.x);
});

test("Hide from sidebar turns the section off; the Sources sheet turns it back on", async () => {
  using app = await openSidebar(BOARD_ROUTE);
  await app.waitFor("id:sidebar-board-section", { timeout: 10000 });
  await app.rightClick("id:sidebar-board-section-header");
  await app.waitFor("id:sidebar-board-hide");
  expect(app.texts()).toContain("Hide from sidebar");
  await app.press("id:sidebar-board-hide");
  await app.waitUntil(() => app.count("id:sidebar-board-section") === 0);
  expect(JSON.parse(app.storage()[BOARD_PREFS] ?? "{}").sidebarSection).toBe(false);
  // The Board row and its count stay.
  expect(app.shows("id:sidebar-board-count")).toBe(true);
  await app.press("id:board-sources-button");
  await app.waitFor("id:sources-sidebar-section");
  expect(app.accessibility("id:sources-sidebar-section")?.checked).toBe("false");
  await app.press("id:sources-sidebar-section");
  await app.waitFor("id:sidebar-board-section");
  expect(JSON.parse(app.storage()[BOARD_PREFS] ?? "{}").sidebarSection).toBe(true);
});

test("a device that turned it off has no section after a restart", async () => {
  using app = await open(ENTRY, at({ ...HISTORY_ROUTE, [BOARD_PREFS]: JSON.stringify({ sidebarSection: false }) }));
  await app.waitFor("id:sidebar-board-count", { timeout: 10000 });
  await app.wait(300);
  expect(app.count("id:sidebar-board-section")).toBe(0);
});

test("the section polls with the Board row: one read a window, and it reads with the row hidden", async () => {
  const both = await openSidebar();
  await both.waitFor("id:sidebar-board-section", { timeout: 10000 });
  await both.wait(100);
  // The row's count and the section share the reading: one read, not two.
  expect(reads(both)).toBe(1);
  await both.clock!.fastForward(4 * 60_000);
  await both.wait(100);
  expect(reads(both)).toBe(1);
  await both.clock!.fastForward(61_000);
  await both.waitUntil(() => reads(both) === 2);
  await both.wait(100);
  expect(reads(both)).toBe(2);
  both.dispose();
  // With the row hidden the section is the only reader, and still reads once a window.
  const alone = await openSidebar({ ...HISTORY_ROUTE, ...hiddenRow });
  await alone.waitFor("id:sidebar-board-section", { timeout: 10000 });
  expect(alone.count("id:sidebar-board")).toBe(0);
  await alone.wait(100);
  expect(reads(alone)).toBe(1);
  await alone.clock!.fastForward(5 * 60_000 + 1_000);
  await alone.waitUntil(() => reads(alone) === 2);
  alone.dispose();
  // Hidden row and hidden section: nothing reads.
  const none = await openSidebar({ ...HISTORY_ROUTE, ...hiddenRow, [BOARD_PREFS]: JSON.stringify({ sidebarSection: false }) });
  await none.clock!.fastForward(6 * 60_000);
  await none.clock!.fastForward(6 * 60_000);
  await none.wait(100);
  expect(reads(none)).toBe(0);
  none.dispose();
});

test("phone drawer: rows are 44 pt, and a row closes the drawer before it opens the item", async () => {
  using app = await openDrawer();
  await app.waitFor("id:sidebar-board-section", { timeout: 10000 });
  for (const ref of ROWS) expect(app.layout(row(ref))!.height).toBeGreaterThanOrEqual(44);
  expect(app.layout("id:sidebar-board-summary")!.height).toBeGreaterThanOrEqual(44);
  await app.press(row(`${AURORA}#702`));
  await app.waitFor("id:board-item-sheet", { timeout: 10000 });
  await app.waitUntil(() => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 1) < 0.5);
});
