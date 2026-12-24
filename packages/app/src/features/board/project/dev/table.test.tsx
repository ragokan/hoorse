// The Project view as a Table (NSH's DataTable) over the A0 Board fixture: the layout switch and its saved preference,
// groups with Done folded, Mine and Team (counts; the tint is table-model.test.ts's), Show more, row press, an issue's
// pull requests as rows under it, the columns keeping their widths, the row height, the right click on every item row,
// the status labels' sizes and the phone, which has no switch and no table. The DataTable's rows are its own: a row's test id is on its Title cell, and
// the other cells are found by the line they sit on.
//   nsh test src/features/board/project/dev/table.test.tsx
import { expect, open, test, type App } from "nsh/test";
import { TABLE_COLUMN_WIDTH } from "../table-model";

const KEY = "@hoorse:dev/board-project";
const PREFS = "@hoorse:board";
const SETTINGS = "@hoorse:app-settings";

async function start(width = 1600, prefs: object = { projectLayout: "table" }, settings?: object, variant = "team"): Promise<App> {
  return open("./Entry.tsx", {
    platform: "macos",
    width,
    height: 1000,
    storage: {
      [KEY]: JSON.stringify({ variant }),
      [PREFS]: JSON.stringify(prefs),
      ...(settings ? { [SETTINGS]: JSON.stringify(settings) } : {}),
    },
  });
}

const row = (number: number) => `id:table-row-northwind/aurora#${number}`;
const TABLE = "id:project-data-table";

/** A cell sits in its row when it is on the row's line: the table's cells are not inside the Title cell. */
function onRow(app: App, rowSelector: string, cell: string): boolean {
  const line = app.layout(rowSelector);
  if (!line) return false;
  for (let i = 0; i < app.count(cell); i++) {
    const at = app.layout(`${cell} >> nth=${i}`);
    if (at && at.y >= line.y - 0.5 && at.y + at.height <= line.y + line.height + 0.5) return true;
  }
  return false;
}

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
  // Show more is the last row of the group, below the window's fold.
  await app.scroll(TABLE, 3000);
  await app.waitFor("id:table-more-done");
  expect(app.texts()).toContain("Show 221 more");
  // A second press folds it again; another group folds on its own.
  await app.scroll(TABLE, -3000);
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
  await app.scroll(TABLE, 3000);
  await app.waitFor("id:table-more-done");
  await app.press("id:table-more-done");
  await app.waitFor("id:table-more-done", { state: "gone" });
  await app.scroll(TABLE, -100000);
  await app.waitFor(row(671));
});

test("Mine shows only your rows and takes the server's Mine counts", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  expect(app.shows(row(640))).toBe(true);
  expect(app.texts()).toContain("Mine 9");
  expect(app.texts()).toContain("Team 236");
  await app.press("id:project-filter-mine");
  await app.waitFor(row(640), { state: "gone" });
  expect(app.shows(row(691))).toBe(true);
  expect(app.shows(row(701))).toBe(false);
  // Under Mine the table fits the window: Done's Show more is on screen.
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
  expect(onRow(app, row(640), "id:table-avatar-ines")).toBe(true);
  expect(onRow(app, row(691), "id:table-avatar-ines")).toBe(false);
});

test("the Assignee cell shows three people and +N for the rest, inside its column", async () => {
  using app = await start(1600, { projectLayout: "table" }, undefined, "crowd");
  await app.waitFor(row(584), { timeout: 20_000 });
  // #584 has six assignees.
  for (const login of ["mira", "tomas", "ines"]) expect(onRow(app, row(584), `id:table-avatar-${login}`)).toBe(true);
  expect(onRow(app, row(584), "id:table-avatar-review-bot")).toBe(false);
  expect(onRow(app, row(584), "text:+3")).toBe(true);
});

test("pressing a row opens the item", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  await app.press(row(691));
  await app.waitFor("id:project-opened");
  expect(app.texts()).toContain("northwind/aurora#691");
});

test("the arrow keys show the row they are on, a group's and your own tinted ones too; a press leaves no mark", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  const marked = () =>
    Array.from({ length: app.count("role:row") }, (_, i) => `role:row >> nth=${i}`)
      .filter((line) => app.viewStyle(line)?.backgroundColor === "#282828ff")
      .map((line) => app.texts(line)[0]);
  const down = async (label: string) => {
    await app.keyboard.press("down");
    const lines = marked();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(label);
  };
  // The table selects #641's row on a press, as it did, without a mark; the keys go on from there.
  await app.press(row(641));
  await app.waitFor("id:project-opened");
  await app.hover("id:project-filter");
  expect(marked()).toEqual([]);
  await down("Code Review");
  await down("#691");
  await down("#702");
  await down("#640");
  // Return opens the marked row; a press on it, or on another, takes the mark away.
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("northwind/aurora#640"));
  await app.press(row(640));
  await app.hover("id:project-filter");
  expect(marked()).toEqual([]);
  await down("#584");
  await app.press(row(433));
  await app.hover("id:project-filter");
  expect(marked()).toEqual([]);
});

test("a right click on an issue's row opens the item menu at the pointer and its action runs; a group's row has none", async () => {
  using app = await start();
  await app.waitFor(row(387), { timeout: 20_000 });
  await app.rightClick("id:table-group-done");
  expect(app.shows("id:board-start-in")).toBe(false);
  await app.rightClick(row(387));
  await app.waitFor("id:board-start-in");
  expect(app.shows("text:Start session in…")).toBe(true);
  expect(app.shows("text:Open on GitHub")).toBe(true);
  // By the row, not at a corner of the table.
  const line = app.layout(row(387))!;
  const first = app.layout("id:board-start-in")!;
  expect(first.y).toBeGreaterThan(line.y - 8);
  expect(first.y).toBeLessThan(line.y + 160);
  // The menu reads what GitHub lets the user do with the item as it opens (#387 is already yours: Assign is off), and Watch writes.
  await app.waitFor("text:Already assigned to you");
  expect(app.accessibility("id:board-assign")?.disabled).toBe(true);
  await app.press("id:board-watch");
  await app.waitFor("text:Watching #387 on GitHub");
  // The menu is gone with its choice; a press on the row still opens the item.
  await app.waitFor("id:board-start-in", { state: "gone" });
  await app.press(row(387));
  await app.waitFor("id:project-opened");
});

test("a right click on a pull request's row under its issue opens the item menu for the pull request, by its row", async () => {
  using app = await start();
  const pull = "id:table-pull-northwind/aurora#702";
  await app.waitFor(pull, { timeout: 20_000 });
  await app.rightClick(pull);
  await app.waitFor("id:board-start-in");
  for (const label of ["Start session in…", "Assign to me", "Watch on GitHub", "Open on GitHub"]) expect(app.shows(`text:${label}`)).toBe(true);
  const line = app.layout(pull)!;
  const first = app.layout("id:board-start-in")!;
  expect(first.y).toBeGreaterThan(line.y - 8);
  expect(first.y).toBeLessThan(line.y + 160);
  // The menu is the pull request's own, not its issue's (#691): Watch writes #702.
  await app.waitFor("text:Assign to me");
  await app.press("id:board-watch");
  await app.waitFor("text:Watching #702 on GitHub");
  await app.waitFor("id:board-start-in", { state: "gone" });
  // A press on the row still opens the pull request.
  await app.press(pull);
  await app.waitFor("id:project-opened");
  expect(app.texts()).toContain("northwind/aurora#702");
});

test("a right click opens the item menu on a pull request that is a card of its own, and on every nested pull request", async () => {
  using app = await start();
  await app.waitFor(row(701), { timeout: 20_000 });
  // #701 is a pull request on the board with no issue; #693 is one of #639's.
  for (const target of [row(701), "id:table-pull-northwind/aurora#693"]) {
    await app.rightClick(target);
    await app.waitFor("id:board-start-in");
    await app.keyboard.press("escape");
    await app.waitFor("id:board-start-in", { state: "gone" });
  }
});

test("an issue's pull requests are rows under it: number and title, checks, review, diff and session; the issue's row has none", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  const pull = (number: number) => `id:table-pull-northwind/aurora#${number}`;
  const diff = (number: number) => `id:table-diff-northwind/aurora#${number}`;
  // #691 is closed by #702, failing one check and waiting on a review; the session links both.
  await app.waitFor(pull(702));
  expect(app.accessibility(pull(702))?.label).toBe("#702 Move the product into apps/web (#691)");
  expect(onRow(app, pull(702), "text:11/12")).toBe(true);
  expect(onRow(app, pull(702), "text:Review required")).toBe(true);
  expect(onRow(app, row(691), "id:table-session-ses_fx_board_691")).toBe(true);
  expect(onRow(app, row(691), "text:11/12")).toBe(false);
  // The child row is indented under its issue's row, right after it.
  const parent = app.layout(row(691))!;
  const child = app.layout(pull(702))!;
  expect(Math.abs(child.y - (parent.y + parent.height))).toBeLessThanOrEqual(1);
  // #692 and #693 close #642 and #639: rows under them, never rows of their own; each diff shows whole.
  expect(app.shows(row(692))).toBe(false);
  expect(app.shows(row(693))).toBe(false);
  await app.waitFor(diff(693));
  await app.waitFor(diff(692));
  expect(onRow(app, pull(693), diff(693))).toBe(true);
  expect(onRow(app, pull(692), diff(692))).toBe(true);
  expect(app.layout(diff(692))!.width).toBeLessThan(TABLE_COLUMN_WIDTH.pull);
  // A row opens its pull request.
  await app.press(pull(693));
  await app.waitFor("id:project-opened");
  expect(app.texts()).toContain("northwind/aurora#693");
});

test("the columns keep their widths and the table scrolls sideways when they do not fit", async () => {
  using app = await start(1600);
  await app.waitFor("text:Session", { timeout: 20_000 });
  const wide = app.layout(row(691))!;
  for (const title of ["Status", "Assignee", "Pull request", "Checks", "Review", "Session", "Updated"]) expect(app.texts()).toContain(title);
  // A narrow window drops no column: Title gives up room down to its least width, and the table scrolls to the rest.
  await app.setViewport(780, 1000);
  await app.waitFor("text:Status");
  expect(app.texts()).not.toContain("Updated");
  const narrow = app.layout(row(691))!;
  expect(narrow.width).toBeGreaterThanOrEqual(200);
  expect(narrow.width).toBeLessThan(wide.width);
  await app.wheel(TABLE, { x: 800 });
  await app.waitFor("text:Updated");
});

test("a row is 40 pt at the default Work card size and grows with it; a group's row is as tall", async () => {
  {
    using small = await start();
    await small.waitFor(row(691), { timeout: 20_000 });
    expect(small.layout(row(691))?.height).toBe(40);
    expect(small.layout("id:table-pull-northwind/aurora#702")?.height).toBe(40);
    expect(small.layout("id:table-group-done")?.height).toBe(40);
  }
  using large = await start(1600, { projectLayout: "table" }, { workFontSize: 21 });
  await large.waitFor(row(691), { timeout: 20_000 });
  expect(large.layout(row(691))!.height).toBeGreaterThan(40);
  expect(large.layout("id:table-group-done")!.height).toBe(large.layout(row(691))!.height);
});

test("the status labels are a step up: a group's name and count, and a row's Status cell", async () => {
  using app = await start();
  await app.waitFor(row(691), { timeout: 20_000 });
  // The interface ladder at its defaults on a pointer: a name was sm (13) and is picker (14), a count was xs (12.5) and is sm (13).
  // The Status cell is the Work card's ladder: it was xs (13.5) and is sm (14), the row's primary line.
  const group = "id:table-group-code-review";
  expect(app.spanStyle(`${group} >> text:Code Review`).fontSize).toBe(14);
  expect(app.spanStyle("id:table-count-code-review >> text:4").fontSize).toBe(13);
  expect(app.spanStyle(`id:table-status-northwind/aurora#691 >> text:Code Review`).fontSize).toBe(14);
  // The dot, the name and the count stay on the row's one line.
  const line = app.layout(group)!;
  for (const id of ["id:table-group-name-code-review", "id:table-count-code-review"]) {
    const at = app.layout(id)!;
    expect(Math.abs(at.y + at.height / 2 - (line.y + line.height / 2))).toBeLessThanOrEqual(1);
  }
});

test("the phone has no layout switch and keeps the chips, whatever the saved layout", async () => {
  using app = await start(390);
  await app.waitFor("id:project-chip-code-review", { timeout: 20_000 });
  expect(app.shows("id:project-layout")).toBe(false);
  expect(app.shows("id:project-table")).toBe(false);
  expect(app.shows("id:project-chips")).toBe(true);
});
