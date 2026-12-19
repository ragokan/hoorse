// Project view over the A0 Board fixture: columns and counts, the not-started options as one To Do column, Mine
// and Not assigned filtering, Show more, the scope and gh messages, card press, an issue's pull requests in its card, and the phone's
// chips over one column.
//   nsh test src/features/board/project/dev/project.test.tsx
import { expect, open, test, type App } from "nsh/test";

const KEY = "@hoorse:dev/board-project";

async function start(variant = "team", width = 1600, height = 1000, prefs?: object): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: {
      [KEY]: JSON.stringify({ variant }),
      ...(prefs ? { "@hoorse:board": JSON.stringify(prefs) } : {}),
    },
  });
  return app;
}

test("the Team board groups the project into Status columns with their counts", async () => {
  using app = await start("team");
  await app.waitFor("id:project-column-code-review", { timeout: 20_000 });
  const texts = app.texts();
  for (const name of ["To Do", "In Progress", "Code Review", "Done"]) expect(texts).toContain(name);
  // Triage and Todo are the one To Do column.
  for (const name of ["Triage", "Todo"]) expect(texts).not.toContain(name);
  // Filter counts count cards: 239 items less the three pull requests inside their issues' cards; Mine 9.
  expect(texts).toContain("Team 236");
  expect(texts).toContain("Mine 9");
  // Done's header count is 226; its slice shows 5 of them.
  expect(texts).toContain("226");
  expect(app.shows("id:project-count-code-review")).toBe(true);
  expect(app.shows("id:project-column-done")).toBe(true);
  // Each item sits in its own column.
  expect(app.shows("id:project-column-code-review")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#691")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#640")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(true);
  expect(app.shows("id:project-column-to-do")).toBe(true);
  for (const slug of ["triage", "todo"]) expect(app.shows(`id:project-column-${slug}`)).toBe(false);
  // #691's card: its pull request's row with checks and review, and the session chip from sessionsByRef.
  expect(texts).toContain("11/12");
  expect(texts).toContain("Review required");
  expect(app.shows("id:project-session-ses_fx_board_691")).toBe(true);
  expect(texts).toContain("Aurora #691 – Move the product into apps/web");
  // A quiet pill on #433 (updated 28 days ago).
  expect(texts).toContain("quiet 28d");
  // PR #702 is not a project item of the fixture: it is a row in #691's card.
  expect(app.shows("id:project-card-northwind/aurora#702")).toBe(false);
  expect(app.shows("id:project-card-pull-northwind/aurora#702")).toBe(true);
});

test("a column's name and count are a step up from the interface's small text, on one line with the dot", async () => {
  using app = await start("team");
  await app.waitFor("id:project-column-code-review", { timeout: 20_000 });
  // At the defaults on a pointer: the name was sm (13) and is picker (14), the count was xs (12.5) and is sm (13).
  expect(app.spanStyle("id:project-column-code-review >> text:Code Review").fontSize).toBe(14);
  expect(app.spanStyle("id:project-count-code-review >> text:4").fontSize).toBe(13);
  const name = app.layout("id:project-name-code-review")!;
  const count = app.layout("id:project-count-code-review")!;
  expect(Math.abs(name.y + name.height / 2 - (count.y + count.height / 2))).toBeLessThanOrEqual(1);
});

test("Mine hides others' cards and switches every count to the server's Mine counts", async () => {
  using app = await start("team");
  await app.waitFor("id:project-card-northwind/aurora#691", { timeout: 20_000 });
  expect(app.shows("id:project-card-northwind/aurora#584")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(true);
  await app.press("id:project-filter-mine");
  await app.waitFor("id:project-card-northwind/aurora#584", { state: "gone" });
  expect(app.shows("id:project-card-northwind/aurora#691")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(false);
  const texts = app.texts();
  expect(texts).toContain("Mine 9");
  expect(texts).toContain("Team 236");
  expect(texts).toContain("7");
  // Mine's Done: 5 shown, 2 more.
  await app.waitFor("id:project-more-done");
  expect(app.texts()).toContain("Show 2 more");
  expect(app.texts()).not.toContain("Show 221 more");
  // Back to Team brings the others back.
  await app.press("id:project-filter-team");
  await app.waitFor("id:project-card-northwind/aurora#584");
  await app.waitFor("id:project-more-done");
  expect(app.texts()).toContain("Show 221 more");
});

test("Not assigned, beside Mine, keeps the cards with no assignee and shows the server's Not assigned counts", async () => {
  using app = await start("team");
  await app.waitFor("id:project-card-northwind/aurora#691", { timeout: 20_000 });
  // The segments in order: Mine, Not assigned, Team; the fixture's two cards with no assignee are pull requests in To Do.
  expect(app.texts().filter((text) => /^(Mine|Not assigned|Team) \d+$/.test(text))).toEqual(["Mine 9", "Not assigned 2", "Team 236"]);
  await app.press("id:project-filter-unassigned");
  await app.waitFor("id:project-card-northwind/aurora#691", { state: "gone" });
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#690")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#584")).toBe(false);
  expect(app.texts().filter((text) => text === "No items")).toHaveLength(3);
  await app.press("id:project-filter-team");
  await app.waitFor("id:project-card-northwind/aurora#691");
});

test("a saved Not assigned opens on it", async () => {
  using app = await start("team", 1600, 1000, { mineOnly: "unassigned", startFolders: {} });
  await app.waitFor("id:project-card-northwind/aurora#701", { timeout: 20_000 });
  expect(app.shows("id:project-card-northwind/aurora#691")).toBe(false);
});

test("pressing a card opens the item through onOpenItem", async () => {
  using app = await start("team");
  await app.waitFor("id:project-card-northwind/aurora#691", { timeout: 20_000 });
  await app.press("id:project-card-northwind/aurora#691");
  await app.waitFor("id:project-opened");
  expect(app.texts()).toContain("northwind/aurora#691");
});

test("a token without read:project shows the scope message", async () => {
  using app = await start("scope");
  await app.waitFor("id:project-scope-missing", { timeout: 20_000 });
  expect(app.texts()).toContain("Add the project scope on studio: gh auth refresh -s project");
});

test("gh signed out says so on the host", async () => {
  using app = await start("gh");
  await app.waitFor("id:project-gh-note", { timeout: 20_000 });
  expect(app.texts()).toContain("gh isn't signed in on studio. Run gh auth login there");
});

test("the phone shows status chips over one column and switches columns with the chips", async () => {
  using app = await start("team", 390, 844);
  await app.waitFor("id:project-chip-code-review", { timeout: 20_000 });
  // No sideways board scroller: chips only.
  expect(app.shows("id:project-board")).toBe(false);
  expect(app.shows("id:project-chips")).toBe(true);
  // The default column is To Do (first with items): #701 shows, #691 does not. Triage and Todo have no chips of their own.
  expect(app.shows("id:project-column-to-do")).toBe(true);
  for (const slug of ["triage", "todo"]) expect(app.shows(`id:project-chip-${slug}`)).toBe(false);
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#691")).toBe(false);
  await app.press("id:project-chip-code-review");
  await app.waitFor("id:project-card-northwind/aurora#691");
  expect(app.shows("id:project-column-code-review")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(false);
  await app.press("id:project-chip-done");
  await app.waitFor("id:project-column-done");
  await app.waitFor("id:project-more-done");
  expect(app.texts()).toContain("Show 221 more");
  // Show more on the phone expands Done.
  await app.press("id:project-more-done");
  await app.waitFor("id:project-more-done", { state: "gone" });
});
test("an issue's pull requests are rows in its card, and a pull request that closes an issue on the board is no card of its own", async () => {
  using app = await start("team");
  await app.waitFor("id:project-card-northwind/aurora#642", { timeout: 20_000 });
  // #692 and #693 are project items in Triage, but they close #642 and #639: they are rows in those cards, and
  // To Do counts Triage's three cards.
  expect(app.shows("id:project-card-northwind/aurora#692")).toBe(false);
  expect(app.shows("id:project-card-northwind/aurora#693")).toBe(false);
  expect(app.layout("id:project-column-to-do >> text:3")).not.toBeNull();
  expect(app.accessibility("id:project-card-pull-northwind/aurora#692")?.label).toBe("#692 Admin: export the user list as CSV");
  expect(app.accessibility("id:project-card-pull-northwind/aurora#693")?.label).toBe("#693 Checkout: show the tax line before payment");
  // The row sits inside its issue's card, under the issue's own part.
  const card = app.layout("id:project-card-northwind/aurora#642")!;
  const pull = app.layout("id:project-card-pull-northwind/aurora#692")!;
  expect(pull.y).toBeGreaterThanOrEqual(card.y + card.height - 0.5);
  expect(Math.abs(pull.x - card.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(pull.width - card.width)).toBeLessThanOrEqual(1);
  // A done issue's pull requests, merged or closed, are rows too.
  expect(app.shows("id:project-card-pull-northwind/aurora#686")).toBe(true);
  expect(app.shows("id:project-card-pull-northwind/aurora#685")).toBe(true);
  // A row opens its pull request, not the issue.
  await app.press("id:project-card-pull-northwind/aurora#692");
  await app.waitFor("id:project-opened");
  expect(app.texts()).toContain("northwind/aurora#692");
});
test("cards leave out your own initials and, with every linked session in one folder, the folder tile", async () => {
  using app = await start("team");
  await app.waitFor("id:project-session-ses_fx_board_691", { timeout: 20_000 });
  // #691 is assigned to you alone: no initials. #584 is mira's: hers stay.
  expect(app.count("id:project-avatar-demo-dev")).toBe(0);
  expect(app.shows("id:project-avatar-mira")).toBe(true);
  expect(app.count("id:project-session-tile-ses_fx_board_691")).toBe(0);
  // The chip keeps its height and left padding; the title starts where the tile was.
  const chip = app.layout("id:project-session-ses_fx_board_691")!;
  expect(chip.height >= 26).toBe(true);
});

test("with linked sessions in two folders, the folder tile tells them apart", async () => {
  using app = await start("two-folders");
  await app.waitFor("id:project-session-ses_fx_board_691", { timeout: 20_000 });
  expect(app.shows("id:project-session-tile-ses_fx_board_691")).toBe(true);
});

test("an empty Status column keeps its full width, its name and count, and says No items", async () => {
  using app = await start("team");
  await app.waitFor("id:project-card-northwind/aurora#701", { timeout: 20_000 });
  const full = app.layout("id:project-column-to-do")!.width;
  expect(full).toBe(280);
  expect(app.shows("id:project-empty-in-progress")).toBe(false);
  await app.press("id:project-filter-mine");
  await app.waitFor("id:project-card-northwind/aurora#701", { state: "gone" });
  // Under Mine, In Progress is empty (To Do holds #387, yours): full width, named, counted and "No items".
  expect(app.layout("id:project-column-in-progress")!.width).toBe(full);
  expect(app.shows("id:project-empty-in-progress")).toBe(true);
  const texts = app.texts();
  for (const name of ["To Do", "In Progress", "Code Review", "Done"]) expect(texts).toContain(name);
  expect(texts.filter((text) => text === "No items")).toHaveLength(1);
  await app.press("id:project-filter-team");
  await app.waitFor("id:project-card-northwind/aurora#701");
  expect(app.shows("id:project-empty-in-progress")).toBe(false);
});

test("a card's title and lines are at the Work card's size", async () => {
  using app = await start("team");
  await app.waitFor("id:project-card-northwind/aurora#642", { timeout: 20_000 });
  expect(app.spanStyle("text:Plan resume after a pause: restart only once the payment goes through").fontSize).toBe(14);
  expect(app.spanStyle("text:#642").fontSize).toBe(13.5);
});

test("a column's … menu shows Show all N while some are hidden, and Open on GitHub", async () => {
  using app = await start("team");
  await app.waitFor("id:project-column-done", { timeout: 20_000 });
  await app.press("id:project-column-more-done");
  await app.waitFor("id:project-column-show-all-done");
  expect(app.shows("id:project-column-github-done")).toBe(true);
  await app.press("id:project-column-show-all-done");
  await app.waitFor("id:project-more-done", { state: "gone" });
  await app.press("id:project-column-more-done");
  await app.waitFor("id:project-column-github-done");
  expect(app.shows("id:project-column-show-all-done")).toBe(false);
});

test("Backlog, Next Sprint Planning, Triage and Todo are one To Do column, so the board fits the window", async () => {
  using app = await start("long-todo", 1440, 900);
  await app.waitFor("id:project-column-to-do", { timeout: 20_000 });
  for (const slug of ["triage", "backlog", "next-sprint-planning", "todo"]) {
    expect(app.shows(`id:project-column-${slug}`)).toBe(false);
  }
  // Four columns of 280 pt in 1440 pt; seven did not fit.
  for (const slug of ["to-do", "in-progress", "code-review", "done"]) expect(app.shows(`id:project-column-${slug}`)).toBe(true);
  const done = app.layout("id:project-column-done")!;
  expect(done.x + done.width).toBeLessThanOrEqual(1440);
  // Every folded option's cards are in it: Triage's #701, Backlog's #820 and Next Sprint Planning's #840, newest first.
  await app.waitFor("id:project-card-northwind/aurora#820");
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#840")).toBe(true);
  // The count is the sum: Triage 7, Backlog 8, Next Sprint Planning 1, Todo 0.
  expect(app.layout("id:project-column-to-do >> text:16")).not.toBeNull();
});

test("Show more on To Do reads every folded option the answer cut", async () => {
  using app = await start("long-todo", 1440, 900);
  await app.waitFor("id:project-more-to-do", { timeout: 20_000 });
  // Triage shows 5 of 7 and Backlog 5 of 8; Next Sprint Planning and Todo are whole.
  expect(app.texts()).toContain("Show 5 more");
  await app.press("id:project-more-to-do");
  // The footer is gone only when both Triage and Backlog came whole.
  await app.waitFor("id:project-more-to-do", { state: "gone" });
  expect(app.layout("id:project-column-to-do >> text:16")).not.toBeNull();
});

test("the To Do column's … menu shows Show all N, which reads every folded option, and Open on GitHub", async () => {
  using app = await start("long-todo", 1440, 900);
  await app.waitFor("id:project-column-to-do", { timeout: 20_000 });
  await app.press("id:project-column-more-to-do");
  await app.waitFor("id:project-column-show-all-to-do");
  expect(app.shows("id:project-column-github-to-do")).toBe(true);
  await app.press("id:project-column-show-all-to-do");
  await app.waitFor("id:project-more-to-do", { state: "gone" });
});

test("the phone's chips list To Do once, with the sum of the not-started options", async () => {
  using app = await start("long-todo", 390, 844);
  await app.waitFor("id:project-chip-to-do", { timeout: 20_000 });
  for (const slug of ["triage", "backlog", "next-sprint-planning", "todo"]) expect(app.shows(`id:project-chip-${slug}`)).toBe(false);
  expect(app.accessibility("id:project-chip-to-do")?.label).toBe("To Do 16");
  // It opens first, over Triage's, Backlog's and Next Sprint Planning's cards.
  expect(app.shows("id:project-column-to-do")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(true);
  await app.press("id:project-more-to-do");
  await app.waitFor("id:project-more-to-do", { state: "gone" });
});
