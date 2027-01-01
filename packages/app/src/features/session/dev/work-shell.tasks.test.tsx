// The session's tasks in the Work shell: the Tasks section and no composer pill in the column on a wide window and in the
// phone's Work sheet, the pill and no section everywhere else, a column or a sheet for tasks alone, and a resize between
// the places.
//   nsh test src/features/session/dev/work-shell.tasks.test.tsx
import { type App, expect, test } from "nsh/test";
import { WORK_IDS } from "../../../core/fixtures";
import { warmUp } from "../../../testing/warm-up";
import { WORK_HOUSEHOLD_KEY, WORK_ROUTE_KEY, WORK_TASKS_KEY } from "./WorkEntry";
import { ENTRY, MAC_1200, MAC_1280, PHONE, SIDEBAR_220, SURFACE2, cardWidth, openWork, appSettings, WIDTH_STEPS } from "./work-shell-kit";

await warmUp(ENTRY, { ...MAC_1200, storage: { [WORK_ROUTE_KEY]: WORK_IDS.card } });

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
