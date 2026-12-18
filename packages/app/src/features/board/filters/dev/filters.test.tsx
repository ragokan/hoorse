// Headless tests of the Board's search and Label/Assignee filters over the fake Board source: the Project view asks the
// host with `filter` (an older host's is filtered on the device); the chips, Esc, ⌘F and "Nothing matches".
//   nsh test src/features/board/filters/dev/filters.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { FILTERS_DEV_KEY, PROJECT_INPUTS_KEY } from "./Entry";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1440, height: 860 };
const PHONE = { clock: {}, platform: "ios" as const, width: 390, height: 844, safeArea: { top: 24, bottom: 24 } };
const AURORA = "northwind/aurora";
const CARD = (n: number) => `id:project-card-${AURORA}#${n}`;

const ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "board" }) };

async function openBoard(window: object, filters: object = {}) {
  const app = await open(ENTRY, { ...window, storage: { ...ROUTE, "@hoorse:dev/board": "{}", [FILTERS_DEV_KEY]: JSON.stringify(filters) } });
  await app.waitFor("id:project-toolbar", { timeout: 20_000 });
  return app;
}

const inputs = (app: App): { project: string; expand?: string; filter?: { text?: string; labels?: string[]; assignees?: string[] } }[] =>
  JSON.parse(app.storage()[PROJECT_INPUTS_KEY] ?? "[]");
/** Lets the 250 ms the typed text takes to settle go by. */
const settle = async (app: App) => {
  await app.clock!.fastForward(300);
  await app.wait(50);
};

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

test("Project: typing asks the host with the filter after 250 ms, the columns follow, and the first read sends none", async () => {
  const app = await openBoard(WINDOW);
  await app.waitUntil(() => inputs(app).length >= 1);
  expect(inputs(app)[0]!.filter).toBeUndefined();
  await app.waitFor("id:project-column-to-do");
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "billing");
  await app.wait(50);
  expect(inputs(app)).toHaveLength(1);
  await settle(app);
  await app.waitUntil(() => inputs(app).length === 2);
  expect(inputs(app)[1]!.filter).toEqual({ text: "billing" });
  // To Do 1 (Triage's #701), In Progress 3, Code Review 1.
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
  const app = await openBoard(WINDOW);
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
  const app = await openBoard(WINDOW);
  await app.waitFor("id:project-column-to-do");
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "no such item");
  await settle(app);
  await app.waitFor("id:board-nothing-matches");
  expect(app.shows("id:project-column-to-do")).toBe(false);
  await app.press("id:board-clear-filters");
  await settle(app);
  await app.waitFor("id:project-column-to-do");
  expect(inputs(app).at(-1)!.filter).toBeUndefined();
  app.dispose();
});

test("Project: an older host gets no filter; the device filters the items it has, and the chips list their labels", async () => {
  const app = await openBoard(WINDOW, { older: true });
  await app.waitFor("id:project-column-to-do");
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

test("phone: the field is a full-width row under the header, and the chips are a row under it", async () => {
  const app = await openBoard(PHONE);
  await app.waitFor("id:board-filters");
  expect(app.layout("id:board-filters")!.width).toBeGreaterThan(300);
  await app.press("id:board-search-button");
  await app.waitFor("id:board-search-input");
  const field = app.layout("id:board-search-box")!;
  expect(field.width).toBeGreaterThan(340);
  expect(field.y).toBeLessThan(app.layout("id:board-filters")!.y);
  // To Do first: #701 is billing's, #690 isn't.
  await app.waitFor(CARD(690));
  await app.type("id:board-search-input", "billing");
  await settle(app);
  await app.waitUntil(() => !app.shows(CARD(690)));
  expect(app.shows(CARD(701))).toBe(true);
  app.dispose();
});
