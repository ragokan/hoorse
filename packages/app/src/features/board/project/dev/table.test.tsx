// The Project view as a Table over the A0 Board fixture: the layout switch and its saved preference, groups with
// Done folded, Mine and Team (tint and counts), Show more, row press, an issue's pull requests as rows under it,
// columns dropping with the width, the row height,
// and the phone, which has no switch and no table.
//   nsh test src/features/board/project/dev/table.test.tsx
import { expect, open, test, type App } from "nsh/test";

const KEY = "@hoorse:dev/board-project";
const PREFS = "@hoorse:board";
const SETTINGS = "@hoorse:app-settings";

async function start(width = 1600, prefs: object = { projectLayout: "table" }, settings?: object): Promise<App> {
  return open("./Entry.tsx", {
    platform: "macos",
    width,
    height: 1000,
    storage: {
      [KEY]: JSON.stringify({ variant: "team" }),
      [PREFS]: JSON.stringify(prefs),
      ...(settings ? { [SETTINGS]: JSON.stringify(settings) } : {}),
    },
  });
}

const row = (number: number) => `id:table-row-northwind/aurora#${number}`;

test("the switch saves the layout in the device prefs and swaps columns for the table", async () => {
  using app = await start(1600, {});
  await app.waitFor("id:project-board", { timeout: 20_000 });
  expect(app.shows("id:project-table")).toBe(false);
  await app.press("id:project-layout-table");
  await app.waitFor("id:project-table");
  expect(app.shows("id:project-board")).toBe(false);
  await app.waitUntil(() => JSON.parse(app.storage()[PREFS] ?? "{}").projectLayout === "table");
  await app.press("id:project-layout-board");
  await app.waitFor("id:project-board");
  expect(app.shows("id:project-table")).toBe(false);
  await app.waitUntil(() => JSON.parse(app.storage()[PREFS] ?? "{}").projectLayout === "board");
});

test("the switch is two icon segments at the end of the toolbar: no text, and the labels are for screen readers", async () => {
  using app = await start(1600, {});
  await app.waitFor("id:project-layout-table", { timeout: 20_000 });
  expect(app.texts()).not.toContain("Table");
  expect(app.accessibility("id:project-layout-table")?.label).toBe("Table");
  expect(app.accessibility("id:project-layout-board")?.label).toBe("Board");
  // The toolbar is a row: Mine/Team first, the switch last, on the toolbar's right padding.
  const filter = app.layout("id:project-filter")!;
  const layout = app.layout("id:project-layout")!;
  expect(layout.y).toBeLessThan(filter.y + filter.height);
  expect(layout.x).toBeGreaterThan(filter.x + filter.width);
  expect(Math.abs(layout.x + layout.width - (1600 - 20))).toBeLessThanOrEqual(2);
});

test("the table groups the project by Status with their counts; Done starts folded and opens on press", async () => {
  using app = await start();
  await app.waitFor("id:table-group-code-review", { timeout: 20_000 });
  // Triage and Todo are one To Do group.
  for (const group of ["to-do", "in-progress", "code-review", "done"]) expect(app.shows(`id:table-group-${group}`)).toBe(true);
  for (const group of ["triage", "todo"]) expect(app.shows(`id:table-group-${group}`)).toBe(false);
  // Team counts count cards: Done 226.
  expect(app.texts()).toContain("226");
  expect(app.shows(row(691))).toBe(true);
  expect(app.shows(row(701))).toBe(true);
  // Done is folded: its rows and its Show more are not drawn.
  expect(app.shows(row(671))).toBe(false);
  expect(app.shows("id:table-more-done")).toBe(false);
  await app.press("id:table-group-done");
  await app.waitFor(row(671));
  await app.waitFor("id:table-more-done");
  expect(app.texts()).toContain("Show 221 more");
  // A second press folds it again; another group folds on its own.
  await app.press("id:table-group-done");
  await app.waitFor(row(671), { state: "gone" });
  await app.press("id:table-group-to-do");
  await app.waitFor(row(701), { state: "gone" });
  expect(app.shows(row(691))).toBe(true);
});

test("Show more expands the group through board.project", async () => {
  using app = await start();
  await app.waitFor("id:table-group-done", { timeout: 20_000 });
  await app.press("id:table-group-done");
  await app.waitFor("id:table-more-done");
  await app.press("id:table-more-done");
  await app.waitFor("id:table-more-done", { state: "gone" });
  expect(app.shows(row(671))).toBe(true);
});

test("Team tints your rows; Mine shows only them and takes the server's Mine counts", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  // #691 is assigned to the viewer, #640 is not.
  expect(app.viewStyle(row(691))?.backgroundColor).toBeDefined();
  expect(app.viewStyle(row(640))?.backgroundColor).toBeUndefined();
  expect(app.texts()).toContain("Mine 9");
  expect(app.texts()).toContain("Team 236");
  await app.press("id:project-filter-mine");
  await app.waitFor(row(640), { state: "gone" });
  expect(app.shows(row(691))).toBe(true);
  expect(app.shows(row(701))).toBe(false);
  // Under Mine every row is yours: nothing is tinted to tell them apart.
  expect(app.viewStyle(row(691))?.backgroundColor).toBeUndefined();
  await app.press("id:table-group-done");
  await app.waitFor("id:table-more-done");
  expect(app.texts()).toContain("Show 2 more");
  await app.press("id:project-filter-team");
  await app.waitFor(row(640));
});

test("the Assignee cell leaves out your own mark and keeps other people's: your rows are tinted already", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  // #691 is assigned to you alone, #640 to ines.
  expect(app.count("id:table-avatar-demo-dev")).toBe(0);
  expect(app.texts()).not.toContain("you");
  expect(app.shows(`${row(640)} >> id:table-avatar-ines`)).toBe(true);
});

test("pressing a row opens the item", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  await app.press(row(691));
  await app.waitFor("id:project-opened");
  expect(app.texts()).toContain("northwind/aurora#691");
});

test("an issue's pull requests are rows under it: number and title, checks, review, diff and session; the issue's row has none", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  const pull = (number: number) => `id:table-pull-northwind/aurora#${number}`;
  const diff = (number: number) => `id:table-diff-northwind/aurora#${number}`;
  // #691 is closed by #702, failing one check and waiting on a review; the session links both.
  await app.waitFor(pull(702));
  expect(app.accessibility(pull(702))?.label).toBe("#702 Move the product into apps/web (#691)");
  expect(app.shows(`${pull(702)} >> text:11/12`)).toBe(true);
  expect(app.shows(`${pull(702)} >> text:Review required`)).toBe(true);
  expect(app.shows(`${row(691)} >> id:table-session-ses_fx_board_691`)).toBe(true);
  expect(app.count(`${row(691)} >> text:11/12`)).toBe(0);
  // The child row is indented under its issue's row, right after it.
  const parent = app.layout(row(691))!;
  const child = app.layout(pull(702))!;
  expect(Math.abs(child.y - (parent.y + parent.height))).toBeLessThanOrEqual(1);
  // #692 and #693 close #642 and #639: rows under them, never rows of their own; each diff shows whole.
  expect(app.shows(row(692))).toBe(false);
  expect(app.shows(row(693))).toBe(false);
  await app.waitFor(`${pull(693)} >> ${diff(693)}`);
  await app.waitFor(`${pull(692)} >> ${diff(692)}`);
  const head = app.layout("id:project-table-head-pull")!;
  const long = app.layout(`${pull(692)} >> ${diff(692)}`)!;
  expect(long.x + long.width).toBeLessThanOrEqual(head.x + head.width + 0.5);
  // A row opens its pull request.
  await app.press(pull(693));
  await app.waitFor("id:project-opened");
  expect(app.texts()).toContain("northwind/aurora#693");
});
test("columns drop with the table's width: Session below 1100 pt, then Pull request, then Review", async () => {
  using app = await start(1600);
  await app.waitFor("id:project-table-head-session", { timeout: 20_000 });
  expect(app.shows("id:project-table-head-pull")).toBe(true);
  await app.setViewport(1000, 1000);
  await app.waitFor("id:project-table-head-session", { state: "gone" });
  expect(app.shows("id:project-table-head-pull")).toBe(true);
  expect(app.shows("id:project-table-head-review")).toBe(true);
  await app.setViewport(900, 1000);
  await app.waitFor("id:project-table-head-pull", { state: "gone" });
  expect(app.shows("id:project-table-head-review")).toBe(true);
  await app.setViewport(780, 1000);
  await app.waitFor("id:project-table-head-review", { state: "gone" });
  for (const id of ["status", "assignee", "checks", "updated"]) expect(app.shows(`id:project-table-head-${id}`)).toBe(true);
});

test("a row is 36 pt at the default Work card size and grows with it", async () => {
  {
    using small = await start();
    await small.waitFor(row(691), { timeout: 20_000 });
    expect(small.layout(row(691))?.height).toBe(36);
  }
  using large = await start(1600, { projectLayout: "table" }, { workFontSize: 21 });
  await large.waitFor(row(691), { timeout: 20_000 });
  expect(large.layout(row(691))!.height).toBeGreaterThan(36);
});

test("the phone has no layout switch and keeps the chips, whatever the saved layout", async () => {
  using app = await start(390);
  await app.waitFor("id:project-chip-code-review", { timeout: 20_000 });
  expect(app.shows("id:project-layout")).toBe(false);
  expect(app.shows("id:project-table")).toBe(false);
  expect(app.shows("id:project-chips")).toBe(true);
});
