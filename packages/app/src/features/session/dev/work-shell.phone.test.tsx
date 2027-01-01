// The Work shell on a phone (its sheet, from the pill and the Agent actions item), no Work UI without content, on a
// subagent or on a folder screen, and the popover at the smallest window.
//   nsh test src/features/session/dev/work-shell.phone.test.tsx
import { expect, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { PILL_HIT_SLOP } from "../../composer/tracks/bar";
import { WORK_ROUTE_KEY, WORK_SUBAGENT_INPUT_ROUTE, WORK_SUBAGENT_ROUTE } from "./WorkEntry";
import { ENTRY, MAC_1200, MAC_1280, PHONE, SIDEBAR_220, openWork, panelTabs } from "./work-shell-kit";

await warmUp(ENTRY, { ...MAC_1200, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });

const MAC_940 = { platform: "macos" as const, width: 940, height: 640 };
const SURFACE0 = "#171717ff";
const SURFACE1 = "#202020ff";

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
