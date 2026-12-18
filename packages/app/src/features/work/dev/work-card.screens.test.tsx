// Screens of the Work card over the fixture host, drawn headless in Chrome:
//   nsh test --target web src/features/work/dev/work-card.screens.test.tsx
// Saved to artifacts/work-card/.
import { type App, open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
let drawn = true;

async function frame(session: string, variant: string, width: number, height: number, sidebar = false): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [KEY]: JSON.stringify({ session, variant, sidebar }) },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.wait(400);
  return app;
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/work-card/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("01 column at 1280 x 720", async () => {
  using app = await frame("card", "column", 1280, 720);
  await app.hover("id:work-need-needs_user:ses_fx_work_card:need_fx_slug");
  await shot(app, "01-column");
});

test("01b column with three needs (a pending permission)", async () => {
  using app = await frame("card-3", "column", 1280, 720);
  await shot(app, "01b-column-three-needs");
});

test("03 unfolded link #680", async () => {
  using app = await frame("card", "column", 1280, 720);
  await app.press("id:work-link-rendair/rendair#680");
  await app.waitFor("id:work-link-details-rendair/rendair#680");
  await shot(app, "03-link-details");
});

test("04 work tree repository", async () => {
  using app = await frame("tree", "column", 1280, 720);
  await shot(app, "04-repository");
  using withPr = await frame("tree-pr", "column", 1280, 720);
  await shot(withPr, "04b-repository-pr");
});

test("05 popover at 1200", async () => {
  using app = await frame("card", "popover", 1200, 720);
  await shot(app, "05-popover");
});

test("05b popover at 1200 with the sidebar open", async () => {
  using app = await frame("card", "popover", 1200, 720, true);
  await shot(app, "05b-popover-sidebar-open");
});

test("06 tab variant (380 pt panel)", async () => {
  using app = await frame("card", "tab", 1280, 720);
  await shot(app, "06-tab");
});

test("07 phone sheet 390 x 844", async () => {
  using app = await frame("card", "sheet", 390, 844);
  await shot(app, "07-sheet");
});

test("08 gh footer (signed out)", async () => {
  using app = await frame("gh-footer", "column", 1280, 720);
  await app.waitFor("id:work-gh-note");
  await shot(app, "08-gh-footer");
});

// Before and after worktrees are listed under their repository: a session in a folder like ~/coding with 46 linked worktrees.
// "farm-before" is what an older plugin answered (every worktree its own checkout), "farm" what it answers now.
test("09 a folder with many worktrees: column before and after", async () => {
  using before = await frame("farm-before", "column", 1280, 900);
  await shot(before, "09-farm-column-before");
  using after = await frame("farm", "column", 1280, 900);
  await shot(after, "09-farm-column-after");
  await after.press("id:work-worktrees-more-hoorse");
  await after.waitFor("id:work-worktree-bun-15");
  await shot(after, "09-farm-column-after-unfolded");
});

test("10 a folder with many worktrees: phone sheet before and after", async () => {
  using before = await frame("farm-before", "sheet", 390, 844);
  await shot(before, "10-farm-sheet-before");
  using after = await frame("farm", "sheet", 390, 844);
  await shot(after, "10-farm-sheet-after");
  await after.press("id:work-worktrees-more-hoorse");
  await after.waitFor("id:work-worktree-bun-15");
  await shot(after, "10-farm-sheet-after-unfolded");
});

// A work tree that holds other checkouts: before, only its own four rows; after, the nested repositories, then its own.
test("13 a work tree with nested checkouts: column before and after", async () => {
  using before = await frame("nested-before", "column", 1280, 720);
  await shot(before, "13-nested-column-before");
  using after = await frame("nested", "column", 1280, 720);
  await shot(after, "13-nested-column-after");
});

test("13b a work tree with nested checkouts: phone sheet before and after", async () => {
  using before = await frame("nested-before", "sheet", 390, 844);
  await shot(before, "13-nested-sheet-before");
  using after = await frame("nested", "sheet", 390, 844);
  await shot(after, "13-nested-sheet-after");
});

test("11 a session in a worktree lists the repository's other worktrees: column and phone sheet", async () => {
  using column = await frame("tree-worktrees", "column", 1280, 720);
  await shot(column, "11-tree-worktrees-column");
  using sheet = await frame("tree-worktrees", "sheet", 390, 844);
  await shot(sheet, "11-tree-worktrees-sheet");
});

// Attention rows with their messages: a long title over a long multi-line message (two lines, then an ellipsis), a need that is only a title,
// a subagent's pending permission with a message (its title last) and a permission with a message.
test("12 needs with messages: column and phone sheet", async () => {
  using column = await frame("long", "column", 1280, 900);
  await shot(column, "12-needs-messages-column");
  using sheet = await frame("long", "sheet", 390, 844);
  await shot(sheet, "12-needs-messages-sheet");
});

// The branch row's total since the default branch, next to ahead and behind: a work tree, and the checkouts and worktree nested in one.
test("14 the branch total: work tree and nested checkouts, column and phone sheet", async () => {
  for (const [session, name] of [["tree", "tree"], ["nested", "nested"]] as const) {
    using column = await frame(session, "column", 1280, 720);
    await shot(column, `14-${name}-column`);
    using sheet = await frame(session, "sheet", 390, 844);
    await shot(sheet, `14-${name}-sheet`);
  }
});

// Link status (the project Status, a pull request's review and failing checks): the Mac column and the phone sheet, rendair-shaped data.
test("09 link status: Mac column", async () => {
  using app = await frame("status", "column", 1280, 720);
  await shot(app, "09-status-column");
  await app.press("id:work-link-rendair/rendair#702");
  await app.waitFor("id:work-link-details-rendair/rendair#702");
  await shot(app, "09b-status-column-details");
});

test("10 link status: phone sheet 390 x 844", async () => {
  using app = await frame("status", "sheet", 390, 844);
  await shot(app, "10-status-sheet");
  await app.press("id:work-link-rendair/rendair#691");
  await app.waitFor("id:work-link-details-rendair/rendair#691");
  await shot(app, "10b-status-sheet-details");
});

// A link's unfolded details over the "status" session's issue #691 (a project Status and its Project): the Mac column and the phone sheet.
test("15 link details: column and phone sheet", async () => {
  using column = await frame("status", "column", 1280, 720);
  await column.press("id:work-link-rendair/rendair#691");
  await column.waitFor("id:work-link-details-rendair/rendair#691");
  await shot(column, "15-link-column");
  using sheet = await frame("status", "sheet", 390, 844);
  await sheet.press("id:work-link-rendair/rendair#691");
  await sheet.waitFor("id:work-link-details-rendair/rendair#691");
  await shot(sheet, "15-link-sheet");
});

// The branch total in a narrow row: under the uncommitted figures in the Mac column at Narrow 200 and Standard 240 (and 264); unchanged in the Wide column, the tab and the phone sheet.
// Reduced motion keeps the frames comparable pixel for pixel before and after.
async function totalFrame(session: string, variant: string, width: number, height: number, cardWidth?: number): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    reducedMotion: true,
    storage: { [KEY]: JSON.stringify({ session, variant, ...(cardWidth === undefined ? {} : { width: cardWidth }) }) },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  await app.waitFor(session === "tree" ? "id:work-tree-total" : "id:work-checkout-total-studio-api");
  await app.wait(400);
  return app;
}

test("15 the branch total in narrow rows: the column at 200, 240, 264 and 336, the tab and the phone sheet", async () => {
  const placements = [
    { name: "column-narrow-200", variant: "column", width: 1280, height: 720, cardWidth: 200 },
    { name: "column-standard-240", variant: "column", width: 1280, height: 720, cardWidth: 240 },
    { name: "column-standard-264", variant: "column", width: 1280, height: 720, cardWidth: 264 },
    { name: "column-wide-336", variant: "column", width: 1280, height: 720, cardWidth: 336 },
    { name: "tab", variant: "tab", width: 1280, height: 720, cardWidth: undefined },
    { name: "sheet", variant: "sheet", width: 390, height: 844, cardWidth: undefined },
  ];
  for (const { name, variant, width, height, cardWidth } of placements) {
    for (const session of ["tree", "nested"]) {
      using app = await totalFrame(session, variant, width, height, cardWidth);
      await shot(app, `15-${session}-${name}`);
    }
  }
});

// A link's actions without unfolding it: a right-click (Mac) or a held finger (phone) opens them as a menu. Frames for
// frames/work-context-menu; "unfolded" is today's way to the same actions.
test("20 Mac 1280x800: right-click on link #691", async () => {
  using app = await frame("status", "column", 1280, 800);
  await app.rightClick("id:work-link-rendair/rendair#691");
  await app.wait(600);
  await shot(app, "20-context-mac");
});

// The web target turns a held finger into a press, so the phone frame opens the menu with the secondary button; the
// headless work-card.test.tsx holds a finger on the row.
test("21 phone 390x844: the menu of link #691", async () => {
  using app = await frame("status", "sheet", 390, 844);
  await app.rightClick("id:work-link-rendair/rendair#691");
  await app.wait(800);
  await shot(app, "21-context-phone");
});

test("22 Mac 1280x800: link #691 unfolded", async () => {
  using app = await frame("status", "column", 1280, 800);
  await app.press("id:work-link-rendair/rendair#691");
  await app.waitFor("id:work-link-details-rendair/rendair#691");
  await app.wait(300);
  await shot(app, "22-unfolded-mac");
});

test("23 phone 390x844: link #691 unfolded", async () => {
  using app = await frame("status", "sheet", 390, 844);
  await app.press("id:work-link-rendair/rendair#691");
  await app.waitFor("id:work-link-details-rendair/rendair#691");
  await app.wait(300);
  await shot(app, "23-unfolded-phone");
});
