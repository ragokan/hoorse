// Headless tests of the Board's search and Label/Assignee filters over the fake Board source: typing filters My work on
// the device; the Project view asks the host with `filter` (an older host's is filtered on the device); the chips,
// Esc, ⌘F and "Nothing matches".
//   nsh test src/features/board/filters/dev/filters.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { FILTERS_DEV_KEY, PROJECT_INPUTS_KEY } from "./Entry";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1440, height: 860 };
const PHONE = { clock: {}, platform: "ios" as const, width: 390, height: 844, safeArea: { top: 24, bottom: 24 } };
const AURORA = "northwind/aurora";
const ROW = (n: number) => `id:board-row-${AURORA}#${n}`;

const route = (view?: string) => ({ "@hoorse:app/last-route": JSON.stringify({ kind: "board", ...(view ? { view } : {}) }) });

async function openBoard(window: object, view?: string, filters: object = {}) {
  const app = await open(ENTRY, { ...window, storage: { ...route(view), "@hoorse:dev/board": "{}", [FILTERS_DEV_KEY]: JSON.stringify(filters) } });
  await app.waitFor(view === "project" ? "id:project-toolbar" : "id:board-mine-list", { timeout: 20_000 });
  return app;
}

const inputs = (app: App): { project: string; expand?: string; filter?: { text?: string; labels?: string[]; assignees?: string[] } }[] =>
  JSON.parse(app.storage()[PROJECT_INPUTS_KEY] ?? "[]");
const group = (app: App, name: string) => app.accessibility(`id:board-group-${name}`)?.label;
/** Lets the 250 ms the typed text takes to settle go by. */
const settle = async (app: App) => {
  await app.clock!.fastForward(300);
  await app.wait(50);
};

test("My work: the Search button opens a field; typing filters the list and its groups, not the nav count; Esc clears and closes", async () => {
  const app = await openBoard(WINDOW);
  await app.waitFor(ROW(701));
  expect(app.shows("id:board-search")).toBe(false);
  const railTop = app.layout("id:board-today")!.y;
  await app.press("id:board-search-button");
  await app.waitFor("id:board-search-input");
  // The field opens over the list: the Today rail keeps its place.
  expect(app.layout("id:board-today")!.y).toBe(railTop);
  await app.type("id:board-search-input", "billing");
  await app.waitUntil(() => !app.shows(ROW(702)));
  expect(app.shows(ROW(701))).toBe(true);
  expect(group(app, "approved")).toBe("You approved, not merged, 1");
  expect(app.shows("id:board-group-needs")).toBe(false);
  expect(app.accessibility("id:sidebar-board-count")?.label).toBe("4 need you");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.shows(ROW(702)));
  expect(app.shows("id:board-search")).toBe(false);
  expect(group(app, "needs")).toBe("Needs you, 4");
  app.dispose();
});

test("⌘F opens the field with the focus in it; Esc closes it; the button closes an empty field and keeps one with text", async () => {
  const app = await openBoard(WINDOW);
  await app.keyboard.press("mod+f");
  await app.waitFor("id:board-search-input");
  // The focus is in the field: a key goes into it.
  await app.keyboard.press("t");
  await app.waitUntil(() => app.value("id:board-search-input") === "t");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:board-search"));
  await app.press("id:board-search-button");
  await app.waitFor("id:board-search-input");
  await app.press("id:board-search-button");
  await app.waitUntil(() => !app.shows("id:board-search"));
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "zz");
  await app.press("id:board-search-button");
  expect(app.shows("id:board-search-input")).toBe(true);
  expect(app.value("id:board-search-input")).toBe("zz");
  app.dispose();
});

test("My work: the Label menu lists the labels with counts, a pick filters, and Clear puts the list back", async () => {
  const app = await openBoard(WINDOW);
  await app.waitFor("id:board-filter-label");
  expect(app.accessibility("id:board-filter-label")?.label).toBe("Label");
  await app.press("id:board-filter-label");
  await app.waitFor("id:board-filter-label-option-bug");
  expect(app.shows("id:board-filter-label-option-billing")).toBe(true);
  expect(app.shows("id:board-filter-label-option-chore")).toBe(true);
  await app.press("id:board-filter-label-option-bug");
  await app.waitUntil(() => !app.shows(ROW(702)));
  expect(app.shows(ROW(387))).toBe(true);
  expect(app.accessibility("id:board-filter-label")?.label).toBe("Label: 1 picked");
  // The menu stays open for a second pick; a label matches on any overlap.
  await app.press("id:board-filter-label-option-chore");
  await app.waitUntil(() => app.shows(ROW(691)));
  expect(app.shows(ROW(387))).toBe(true);
  expect(app.shows(ROW(701))).toBe(false);
  await app.press("id:board-filter-label-clear");
  await app.waitUntil(() => app.shows(ROW(702)));
  expect(app.accessibility("id:board-filter-label")?.label).toBe("Label");
  app.dispose();
});

test("My work: the Assignee menu lists You first and No assignee last; picks filter, and text and chips combine", async () => {
  const app = await openBoard(WINDOW);
  await app.waitFor("id:board-filter-assignee");
  await app.press("id:board-filter-assignee");
  await app.waitFor("id:board-filter-assignee-option-demo-dev");
  expect(app.texts()).toContain("You");
  expect(app.texts()).toContain("No assignee");
  expect(app.layout("id:board-filter-assignee-option-demo-dev")!.y).toBeLessThan(app.layout("id:board-filter-assignee-option-@none")!.y);
  await app.press("id:board-filter-assignee-option-@none");
  await app.waitUntil(() => !app.shows(ROW(702)));
  expect(app.shows("id:board-row-northwind/harbor-api#1129")).toBe(true);
  await app.press("id:board-filter-assignee-clear");
  await app.waitUntil(() => app.shows(ROW(702)));
  await app.press("id:board-filter-assignee");
  await app.press("id:board-filter-assignee-option-demo-dev");
  await app.keyboard.press("escape");
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "sign-in");
  await app.waitUntil(() => !app.shows(ROW(702)));
  expect(app.shows(ROW(387))).toBe(true);
  app.dispose();
});

test("My work: nothing that matches says so, and Clear filters brings the list back and closes the field", async () => {
  const app = await openBoard(WINDOW);
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "no such item");
  await app.waitFor("id:board-nothing-matches");
  expect(app.shows("id:board-mine-list")).toBe(false);
  expect(app.texts()).toContain("Nothing matches");
  await app.press("id:board-clear-filters");
  await app.waitFor("id:board-mine-list");
  expect(app.shows("id:board-search")).toBe(false);
  expect(app.shows(ROW(702))).toBe(true);
  app.dispose();
});

test("Pull requests: a search that leaves none says so, and Clear filters brings the grid back and closes the field", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { ...route("pulls"), "@hoorse:dev/board": "{}", [FILTERS_DEV_KEY]: "{}" } });
  const pull = `id:pulls-card-${AURORA}#702`;
  await app.waitFor(pull, { timeout: 20_000 });
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "no such pull request");
  await app.waitFor("id:board-nothing-matches");
  expect(app.shows("id:pulls-grid")).toBe(false);
  await app.press("id:board-clear-filters");
  await app.waitFor(pull);
  expect(app.shows("id:board-search")).toBe(false);
});

test("Project: typing asks the host with the filter after 250 ms, the columns follow, and the first read sends none", async () => {
  const app = await openBoard(WINDOW, "project");
  await app.waitUntil(() => inputs(app).length >= 1);
  expect(inputs(app)[0]!.filter).toBeUndefined();
  await app.waitFor("id:project-column-triage");
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "billing");
  await app.wait(50);
  expect(inputs(app)).toHaveLength(1);
  await settle(app);
  await app.waitUntil(() => inputs(app).length === 2);
  expect(inputs(app)[1]!.filter).toEqual({ text: "billing" });
  // Triage 1, In Progress 3, Code Review 1.
  await app.waitUntil(() => app.texts().includes("Team 5"));
  expect(app.shows("id:project-column-in-progress")).toBe(true);
  // Esc reads again without a filter.
  await app.keyboard.press("escape");
  await settle(app);
  await app.waitUntil(() => inputs(app).length === 3);
  expect(inputs(app)[2]!.filter).toBeUndefined();
  app.dispose();
});

test("Project: the chips filter at once, labels and assignees together, and 'Show more' keeps the filter", async () => {
  const app = await openBoard(WINDOW, "project");
  await app.waitFor("id:board-filter-label");
  await app.press("id:board-filter-label");
  await app.press("id:board-filter-label-option-billing");
  await app.waitUntil(() => inputs(app).length === 2);
  expect(inputs(app)[1]!.filter).toEqual({ labels: ["billing"] });
  await app.keyboard.press("escape");
  await app.press("id:board-filter-assignee");
  await app.press("id:board-filter-assignee-option-mira");
  await app.waitUntil(() => inputs(app).length === 3);
  expect(inputs(app)[2]!.filter).toEqual({ labels: ["billing"], assignees: ["mira"] });
  await app.keyboard.press("escape");
  // Done holds 222 older finished items; the host shows five of the matches, and "Show more" asks for the rest.
  await app.press("id:board-filter-label");
  await app.press("id:board-filter-label-clear");
  await app.press("id:board-filter-assignee");
  await app.press("id:board-filter-assignee-clear");
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "older finished");
  await settle(app);
  await app.waitFor("id:project-more-done");
  await app.press("id:project-more-done");
  await app.waitUntil(() => inputs(app).at(-1)?.expand === "opt_done");
  expect(inputs(app).at(-1)!.filter).toEqual({ text: "older finished" });
  app.dispose();
});

test("Project: nothing that matches says so, and Clear filters brings the columns back", async () => {
  const app = await openBoard(WINDOW, "project");
  await app.waitFor("id:project-column-triage");
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "no such item");
  await settle(app);
  await app.waitFor("id:board-nothing-matches");
  expect(app.shows("id:project-column-triage")).toBe(false);
  await app.press("id:board-clear-filters");
  await settle(app);
  await app.waitFor("id:project-column-triage");
  expect(inputs(app).at(-1)!.filter).toBeUndefined();
  app.dispose();
});

test("Project: an older host gets no filter; the device filters the items it has, and the chips list their labels", async () => {
  const app = await openBoard(WINDOW, "project", { older: true });
  await app.waitFor("id:project-column-triage");
  await app.waitFor("id:board-filter-label");
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "billing");
  await app.waitUntil(() => app.texts().includes("Team 5"));
  await app.press("id:board-filter-label");
  await app.press("id:board-filter-label-option-tracking");
  await app.waitUntil(() => app.texts().includes("Team 1"));
  await settle(app);
  expect(inputs(app).every((input) => input.filter === undefined)).toBe(true);
  app.dispose();
});

test("phone: the field is a full-width row under the header, and the chips are a row under the view switch", async () => {
  const app = await openBoard(PHONE);
  await app.waitFor("id:board-filters");
  expect(app.layout("id:board-filters")!.width).toBeGreaterThan(300);
  await app.press("id:board-search-button");
  await app.waitFor("id:board-search-input");
  const field = app.layout("id:board-search-box")!;
  expect(field.width).toBeGreaterThan(340);
  expect(field.y).toBeLessThan(app.layout("id:board-filters")!.y);
  await app.type("id:board-search-input", "billing");
  await app.waitUntil(() => !app.shows(ROW(702)));
  expect(app.shows(ROW(701))).toBe(true);
  app.dispose();
});
