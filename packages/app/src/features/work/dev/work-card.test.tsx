// The Work card over the fixture host: it shows, a dismissal removes its row, a link unfolds, a work tree reads.
//   nsh test src/features/work/dev/work-card.test.tsx
import { type App, expect, open, test } from "nsh/test";

const KEY = "@hoorse:dev/work-card";
const STATE_KEY = "@hoorse:work-card/session-state";
const LINK = "rendair/rendair#680";

async function start(session: string, variant: string, width = 1280, height = 720, saved: Record<string, string> = {}): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [KEY]: JSON.stringify({ session, variant }), ...saved },
  });
  await app.waitFor("id:work-card", { timeout: 20_000 });
  return app;
}

test("the column card shows needs, links and repositories", async () => {
  using app = await start("card", "column");
  await app.waitFor("id:work-need-needs_user:ses_fx_work_card:need_fx_slug");
  expect(app.shows("text:Attention")).toBe(true);
  expect(app.shows("text:Needs You")).toBe(false);
  expect(app.shows("text:Links")).toBe(true);
  await app.waitFor("text:Repositories");
  expect(app.shows("text:in rendair")).toBe(true);
  expect(app.shows("text:rendair-next-v1")).toBe(true);
  expect(app.shows("text:6 more checkouts")).toBe(true);
  // The mockup's data: two needs, gh ok (no footer).
  expect(app.shows("text:Run gh pr review 679")).toBe(true);
  expect(app.shows("text:bun run test:e2e")).toBe(false);
  expect(app.shows("text:gh isn't signed in on this host")).toBe(false);
});

// The card's type scale (features/work/text.tsx): its own ladder from Settings › Appearance › Work card size (workFontSize), not the shared
// ramp's. The Mac's default is 16 (xs 13.5, sm and meta 14, base 16); 15 is what the card drew before the setting (xs 12.5, sm and meta 13,
// base 15). A macOS window at 390 pt is touch-sized: its rows ask for base where the column asks for sm.
const SETTINGS_KEY = "@hoorse:app-settings";
const ROLES = {
  section: "text:Attention",
  needTitle: "text:Run gh pr review 679",
  needSub: "text:Review PR 2 of 3 >> nth=0",
  linkNumber: "text:#675",
  linkTitle: "text:Better Auth reads",
  linkStatus: "text:0/3",
  checkoutName: "text:rendair-next-v1",
  diffAdded: "text:+18",
  moreCheckouts: "text:6 more checkouts",
};

async function sizes(variant: string, workFontSize?: number, width?: number, height?: number): Promise<Record<string, number | undefined>> {
  // "card-sub": a subagent's rows are the only second lines the card draws (they carry its title).
  using app = await start("card-sub", variant, width, height, workFontSize === undefined ? {} : { [SETTINGS_KEY]: JSON.stringify({ workFontSize }) });
  await app.waitFor("text:6 more checkouts");
  return Object.fromEntries(Object.entries(ROLES).map(([role, selector]) => [role, app.spanStyle(selector).fontSize]));
}

test("the column's text reads the Work card size: 16 by default, 15 as it was, and it moves with the setting", async () => {
  expect(await sizes("column")).toEqual({
    section: 13.5,
    needTitle: 14,
    needSub: 13.5,
    linkNumber: 14,
    linkTitle: 14,
    linkStatus: 13.5,
    checkoutName: 14,
    diffAdded: 13.5,
    moreCheckouts: 14,
  });
  expect(await sizes("column", 15)).toEqual({
    section: 12.5,
    needTitle: 13,
    needSub: 12.5,
    linkNumber: 13,
    linkTitle: 13,
    linkStatus: 12.5,
    checkoutName: 13,
    diffAdded: 12.5,
    moreCheckouts: 13,
  });
  expect(await sizes("column", 18)).toEqual({
    section: 15,
    needTitle: 15.5,
    needSub: 15,
    linkNumber: 15.5,
    linkTitle: 15.5,
    linkStatus: 15,
    checkoutName: 15.5,
    diffAdded: 15,
    moreCheckouts: 15.5,
  });
});

test("the sheet reads the same setting, with its rows' base where the column has sm", async () => {
  expect(await sizes("sheet", undefined, 390, 844)).toMatchObject({ section: 13.5, needTitle: 16, linkNumber: 14, checkoutName: 16, moreCheckouts: 16 });
  expect(await sizes("sheet", 15, 390, 844)).toMatchObject({ section: 12.5, needTitle: 15, linkNumber: 13, checkoutName: 15, moreCheckouts: 15 });
});

test("a pending permission is a third need; a signed-out gh draws the footer once", async () => {
  using three = await start("card-3", "column");
  await three.waitFor("text:bun run test:e2e");
  expect(three.shows("text:Permission")).toBe(true);
  using footer = await start("gh-footer", "column");
  await footer.waitFor("id:work-gh-note");
  expect(footer.shows("text:gh isn't signed in on this host")).toBe(true);
});

test("a subagent's pending permission and human question are rows under its title; its routed question and stored need are not", async () => {
  using app = await start("card-sub", "column");
  await app.waitFor("text:src/auth/session.ts");
  await app.waitFor("text:Deploy to staging or production?");
  expect(app.count("text:Review PR 2 of 3")).toBe(2);
  expect(app.shows("text:Which cache should the child use?")).toBe(false);
  expect(app.shows("text:Approve the staging deploy")).toBe(false);
  // The card's own rows are still there, and nothing of the subagent's can be dismissed.
  expect(app.shows("text:Pick the admin route slug")).toBe(true);
  expect(app.count("id:work-need-dismiss-need_fx_child")).toBe(0);
});

test("hovering a truncated need row shows its full title and the first lines of its detail", async () => {
  using app = await start("clip", "column");
  const need = "id:work-need-needs_user:ses_fx_work_clip:need_fx_clip";
  await app.waitFor(need);
  await app.hover(need);
  await app.waitFor("id:work-need-tip-need_fx_clip");
  expect(app.shows("id:work-need-tip-need_fx_clip >> text:Preview-2 and the preview generation retry pipeline need a decision")).toBe(true);
  expect(app.shows("id:work-need-tip-need_fx_clip >> text:Pick /admin/search or /admin/find for the admin route.")).toBe(true);
});

// The hover actions float over the row's text end on a masked plate: the trailing slot is not reserved, so at
// rest the text keeps Beta 33's full-width frames (extending under where the actions appear). Hover changes
// neither the row nor its text, and the plate's 24 pt fade precedes the solid fill behind the buttons.
test("the need row keeps its resting text frames and on hover covers the action end with a fade plate", async () => {
  const key = "needs_user:ses_fx_work_clip:need_fx_clip";
  const cases: { variant: string; width: number; height: number; cardWidth?: number }[] = [
    { variant: "column", width: 1280, height: 720 },
    { variant: "column", width: 1280, height: 720, cardWidth: 200 },
    { variant: "popover", width: 1280, height: 720 },
    { variant: "tab", width: 1280, height: 720 },
  ];
  for (const { variant, width, height, cardWidth } of cases) {
    const saved: Record<string, string> = cardWidth === undefined ? {} : { [KEY]: JSON.stringify({ session: "clip", variant, width: cardWidth }) };
    using app = await start("clip", variant, width, height, saved);
    const need = "id:work-need-" + key;
    await app.waitFor(need);
    const box = (id: string) => {
      const found = app.layout("id:" + id);
      if (!found) throw new Error(id + " is not laid out");
      return found;
    };
    const rest = {
      row: box("work-need-" + key),
      title: box("work-need-title-" + key),
      detail: box("work-need-detail-" + key),
    };
    await app.hover(need);
    await app.waitFor("id:work-need-tip-need_fx_clip");
    await app.waitUntil(() => app.layout("id:work-need-answer-need_fx_clip") !== null);
    const answer = box("work-need-answer-need_fx_clip");
    const dismiss = box("work-need-dismiss-need_fx_clip");
    const plate = box("work-need-plate-need_fx_clip");
    const title = box("work-need-title-" + key);
    const detail = box("work-need-detail-" + key);
    // At rest there is no reserved action slot: the text runs under where the hover actions sit, as in Beta 33.
    expect(rest.title.x + rest.title.width - answer.x).toBeGreaterThan(24);
    expect(rest.detail.x + rest.detail.width - answer.x).toBeGreaterThan(24);
    // Nothing moves between rest and hover.
    expect(box("work-need-" + key)).toEqual(rest.row);
    expect(title).toEqual(rest.title);
    expect(detail).toEqual(rest.detail);
    // The plate spans the row height to the row's right edge; its 24 pt fade ends at or before the Answer button.
    expect(plate.x + 24).toBeLessThanOrEqual(answer.x + 2);
    expect(plate.x + plate.width).toBeGreaterThanOrEqual(dismiss.x + dismiss.width - 0.5);
    expect(plate.y).toBeLessThanOrEqual(rest.row.y + 0.5);
    expect(plate.y + plate.height).toBeGreaterThanOrEqual(rest.row.y + rest.row.height - 0.5);
  }
});

test("on the touch sheet the need's actions stay beside its text, always visible", async () => {
  const key = "needs_user:ses_fx_work_clip:need_fx_clip";
  using app = await start("clip", "sheet", 390, 844);
  await app.waitFor("id:work-need-" + key);
  const box = (id: string) => {
    const found = app.layout("id:" + id);
    if (!found) throw new Error(id + " is not laid out");
    return found;
  };
  const answer = box("work-need-answer-need_fx_clip");
  box("work-need-dismiss-need_fx_clip");
  for (const id of ["work-need-title-" + key, "work-need-detail-" + key]) {
    const text = box(id);
    expect(text.x + text.width).toBeLessThanOrEqual(answer.x + 0.5);
  }
});

test("the dismiss ✓ still works while the need row's tooltip is open", async () => {
  using app = await start("clip", "column");
  const need = "id:work-need-needs_user:ses_fx_work_clip:need_fx_clip";
  await app.waitFor(need);
  await app.hover(need);
  await app.waitFor("id:work-need-tip-need_fx_clip");
  await app.press("id:work-need-dismiss-need_fx_clip");
  await app.waitFor(need, { state: "gone" });
});

test("a hovered link or repository row shows its full title, branch and linked PR title", async () => {
  using app = await start("clip", "column");
  await app.waitFor("id:work-link-rendair/rendair#690");
  await app.hover("id:work-link-rendair/rendair#690");
  await app.waitFor("id:work-link-tip-rendair/rendair#690");
  expect(app.shows("id:work-link-tip-rendair/rendair#690 >> text:A long linked issue title that needs its own line in the Work card")).toBe(true);
  await app.hover("id:work-tree-branch");
  await app.waitFor("id:work-tree-tip-branch");
  expect(app.shows("id:work-tree-tip-branch >> text:feature/preview-2-and-the-preview-generation-retry-pipeline")).toBe(true);
  await app.hover("id:work-tree-pr");
  await app.waitFor("id:work-tree-tip-pr");
  expect(app.shows("id:work-tree-tip-pr >> text:Task 4: merge the Work card hover tooltip change and verify the long subject")).toBe(true);
});

test("no tooltip on the touch sheet", async () => {
  using app = await start("clip", "sheet", 390, 844);
  const need = "id:work-need-needs_user:ses_fx_work_clip:need_fx_clip";
  await app.waitFor(need);
  await app.hover(need);
  await app.wait(500);
  expect(app.shows("id:work-need-tip-need_fx_clip")).toBe(false);
  // The message is in the row itself (under the title), not in a tooltip.
  expect(app.shows("id:work-need-detail-needs_user:ses_fx_work_clip:need_fx_clip")).toBe(true);
  expect(app.shows("text:Pick /admin/search or /admin/find for the admin route.")).toBe(true);
});

test("a dismissal removes the row; a link unfolds on its own", async () => {
  using app = await start("card", "column");
  const need = "id:work-need-needs_user:ses_fx_work_card:need_fx_slug";
  await app.waitFor(need);
  await app.hover(need);
  await app.press("id:work-need-dismiss-need_fx_slug");
  await app.waitFor(need, { state: "gone" });
  // The link unfolds: Failed, Review, Merge, Base, Linked and the actions.
  expect(app.shows("id:work-link-details-rendair/rendair#680")).toBe(false);
  await app.press("id:work-link-rendair/rendair#680");
  await app.waitFor("id:work-link-details-rendair/rendair#680");
  expect(app.shows("text:e2e (chromium)")).toBe(true);
  expect(app.shows("text:Blocked by a check")).toBe(true);
  // No "Show in chat": the card's actions are the Board and GitHub.
  expect(app.shows("id:work-link-github")).toBe(true);
  expect(app.shows("text:Show in chat")).toBe(false);
  await app.press("id:work-link-rendair/rendair#680");
  await app.waitFor("id:work-link-details-rendair/rendair#680", { state: "gone" });
});

test("Answer on a need row opens the form; sending it resolves the row", async () => {
  using app = await start("card", "column");
  const need = "id:work-need-needs_user:ses_fx_work_card:need_fx_slug";
  await app.waitFor(need);
  await app.hover(need);
  await app.press("id:work-need-answer-need_fx_slug");
  await app.waitFor("id:work-answer-input");
  await app.type("id:work-answer-input", "Done");
  await app.press("id:work-answer-submit");
  await app.waitFor(need, { state: "gone" });
  // The other need keeps its row and both controls.
  expect(app.shows("id:work-need-needs_user:ses_fx_work_card:need_fx_review")).toBe(true);
});

test("on the touch sheet each need has Answer beside the dismiss ✓, always visible", async () => {
  using app = await start("card", "sheet", 390, 844);
  await app.waitFor("id:work-need-answer-need_fx_slug");
  expect(app.shows("id:work-need-dismiss-need_fx_slug")).toBe(true);
  await app.press("id:work-need-answer-need_fx_slug");
  await app.waitFor("id:work-answer-input");
});

// A section title collapses its section, as a sidebar status group's header does, and the choice is kept for every session
// on this device: a fresh card opens with it collapsed.
test("a section title collapses its section, and the card reopens collapsed", async () => {
  using app = await start("card", "column");
  await app.waitFor("id:work-checkout-rendair-next-v1");
  expect(app.accessibility("id:work-section-repository")?.expanded).toBe(true);
  await app.press("id:work-section-repository");
  await app.waitFor("id:work-checkout-rendair-next-v1", { state: "gone" });
  expect(app.accessibility("id:work-section-repository")?.expanded).toBe(false);
  expect(app.shows("text:in rendair")).toBe(true);
  await app.press("id:work-section-links");
  await app.waitFor(`id:work-link-${LINK}`, { state: "gone" });
  // Its count stays on the collapsed title.
  expect(app.shows("id:work-section-links >> text:4")).toBe(true);
  // The Attention list is still there.
  expect(app.shows("id:work-need-needs_user:ses_fx_work_card:need_fx_slug")).toBe(true);
  await app.wait(50);
  const saved = app.storage()[STATE_KEY]!;
  expect(JSON.parse(saved).collapsed).toEqual(["repository", "links"]);
  using reopened = await start("card", "column", 1280, 720, { [STATE_KEY]: saved });
  await reopened.waitFor("id:work-section-repository");
  await reopened.waitFor("id:work-need-needs_user:ses_fx_work_card:need_fx_slug");
  expect(reopened.shows("id:work-checkout-rendair-next-v1")).toBe(false);
  expect(reopened.shows(`id:work-link-${LINK}`)).toBe(false);
  await reopened.press("id:work-section-repository");
  await reopened.waitFor("id:work-checkout-rendair-next-v1");
});

test("more checkouts unfold", async () => {
  using app = await start("card", "column");
  await app.press("id:work-more-checkouts");
  await app.waitFor("id:work-checkout-other-docker");
});

test("a repository folds its worktrees behind one row, and unfolds them as list rows", async () => {
  using app = await start("farm", "column");
  await app.waitFor("id:work-checkout-hoorse");
  // The fold row says how many there are; the checkout row no longer repeats it, and no worktree shows until it unfolds.
  expect(app.shows("id:work-checkout-worktrees-hoorse")).toBe(false);
  expect(app.shows("id:work-worktrees-more-hoorse >> text:46 worktrees")).toBe(true);
  expect(app.shows("id:work-worktree-font-weight")).toBe(false);
  expect(app.shows("id:work-worktree-bun-15")).toBe(false);
  // No worktree is a checkout of its own.
  expect(app.shows("id:work-checkout-wt-01")).toBe(false);
  expect(app.shows("id:work-checkout-font-weight")).toBe(false);
  // Repositories without worktrees carry no note; the clean ones stay behind "4 more checkouts".
  expect(app.shows("id:work-checkout-worktrees-warper")).toBe(false);
  expect(app.shows("text:4 more checkouts")).toBe(true);
  // Unfolding lists every worktree the plugin sent (16 of 46) as a row with its marks, and says how many it left out. A branch
  // that differs from the folder shows beneath it, a detached HEAD says so.
  await app.press("id:work-worktrees-more-hoorse");
  await app.waitFor("id:work-worktree-font-weight");
  expect(app.shows("text:39 files")).toBe(true);
  expect(app.shows("id:work-worktree-branch-font-weight")).toBe(false);
  expect(app.shows("id:work-worktree-bundled-fonts")).toBe(true);
  expect(app.shows("text:31 files · ↑1")).toBe(true);
  expect(app.shows("text:fonts/bundled")).toBe(true);
  expect(app.shows("text:detached HEAD")).toBe(true);
  expect(app.shows("id:work-worktree-bun-15")).toBe(true);
  expect(app.shows("text:4 files · ↑4")).toBe(false);
  expect(app.shows("text:2 files · ↑4")).toBe(true);
  expect(app.shows("id:work-worktrees-unlisted-hoorse")).toBe(true);
  expect(app.shows("text:+ 30 not listed")).toBe(true);
  await app.press("id:work-worktrees-more-hoorse");
  await app.waitFor("id:work-worktree-bun-15", { state: "gone" });
});

test("a session in a worktree folds the repository's other worktrees under its four rows", async () => {
  using app = await start("tree-worktrees", "column");
  await app.waitFor("id:work-worktrees-more-hoorse");
  expect(app.shows("id:work-worktrees-more-hoorse >> text:5 other worktrees")).toBe(true);
  expect(app.shows("id:work-tree-worktrees")).toBe(false);
  expect(app.shows("id:work-worktree-hoorse-fonts")).toBe(false);
  await app.press("id:work-worktrees-more-hoorse");
  await app.waitFor("id:work-worktree-hoorse-scroll");
  expect(app.shows("id:work-worktree-hoorse-fonts")).toBe(true);
  expect(app.shows("id:work-worktree-hoorse")).toBe(true);
  expect(app.shows("id:work-worktree-hoorse-chat-width")).toBe(true);
  expect(app.shows("text:detached HEAD")).toBe(true);
  expect(app.shows("id:work-worktree-hoorse-bun")).toBe(true);
});

test("an older plugin's answer (every worktree its own checkout) still draws, with no worktree note", async () => {
  using app = await start("farm-before", "column");
  await app.waitFor("id:work-checkout-font-weight");
  expect(app.shows("id:work-checkout-worktrees-hoorse")).toBe(false);
  expect(app.shows("id:work-worktree-font-weight")).toBe(false);
  expect(app.shows("id:work-checkout-warper")).toBe(true);
  expect(app.shows("text:31 more checkouts")).toBe(true);
});

test("a work tree that holds other checkouts lists them before its own, each with its branch and pull request", async () => {
  using app = await start("nested", "column");
  await app.waitFor("id:work-checkout-studio-web");
  expect(app.shows("id:work-checkout-studio")).toBe(true);
  expect(app.shows("id:work-tree-branch")).toBe(false);
  // The card draws the plugin's order: the nested repositories first, the tree's own last.
  const top = (name: string) => app.layout("id:work-checkout-" + name)!.y;
  expect(top("studio-web")).toBeLessThan(top("studio-api"));
  expect(top("studio-api")).toBeLessThan(top("studio"));
  // The detached clone says so and has no pull request row; its linked worktree is a row under it, never a checkout of its own.
  expect(app.shows("text:detached HEAD")).toBe(true);
  expect(app.shows("id:work-tree-pr-studio-web")).toBe(false);
  expect(app.shows("id:work-checkout-feature-691")).toBe(false);
  // The worktree with work is a full row: how far its branch is from its upstream, its lines, and its own pull request with its
  // checks. Its branch, chore/feature-691, says no more than its folder's name, so the second line leaves it out.
  expect(app.shows("id:work-worktree-feature-691")).toBe(true);
  expect(app.shows("id:work-worktree-feature-691 >> text:214 files · ↑2")).toBe(true);
  expect(app.shows("id:work-worktree-branch-feature-691 >> text:↑2")).toBe(false);
  expect(app.shows("text:chore/feature-691 · ↑2")).toBe(false);
  expect(app.shows("text:+798")).toBe(true);
  // A branch row carries its branch's total since the default branch, compact like the composer's pill, beside the uncommitted lines.
  expect(app.shows("id:work-worktree-total-feature-691 >> text:+5.2k")).toBe(true);
  expect(app.shows("id:work-worktree-total-feature-691 >> text:−816")).toBe(true);
  expect(app.shows("id:work-checkout-total-studio-api >> text:+134")).toBe(true);
  expect(app.shows("id:work-checkout-total-studio-web")).toBe(false);
  expect(app.shows("id:work-tree-pr-feature-691")).toBe(true);
  expect(app.shows("text:#691")).toBe(true);
  // The clone with a pull request shows it with its checks; a clone or the tree without one shows no "No pull request yet".
  expect(app.shows("id:work-tree-pr-studio-api")).toBe(true);
  expect(app.shows("text:#412")).toBe(true);
  expect(app.shows("text:No pull request yet")).toBe(false);
});

test("a work tree before the card listed nested checkouts still shows its branch and changes", async () => {
  using app = await start("nested-before", "column");
  await app.waitFor("id:work-tree-branch");
  expect(app.shows("id:work-checkout-studio-web")).toBe(false);
  expect(app.shows("text:No pull request yet")).toBe(false);
  // A plugin that sends no total draws no figures on the branch row.
  expect(app.shows("id:work-tree-total")).toBe(false);
});

// The PR row is the pull request the session linked, nothing else: no placeholder, and no last-commit row.
test("a work tree with no linked PR shows its branch and changes only", async () => {
  using app = await start("tree", "column");
  await app.waitFor("id:work-tree-branch");
  expect(app.shows("text:Repository")).toBe(true);
  expect(app.shows("text:3 uncommitted files")).toBe(true);
  // The branch row's total since the default branch, next to ahead and behind; the uncommitted row keeps its own figures.
  expect(app.shows("id:work-tree-total >> text:+5.2k")).toBe(true);
  expect(app.shows("id:work-tree-total >> text:−816")).toBe(true);
  expect(app.shows("id:work-tree-diff >> text:+46")).toBe(true);
  expect(app.shows("id:work-tree-pr")).toBe(false);
  expect(app.shows("text:No pull request yet")).toBe(false);
  expect(app.shows("id:work-tree-commit")).toBe(false);
  expect(app.shows("text:8789c9c")).toBe(false);
});

// A repository row narrower than TOTAL_BESIDE_MIN (pt) puts the branch total on a line of its own under the uncommitted figures, right-aligned, so the
// branch name and the figures keep their room; a wider row, the tab and the phone sheet keep it beside the branch as they always did.
test("the branch total sits under the uncommitted figures in a narrow column and beside the branch in a wide row, tab or sheet", async () => {
  const cases = [
    { name: "Narrow column 200", variant: "column", width: 1280, cardWidth: 200, stacked: true },
    { name: "Standard column 240", variant: "column", width: 1280, cardWidth: 240, stacked: true },
    { name: "Standard column on a wide window 264", variant: "column", width: 1280, cardWidth: 264, stacked: true },
    { name: "Wide column 336", variant: "column", width: 1280, cardWidth: 336, stacked: false },
    { name: "a 520 pt row", variant: "column", width: 1280, cardWidth: 520, stacked: false },
    { name: "tab", variant: "tab", width: 1280, stacked: false },
    { name: "sheet", variant: "sheet", width: 390, stacked: false },
  ];
  for (const { name, variant, width, cardWidth, stacked } of cases) {
    const saved = (session: string): Record<string, string> => (cardWidth === undefined ? {} : { [KEY]: JSON.stringify({ session, variant, width: cardWidth }) });
    const box = (app: App, selector: string) => {
      const found = app.layout(selector);
      if (!found) throw new Error(name + ": " + selector + " is not laid out");
      return found;
    };
    {
      // A work tree: the branch row's total, and the uncommitted row's figures.
      using app = await start("tree", variant, width, 720, saved("tree"));
      await app.waitFor("id:work-tree-total");
      const branch = box(app, "id:work-tree-branch");
      const diff = box(app, "id:work-tree-diff");
      const total = box(app, "id:work-tree-total");
      const figures = box(app, "id:work-tree-diff >> text:+46");
      if (stacked) {
        expect(total.y).toBeGreaterThanOrEqual(diff.y + diff.height - 0.5);
        expect(total.x + total.width).toBeGreaterThan(figures.x + figures.width - 1);
        expect(total.x + total.width).toBeLessThanOrEqual(diff.x + diff.width + 0.5);
      } else {
        expect(total.y).toBeGreaterThanOrEqual(branch.y - 0.5);
        expect(total.y + total.height).toBeLessThanOrEqual(branch.y + branch.height + 0.5);
      }
    }
    {
      // A folder of checkouts: a clone's row, and a worktree with a full row.
      using app = await start("nested", variant, width, 720, saved("nested"));
      await app.waitFor("id:work-checkout-total-studio-api");
      const branch = box(app, "id:work-checkout-branch-studio-api");
      const total = box(app, "id:work-checkout-total-studio-api");
      const figures = box(app, "id:work-checkout-studio-api >> text:+6");
      const worktree = box(app, "id:work-worktree-feature-691");
      const worktreeTotal = box(app, "id:work-worktree-total-feature-691");
      const worktreeFigures = box(app, "id:work-worktree-feature-691 >> text:+798");
      if (stacked) {
        // Right-aligned under the uncommitted figures, and clear of the branch text.
        expect(total.y).toBeGreaterThan(figures.y);
        expect(total.x + total.width).toBeGreaterThan(figures.x + figures.width - 1);
        expect(total.x).toBeGreaterThanOrEqual(branch.x + branch.width - 0.5);
        expect(worktreeTotal.y).toBeGreaterThanOrEqual(worktreeFigures.y + worktreeFigures.height - 0.5);
        expect(worktreeTotal.x + worktreeTotal.width).toBeGreaterThan(worktreeFigures.x + worktreeFigures.width - 1);
      } else {
        // Beside the branch, left of the uncommitted figures, on the branch's own line.
        expect(total.x).toBeGreaterThanOrEqual(branch.x + branch.width - 0.5);
        expect(total.x + total.width).toBeLessThanOrEqual(figures.x + 0.5);
        expect(worktreeTotal.x + worktreeTotal.width).toBeLessThanOrEqual(worktreeFigures.x + 0.5);
        expect(worktreeTotal.y).toBeLessThan(worktree.y + worktree.height);
      }
      // A clone with no total draws none, in any width.
      expect(app.shows("id:work-checkout-total-studio-web")).toBe(false);
    }
  }
});

test("a work tree with a linked PR shows it with its checks, and still no last-commit row", async () => {
  using app = await start("tree-pr", "column");
  await app.waitFor("id:work-tree-pr");
  expect(app.shows("id:work-tree-pr >> text:#681")).toBe(true);
  expect(app.shows("id:work-tree-pr >> text:Move the pill to the background")).toBe(true);
  expect(app.shows("id:work-tree-pr >> text:9/9")).toBe(true);
  expect(app.shows("id:work-tree-commit")).toBe(false);
});

test("the tab and sheet variants show the same sections", async () => {
  using tab = await start("card", "tab");
  expect(tab.shows("text:Attention")).toBe(true);
  using sheet = await start("card", "sheet", 390, 844);
  await sheet.waitFor("id:work-link-rendair/rendair#680");
});

test("the link details name what a link watches; an unwatched link has no Watching row", async () => {
  using app = await start("watch", "column");
  const pullRequest = "rendair/rendair#677";
  await app.press("id:work-link-" + pullRequest);
  await app.waitFor("id:work-link-details-" + pullRequest);
  expect(app.shows("text:Watching")).toBe(true);
  expect(app.shows("text:checks, review, merge")).toBe(true);
  await app.press("id:work-link-" + pullRequest);
  await app.waitFor("id:work-link-details-" + pullRequest, { state: "gone" });
  const issue = "rendair/rendair#675";
  await app.press("id:work-link-" + issue);
  await app.waitFor("id:work-link-details-" + issue);
  expect(app.shows("text:comments, close")).toBe(true);
  await app.press("id:work-link-" + issue);
  await app.waitFor("id:work-link-details-" + issue, { state: "gone" });
  const unwatched = "rendair/rendair#679";
  await app.press("id:work-link-" + unwatched);
  await app.waitFor("id:work-link-details-" + unwatched);
  expect(app.shows("text:Linked")).toBe(true);
  expect(app.shows("text:Watching")).toBe(false);
});

test("a long watch set wraps to two lines on the desktop card and stays on one line on the phone", async () => {
  const pullRequest = "rendair/rendair#677";
  using app = await start("watch-long", "column");
  await app.press("id:work-link-" + pullRequest);
  await app.waitFor("id:work-link-details-" + pullRequest);
  const desktop = app.layout("id:work-link-watching-" + pullRequest);
  expect(desktop).not.toBeNull();
  expect(desktop!.height).toBeGreaterThan(25);
  expect(desktop!.height).toBeLessThanOrEqual(50);
  // The first line sits one row (21 pt, 22 at the card's 13.5 pt detail text) under Linked's, where a one-line row's text sits.
  const linked = app.layout("id:work-link-row-linked-" + pullRequest + "-key");
  const watchingKey = app.layout("id:work-link-row-watching-" + pullRequest + "-key");
  const watchingRow = app.layout("id:work-link-row-watching-" + pullRequest);
  expect(linked).not.toBeNull();
  expect(watchingKey).not.toBeNull();
  expect(watchingRow).not.toBeNull();
  expect(watchingKey!.y - linked!.y).toBeGreaterThan(21.5);
  expect(watchingKey!.y - linked!.y).toBeLessThan(22.5);
  // The row is its 6 pt inset plus two lines of text: its height less the key's line is the inset plus one line, 22 pt at the
  // desktop card's 13.5 pt detail text.
  expect(watchingRow!.height - watchingKey!.height).toBeGreaterThan(21.5);
  expect(watchingRow!.height - watchingKey!.height).toBeLessThan(22.5);
  using phone = await start("watch-long", "sheet", 390, 844);
  await phone.press("id:work-link-" + pullRequest);
  await phone.waitFor("id:work-link-details-" + pullRequest);
  const narrow = phone.layout("id:work-link-watching-" + pullRequest);
  expect(narrow).not.toBeNull();
  expect(narrow!.height).toBeLessThan(25);
});

test("an unfolded link is still unfolded after a refresh, in any placement, and a folded one stays folded", async () => {
  let saved: Record<string, string>;
  {
    using app = await start("card", "column");
    await app.press("id:work-link-" + LINK);
    await app.waitFor("id:work-link-details-" + LINK);
    await app.waitUntil(() => Boolean(app.storage()[STATE_KEY]));
    saved = { [STATE_KEY]: app.storage()[STATE_KEY]! };
  }
  // A refresh: a new app over the same storage draws the card with the link already unfolded, from its first frame.
  using column = await start("card", "column", 1280, 720, saved);
  expect(column.shows("id:work-link-details-" + LINK)).toBe(true);
  expect(column.shows("id:work-link-details-rendair/rendair#677")).toBe(false);
  // The popover and the phone sheet are other placements of the same session's card.
  using popover = await start("card", "popover", 1280, 720, saved);
  expect(popover.shows("id:work-link-details-" + LINK)).toBe(true);
  using sheet = await start("card", "sheet", 390, 844, saved);
  expect(sheet.shows("id:work-link-details-" + LINK)).toBe(true);
  // Folding it is kept too.
  await column.press("id:work-link-" + LINK);
  await column.waitFor("id:work-link-details-" + LINK, { state: "gone" });
  await column.waitUntil(() => !(column.storage()[STATE_KEY] ?? "").includes(LINK));
  using again = await start("card", "column", 1280, 720, { [STATE_KEY]: column.storage()[STATE_KEY] ?? "" });
  expect(again.shows("id:work-link-details-" + LINK)).toBe(false);
});

test("a session's unfolded links belong to that session", async () => {
  const saved = { [STATE_KEY]: JSON.stringify({ version: 1, entries: [["local\u0000ses_fx_work_card", { open: [LINK] }]] }) };
  using other = await start("watch", "column", 1280, 720, saved);
  await other.waitFor("id:work-link-rendair/rendair#677");
  expect(other.count("id:work-link-details-" + LINK)).toBe(0);
  expect(other.count("id:work-link-details-rendair/rendair#677")).toBe(0);
  using own = await start("card", "column", 1280, 720, saved);
  expect(own.shows("id:work-link-details-" + LINK)).toBe(true);
});

// A need's message shows under its title in muted text, two lines at most; the subagent's title comes last (here its pending permission); a need without a message stays one line.
test("a need shows its message under the title, two lines at most, then the subagent's title; one without a message stays one line", async () => {
  const own = (id: string) => "needs_user:ses_fx_work_long:" + id;
  const child = "permission:ses_fx_work_long_child:per_fx_work_long_child";
  const permission = "permission:ses_fx_work_long:per_fx_work_long";
  const cases = [
    { variant: "sheet", width: 390, row: 44 },
    { variant: "column", width: 1280, row: 28 },
  ];
  for (const { variant, width, row } of cases) {
    using app = await start("long", variant, width, 900);
    const box = (id: string) => {
      const found = app.layout("id:" + id);
      if (!found) throw new Error(id + " is not laid out");
      return found;
    };
    await app.waitFor("id:work-need-detail-" + child);
    // The message sits under the title and a long one stops at two lines: twice the height of a one-line message in the same style.
    const long = box("work-need-detail-" + own("need_fx_long"));
    const one = box("work-need-detail-" + child);
    expect(long.y).toBeGreaterThan(box("work-need-title-" + own("need_fx_long")).y);
    expect(long.height / one.height).toBeGreaterThan(1.8);
    expect(long.height / one.height).toBeLessThan(2.2);
    expect(box("work-need-detail-" + permission).height / one.height).toBeLessThan(2.2);
    // The subagent's title is the last line, under the message.
    expect(box("work-need-sub-" + child).y).toBeGreaterThan(one.y + one.height - 1);
    // A need without a message is the title alone, at the row's minimum height; no row is under it.
    expect(app.shows("id:work-need-detail-" + own("need_fx_long_short"))).toBe(false);
    expect(box("work-need-" + own("need_fx_long_short")).height).toBeLessThan(row + 1);
    for (const key of [own("need_fx_long"), own("need_fx_long_short"), child, permission]) expect(box("work-need-" + key).height).toBeGreaterThan(row - 0.5);
  }
});

test("a link row shows its status: an issue's project Status, a pull request's review and failing checks, and the full title when only (#691) would be left", async () => {
  using app = await start("status", "column");
  await app.waitFor("id:work-link-rendair/rendair#702");
  expect(app.shows("text:Ready for review")).toBe(true);
  expect(app.shows("text:0/1")).toBe(true);
  // The 240 pt column cannot hold "· 1 failing" beside the figures: the words keep the review, the red dot and 14/15 say the rest.
  expect(app.shows("text:Changes requested")).toBe(true);
  expect(app.shows("text:14/15")).toBe(true);
  expect(app.shows("text:Approved")).toBe(true);
  expect(app.shows("text:Draft")).toBe(true);
  // The pull request is titled after its issue: stripping the parent's title would leave "(#691)".
  expect(app.shows("text:Billing: the invoice export moves into the reports app (#691)")).toBe(true);
  expect(app.shows("text:(#691)")).toBe(false);
  // An issue on no board has no status at all.
  expect(app.shows("id:work-link-rendair/rendair#688 >> id:work-link-status")).toBe(false);
});

test("an unfolded link shows every field: board status, checks with the failing names, review, branch", async () => {
  using app = await start("status", "column");
  await app.press("id:work-link-rendair/rendair#702");
  await app.waitFor("id:work-link-details-rendair/rendair#702");
  for (const text of ["Checks", "14/15 · 1 failing", "Preview deploy – web", "Changes requested", "billing/reports-app"]) expect(app.shows(`id:work-link-details-rendair/rendair#702 >> text:${text}`)).toBe(true);
  await app.press("id:work-link-rendair/rendair#691");
  await app.waitFor("id:work-link-details-rendair/rendair#691");
  expect(app.shows("id:work-link-details-rendair/rendair#691 >> text:Ready for review")).toBe(true);
  expect(app.shows("id:work-link-details-rendair/rendair#691 >> text:Rendair v2")).toBe(true);
});

test("the phone sheet has the room for the failing count in words, beside the checks", async () => {
  using app = await start("status", "sheet", 390, 844);
  await app.waitFor("id:work-link-rendair/rendair#702");
  expect(app.shows("text:Changes requested · 1 failing")).toBe(true);
  expect(app.shows("text:14/15")).toBe(true);
  expect(app.shows("text:Ready for review")).toBe(true);
});

// A link's unfolded details name the Board: "Open on the Board" leaves the card and opens the item on the Board's route, beside the page on
// the Mac and as the sheet over the list on the phone (the route is the same; the Board's screen picks the presentation).
for (const [name, variant, width, height] of [["Mac column", "column", 1280, 720], ["phone sheet", "sheet", 390, 844]] as const) {
  test(`a link's details open the item on the Board: ${name}`, async () => {
    using app = await start("status", variant, width, height);
    await app.press("id:work-link-rendair/rendair#691");
    await app.waitFor("id:work-link-details-rendair/rendair#691");
    expect(app.shows("text:Open on the Board")).toBe(true);
    expect(app.shows("id:work-dev-route")).toBe(false);
    await app.press("id:work-link-board");
    await app.waitFor("id:work-dev-route");
    const route = app.texts().find((line) => line.startsWith("/board"));
    expect(decodeURIComponent(route ?? "")).toBe("/board?item=rendair/rendair#691");
  });
}

// The same actions without unfolding: a right-click on the row (Mac) or a held finger (phone) opens them as a menu.
for (const [name, variant, width, height] of [["Mac column, right-click", "column", 1280, 720], ["phone sheet, long press", "sheet", 390, 844]] as const) {
  test(`a link row's menu holds its actions and opens the item on the Board: ${name}`, async () => {
    using app = await start("status", variant, width, height);
    const row = "id:work-link-rendair/rendair#691";
    await app.waitFor(row);
    if (variant === "sheet") await app.longPress(row);
    else await app.rightClick(row);
    await app.waitFor("id:work-link-menu-board");
    expect(app.shows("id:work-link-menu-github")).toBe(true);
    expect(app.shows("id:work-link-details-rendair/rendair#691")).toBe(false);
    await app.press("id:work-link-menu-board");
    await app.waitFor("id:work-dev-route");
    const route = app.texts().find((line) => line.startsWith("/board"));
    expect(decodeURIComponent(route ?? "")).toBe("/board?item=rendair/rendair#691");
  });
}

// What is scheduled for the session: the Automations section after Attention and Tasks, before Links, in every placement.
const SCHEDULED = {
  ci: "id:work-automation-aut_fx_work_ci",
  deps: "id:work-automation-aut_fx_work_deps",
  child: "id:work-automation-aut_fx_work_child",
};
const automationsRoute = (app: App) => decodeURIComponent(app.texts().find((line) => line.startsWith("/h/")) ?? "");

test("the column lists what is scheduled, soonest first, with its state, trigger and next run; a session with nothing scheduled has no section", async () => {
  using app = await start("automations", "column");
  await app.waitFor(SCHEDULED.ci);
  expect(app.shows("text:Automations")).toBe(true);
  expect(app.shows("text:Check the CI run")).toBe(true);
  expect(app.shows("text:Nightly dependency sweep")).toBe(true);
  expect(app.shows("text:Active")).toBe(true);
  expect(app.shows("text:Paused")).toBe(true);
  expect(app.shows("text:cron 0 3 * * *")).toBe(true);
  expect(app.texts().some((line) => /^every 5 min · next \S/.test(line))).toBe(true);
  expect(app.shows("text:wakes this session")).toBe(true);
  // The active one with a next run leads; the paused one has none to show.
  expect(app.layout(SCHEDULED.ci)!.y).toBeLessThan(app.layout(SCHEDULED.deps)!.y);
  expect(app.texts().some((line) => /^cron 0 3 \* \* \* · next/.test(line))).toBe(false);
  // After Attention, before Links.
  expect(app.layout("id:work-needs-list")!.y).toBeLessThan(app.layout("id:work-automations")!.y);
  expect(app.layout("id:work-automations")!.y).toBeLessThan(app.layout("id:work-links-list")!.y);
  using none = await start("card", "column");
  await none.waitFor("id:work-links-list");
  await none.wait(500);
  expect(none.shows("id:work-automations")).toBe(false);
  expect(none.shows("text:Automations")).toBe(false);
});

for (const [name, variant, width, height] of [["popover", "popover", 1280, 900], ["tab", "tab", 1280, 900], ["phone sheet", "sheet", 390, 844]] as const) {
  test(`the ${name} lists the session's own, what prompts it and its subagents', and leaves the finished timer and other sessions' out`, async () => {
    using app = await start("automations-all", variant, width, height);
    await app.waitFor(SCHEDULED.ci);
    for (const shown of ["Check the CI run", "Watch the staging build", "Wake me for the deploy", "Standup nudge", "Nightly dependency sweep", "Poll the migration"])
      expect(app.shows(`text:${shown}`)).toBe(true);
    for (const left of ["Cut the release branch", "Licenses audit reminder", "Sweep the logs"]) expect(app.shows(`text:${left}`)).toBe(false);
    // A one-off timer says its time and wakes the session; the others say whose they are and when it is not this session.
    expect(app.texts().some((line) => /^at \S/.test(line))).toBe(true);
    expect(app.shows("text:by Review PR 2 of 3")).toBe(true);
    expect(app.shows("text:wakes this session · by Background pill")).toBe(true);
    expect(app.shows("text:Done")).toBe(true);
    // The press area: 44 pt on touch, 28 pt with a pointer; text never under 12 pt.
    const floor = variant === "sheet" ? 44 : 28;
    for (const id of ["aut_fx_work_ci", "aut_fx_work_deps", "aut_fx_work_deploy", "aut_fx_work_child", "aut_fx_work_other", "aut_fx_work_expired"])
      expect(app.layout(`id:work-automation-${id}`)!.height).toBeGreaterThanOrEqual(floor);
    for (const selector of ["text:Paused", "text:Check the CI run", "text:cron 0 3 * * *", "text:by Review PR 2 of 3"])
      expect(app.spanStyle(selector).fontSize).toBeGreaterThanOrEqual(12);
  });
}

test("a session with nothing but a wake-up has a card for it", async () => {
  using app = await start("timer", "column");
  await app.waitFor("id:work-automation-aut_fx_work_timer");
  expect(app.shows("text:Wake in 5 minutes")).toBe(true);
  expect(app.shows("text:wakes this session")).toBe(true);
  expect(app.shows("text:Attention")).toBe(false);
  expect(app.shows("text:Links")).toBe(false);
});

for (const [name, variant, width, height] of [["Mac column", "column", 1280, 720], ["phone sheet", "sheet", 390, 844]] as const) {
  test(`pressing a row opens the Automations screen on the session that created it: ${name}`, async () => {
    using app = await start("automations-all", variant, width, height);
    await app.waitFor(SCHEDULED.ci);
    expect(app.shows("id:work-dev-route")).toBe(false);
    await app.press(SCHEDULED.ci);
    await app.waitFor("id:work-dev-route");
    expect(automationsRoute(app)).toBe("/h/local/automations?sessionID=ses_fx_work_card");
    // A subagent's opens its creator's list; a finished one opens Done.
    await app.press(SCHEDULED.child);
    await app.waitUntil(() => automationsRoute(app) === "/h/local/automations?sessionID=ses_fx_work_child");
    await app.press("id:work-automation-aut_fx_work_expired");
    await app.waitUntil(() => automationsRoute(app) === "/h/local/automations?status=ended&sessionID=ses_fx_work_card");
  });
}
