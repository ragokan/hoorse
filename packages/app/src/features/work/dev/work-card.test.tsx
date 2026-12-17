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
  expect(app.shows("text:Needs you")).toBe(true);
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

test("a pending permission is a third need; a signed-out gh draws the footer once", async () => {
  using three = await start("card-3", "column");
  await three.waitFor("text:bun run test:e2e");
  expect(three.shows("text:Permission")).toBe(true);
  using footer = await start("gh-footer", "column");
  await footer.waitFor("id:work-gh-note");
  expect(footer.shows("text:gh isn't signed in on this host")).toBe(true);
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
  expect(app.shows("text:Show in chat")).toBe(true);
  await app.press("id:work-link-rendair/rendair#680");
  await app.waitFor("id:work-link-details-rendair/rendair#680", { state: "gone" });
});

test("more checkouts unfold", async () => {
  using app = await start("card", "column");
  await app.press("id:work-more-checkouts");
  await app.waitFor("id:work-checkout-other-docker");
});

test("a repository lists its worktrees under it: the first three, then a toggle for the rest", async () => {
  using app = await start("farm", "column");
  await app.waitFor("id:work-checkout-hoorse");
  expect(app.shows("id:work-checkout-worktrees-hoorse")).toBe(true);
  expect(app.shows("text:46 worktrees")).toBe(true);
  // Each worktree is a nested row with its marks; a branch that differs from the folder shows beneath it, a detached HEAD says so.
  expect(app.shows("id:work-worktree-font-weight")).toBe(true);
  expect(app.shows("text:39 files")).toBe(true);
  expect(app.shows("id:work-worktree-branch-font-weight")).toBe(false);
  expect(app.shows("id:work-worktree-bundled-fonts")).toBe(true);
  expect(app.shows("text:31 files · ↑1")).toBe(true);
  expect(app.shows("text:fonts/bundled")).toBe(true);
  expect(app.shows("text:detached HEAD")).toBe(true);
  // Only the first three; no worktree is a checkout of its own.
  expect(app.shows("id:work-worktree-bun-15")).toBe(false);
  expect(app.shows("id:work-checkout-wt-01")).toBe(false);
  expect(app.shows("id:work-checkout-font-weight")).toBe(false);
  expect(app.shows("text:43 more worktrees")).toBe(true);
  // Repositories without worktrees carry no note; the clean ones stay behind "4 more checkouts".
  expect(app.shows("id:work-checkout-worktrees-warper")).toBe(false);
  expect(app.shows("text:4 more checkouts")).toBe(true);
  // Unfolding lists the rest the plugin sent (16 of 46) and says how many it left out.
  await app.press("id:work-worktrees-more-hoorse");
  await app.waitFor("id:work-worktree-bun-15");
  expect(app.shows("text:4 files · ↑4")).toBe(false);
  expect(app.shows("text:2 files · ↑4")).toBe(true);
  expect(app.shows("id:work-worktrees-unlisted-hoorse")).toBe(true);
  expect(app.shows("text:+ 30 not listed")).toBe(true);
  await app.press("id:work-worktrees-more-hoorse");
  await app.waitFor("id:work-worktree-bun-15", { state: "gone" });
});

test("a session in a worktree shows the repository's other worktrees under its four rows", async () => {
  using app = await start("tree-worktrees", "column");
  await app.waitFor("id:work-tree-worktrees");
  expect(app.shows("text:5 other worktrees")).toBe(true);
  expect(app.shows("id:work-worktree-hoorse-fonts")).toBe(true);
  expect(app.shows("id:work-worktree-hoorse")).toBe(true);
  expect(app.shows("id:work-worktree-hoorse-chat-width")).toBe(true);
  expect(app.shows("id:work-worktree-hoorse-scroll")).toBe(false);
  await app.press("id:work-worktrees-more-hoorse");
  await app.waitFor("id:work-worktree-hoorse-scroll");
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

test("a work tree shows its four rows", async () => {
  using app = await start("tree", "column");
  await app.waitFor("id:work-tree-branch");
  expect(app.shows("text:Repository")).toBe(true);
  expect(app.shows("text:3 uncommitted files")).toBe(true);
  expect(app.shows("text:No pull request yet")).toBe(true);
  expect(app.shows("text:8789c9c")).toBe(true);
});

test("the tab and sheet variants show the same sections", async () => {
  using tab = await start("card", "tab");
  expect(tab.shows("text:Needs you")).toBe(true);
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
  // The first line sits one 21 pt row under Linked's, where a one-line row's text sits.
  const linked = app.layout("id:work-link-row-linked-" + pullRequest + "-key");
  const watchingKey = app.layout("id:work-link-row-watching-" + pullRequest + "-key");
  const watchingRow = app.layout("id:work-link-row-watching-" + pullRequest);
  expect(linked).not.toBeNull();
  expect(watchingKey).not.toBeNull();
  expect(watchingRow).not.toBeNull();
  expect(watchingKey!.y - linked!.y).toBeGreaterThan(20.5);
  expect(watchingKey!.y - linked!.y).toBeLessThan(21.5);
  // The row is 21 pt plus one line of text: its height less the key's line is 21.
  expect(watchingRow!.height - watchingKey!.height).toBeGreaterThan(20.5);
  expect(watchingRow!.height - watchingKey!.height).toBeLessThan(21.5);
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
