// Project view over the A0 Board fixture: columns and counts, Mine filtering, Show more, the scope and gh
// messages, card press, an issue's pull requests in its card, and the phone's chips over one column.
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
  for (const name of ["Triage", "In Progress", "Code Review", "Done"]) expect(texts).toContain(name);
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
  // The empty Todo column keeps its full width, with its name and count.
  expect(app.shows("id:project-column-todo")).toBe(true);
  expect(texts).toContain("0");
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

test("Show more expands the column through board.project and hides the row", async () => {
  using app = await start("team");
  await app.waitFor("id:project-column-done", { timeout: 20_000 });
  await app.waitFor("id:project-more-done");
  expect(app.texts()).toContain("Show 221 more");
  await app.press("id:project-more-done");
  await app.waitFor("id:project-more-done", { state: "gone" });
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

test("an older host shows the Board update line", async () => {
  using app = await start("outdated");
  await app.waitFor("id:project-outdated", { timeout: 20_000 });
  expect(app.texts()).toContain("Update Hoorse on this host to use the Board");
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
  // The default column is Triage (first with items): #701 shows, #691 does not.
  expect(app.shows("id:project-column-triage")).toBe(true);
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
  // Triage counts its three cards.
  expect(app.shows("id:project-card-northwind/aurora#692")).toBe(false);
  expect(app.shows("id:project-card-northwind/aurora#693")).toBe(false);
  expect(app.layout("id:project-column-triage >> text:3")).not.toBeNull();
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
  const full = app.layout("id:project-column-triage")!.width;
  expect(full).toBe(280);
  // Todo has nothing on the Team board either.
  expect(app.layout("id:project-column-todo")!.width).toBe(full);
  await app.press("id:project-filter-mine");
  await app.waitFor("id:project-card-northwind/aurora#701", { state: "gone" });
  // Under Mine, In Progress is empty too (Triage holds #387, yours): full width, named, counted and "No items".
  for (const slug of ["todo", "in-progress"]) {
    expect(app.layout(`id:project-column-${slug}`)!.width).toBe(full);
    expect(app.shows(`id:project-empty-${slug}`)).toBe(true);
  }
  const texts = app.texts();
  for (const name of ["Triage", "Todo", "In Progress", "Code Review", "Done"]) expect(texts).toContain(name);
  expect(texts.filter((text) => text === "No items")).toHaveLength(2);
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
