// The pull request pipeline over the Board fixture: the grid and its counts, the overflow, Everyone/Mine/Review
// requested, an empty and a failed repository, a card press, the phone's chips, and an older host or gh signed out.
//   nsh test src/features/board/pulls/dev/pulls.test.tsx
import { expect, open, test, type App } from "nsh/test";

const KEY = "@hoorse:dev/board-pulls";
const READS = "@hoorse:dev/board-pulls-reads";
const AURORA = "northwind/aurora";
const HARBOR = "northwind/harbor-api";

async function start(variant = "derived", width = 1440, height = 900, prefs?: object): Promise<App> {
  return open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: {
      [KEY]: JSON.stringify({ variant }),
      ...(prefs ? { "@hoorse:board": JSON.stringify(prefs) } : {}),
    },
  });
}

const card = (repo: string, number: number) => `id:pulls-card-${repo}#${number}`;

test("the grid: one row per repository, each pull in its stage, the column counts and the repository lines", async () => {
  using app = await start();
  await app.waitFor("id:pulls-grid", { timeout: 20_000 });
  await app.waitFor(card(AURORA, 702));
  const texts = app.texts();
  for (const name of ["Draft", "Checks failing", "Needs review", "Changes requested", "Approved"]) expect(texts).toContain(name);
  expect(app.shows("label:Draft 2")).toBe(true);
  expect(app.shows("label:Checks failing 1")).toBe(true);
  expect(app.shows("label:Needs review 10")).toBe(true);
  expect(app.shows("label:Changes requested 1")).toBe(true);
  expect(app.shows("label:Approved 3")).toBe(true);
  expect(texts).toContain("northwind · 13 open");
  expect(texts).toContain("northwind · your 4");
  // A repository with no open pull request: one line across the stages.
  expect(app.shows("id:pulls-line-northwind/docs")).toBe(true);
  expect(texts).toContain("No open pull requests");
  // Each card in its stage's cell.
  expect(app.shows(`id:pulls-cell-${AURORA}-failing`)).toBe(true);
  expect(app.shows(card(AURORA, 683))).toBe(true);
  // The notes, by stage.
  expect(texts).toContain("1 failed");
  expect(texts).toContain("Changes requested by tomas");
  expect(texts).toContain("Approved by demo-dev");
  expect(texts).toContain("2 unresolved threads");
  expect(texts).toContain("3d without a review");
});

test("a cell shows three cards, then the others' numbers, which open it in place", async () => {
  using app = await start();
  await app.waitFor(`id:pulls-more-${AURORA}-review`, { timeout: 20_000 });
  expect(app.texts()).toContain("+ #658 #694 #557");
  expect(app.shows(card(AURORA, 557))).toBe(false);
  await app.press(`id:pulls-more-${AURORA}-review`);
  await app.waitFor(card(AURORA, 557));
  expect(app.shows(`id:pulls-more-${AURORA}-review`)).toBe(false);
});

test("Mine keeps your pull requests, Review requested those asked of you; the choice is saved on the device", async () => {
  using app = await start();
  await app.waitFor(card(AURORA, 687), { timeout: 20_000 });
  expect(app.texts()).toContain("Review requested 1");
  await app.press("id:pulls-filter-mine");
  await app.waitFor(card(AURORA, 687), { state: "gone" });
  expect(app.shows(card(AURORA, 702))).toBe(true);
  expect(app.shows(card(HARBOR, 1129))).toBe(true);
  expect(app.shows("label:Needs review 4")).toBe(true);
  expect(JSON.parse(app.storage()["@hoorse:board"] ?? "{}").pullsFilter).toBe("mine");
  await app.press("id:pulls-filter-requested");
  await app.waitFor(card(AURORA, 687));
  expect(app.shows(card(AURORA, 702))).toBe(false);
  expect(app.shows("label:Needs review 1")).toBe(true);
});

test("the saved filter is the one it opens with", async () => {
  using app = await start("derived", 1440, 900, { view: "pulls", pullsFilter: "requested", startFolders: {} });
  await app.waitFor(card(AURORA, 687), { timeout: 20_000 });
  expect(app.shows(card(AURORA, 702))).toBe(false);
});

test("a saved repository GitHub doesn't know shows its error on its row; the others still answer", async () => {
  using app = await start("saved");
  await app.waitFor("id:pulls-line-northwind/gone", { timeout: 20_000 });
  expect(app.texts()).toContain("Not found or no access");
  expect(app.shows(card(AURORA, 702))).toBe(true);
});

test("pressing a card opens its item, and the view read board.pulls once on open", async () => {
  using app = await start();
  await app.waitFor(card(AURORA, 702), { timeout: 20_000 });
  await app.press(card(AURORA, 702));
  await app.waitFor("id:pulls-opened");
  expect(app.texts()).toContain(`${AURORA}#702`);
  expect(app.storage()[READS]).toBe("1");
});

test("the phone: stage chips over one list grouped by repository", async () => {
  using app = await start("derived", 390, 844);
  await app.waitFor("id:pulls-chips", { timeout: 20_000 });
  const texts = app.texts();
  for (const chip of ["Draft", "Failing", "Review", "Changes", "Approved"]) expect(texts).toContain(chip);
  // It opens on the first stage with anything: Draft.
  await app.waitFor(card(AURORA, 700));
  await app.press("id:pulls-chip-review");
  await app.waitFor(`id:pulls-phone-repo-${HARBOR}`);
  expect(app.shows(card(AURORA, 687))).toBe(true);
  expect(app.shows(card(AURORA, 700))).toBe(false);
  await app.press("id:pulls-chip-approved");
  await app.waitFor(card(AURORA, 701));
  expect(app.shows(`id:pulls-phone-repo-${HARBOR}`)).toBe(false);
});

test("an older host shows the Board update line; gh signed out says so", async () => {
  {
    using app = await start("outdated");
    await app.waitFor("id:pulls-outdated", { timeout: 20_000 });
    expect(app.texts()).toContain("Update Hoorse on this host to use the Board");
  }
  {
    using app = await start("gh");
    await app.waitFor("id:pulls-gh-note", { timeout: 20_000 });
  }
});

test("cards leave out your own mark; other people's stay", async () => {
  using app = await start();
  await app.waitFor(card(AURORA, 702), { timeout: 20_000 });
  // #702 and #1129 are yours: no mark. #687 is mira's and #683 is ines's: theirs stay.
  expect(app.count("id:pulls-avatar-702")).toBe(0);
  expect(app.count("id:pulls-avatar-1129")).toBe(0);
  expect(app.shows("id:pulls-avatar-687")).toBe(true);
  expect(app.shows("id:pulls-avatar-683")).toBe(true);
});
