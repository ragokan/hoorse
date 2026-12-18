// Project view over the A0 Board fixture: columns and counts, Mine filtering, Show more, the scope and gh
// messages, card press, and the phone's chips over one column.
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
  // Filter counts: Team 238, Mine 9.
  expect(texts).toContain("Team 238");
  expect(texts).toContain("Mine 9");
  // Done's header count is 227; its slice shows 5 of them.
  expect(texts).toContain("227");
  expect(app.shows("id:project-count-code-review")).toBe(true);
  expect(app.shows("id:project-column-done")).toBe(true);
  // Each item sits in its own column.
  expect(app.shows("id:project-column-code-review")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#691")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#640")).toBe(true);
  expect(app.shows("id:project-card-northwind/aurora#701")).toBe(true);
  // The empty Todo column folds to its thin strip (dot and count).
  expect(app.shows("id:project-column-todo")).toBe(true);
  expect(texts).toContain("0");
  // #691's card: linked PR checks and review, and the session chip from sessionsByRef.
  expect(texts).toContain("11/12");
  expect(texts).toContain("Review required");
  expect(app.shows("id:project-session-ses_fx_board_691")).toBe(true);
  expect(texts).toContain("Aurora #691 – Move the product into apps/web");
  // A quiet pill on #433 (updated 28 days ago).
  expect(texts).toContain("quiet 28d");
  // PR #702 is not a project item of the fixture: only its summary on #691.
  expect(app.shows("id:project-card-northwind/aurora#702")).toBe(false);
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
  expect(texts).toContain("Team 238");
  expect(texts).toContain("8");
  // Mine's Done: 5 shown, 3 more.
  await app.waitFor("id:project-more-done");
  expect(app.texts()).toContain("Show 3 more");
  expect(app.texts()).not.toContain("Show 222 more");
  // Back to Team brings the others back.
  await app.press("id:project-filter-team");
  await app.waitFor("id:project-card-northwind/aurora#584");
  await app.waitFor("id:project-more-done");
  expect(app.texts()).toContain("Show 222 more");
});

test("Show more expands the column through board.project and hides the row", async () => {
  using app = await start("team");
  await app.waitFor("id:project-column-done", { timeout: 20_000 });
  await app.waitFor("id:project-more-done");
  expect(app.texts()).toContain("Show 222 more");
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
  expect(app.texts()).toContain("Show 222 more");
  // Show more on the phone expands Done.
  await app.press("id:project-more-done");
  await app.waitFor("id:project-more-done", { state: "gone" });
});
test("a Done card names only the closing PRs that merged", async () => {
  using app = await start("team");
  await app.waitFor("id:project-card-northwind/aurora#671", { timeout: 20_000 });
  // #671 was closed by #686 (merged) and #685 (closed without merging).
  const texts = app.texts();
  expect(texts).toContain("#686 merged");
  expect(texts.some((text) => text.includes("#685"))).toBe(false);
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
