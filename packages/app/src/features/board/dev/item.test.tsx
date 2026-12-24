// The Board's item page over the fake Board source (no GitHub): the issue with its pull request's checks and its session, a pull request
// with two sessions, a cut thread and description, the states with no item, and the phone sheet.
//   nsh test src/features/board/dev/item.test.tsx
import { type App, expect, open, test } from "nsh/test";

const KEY = "@hoorse:dev/board-item";
const AURORA = "northwind/aurora";
const SESSION = "ses_fx_board_691";

async function start(config: Record<string, unknown> = {}, width = 1440, height = 860, settings: Record<string, unknown> = {}): Promise<App> {
  return open("./ItemEntry.tsx", {
    platform: "macos",
    width,
    height,
    clock: {},
    storage: {
      [KEY]: JSON.stringify({ ref: `${AURORA}#691`, presentation: "page", ...config }),
      "@hoorse:app-settings": JSON.stringify(settings),
    },
  });
}

const text = (app: App, id: string) => app.texts().includes(id);

test("the issue page: header, text, the pull request, its checks failing first, the session and its need", async () => {
  using app = await start();
  await app.waitFor("id:board-item-content", { timeout: 20_000 });
  // Header: back, "Board › #691", and the repository over the kind.
  expect(app.shows("id:board-item-back")).toBe(true);
  expect(app.texts()).toContain("#691");
  expect(app.texts()).toContain(`${AURORA} · Issue`);
  expect(app.shows("id:board-item-github")).toBe(true);
  expect(app.shows("id:board-item-more")).toBe(true);
  // The item's text and its three comments.
  expect(app.texts()).toContain("repository: the product moves into apps/web");
  expect(app.shows("id:board-item-markdown")).toBe(true);
  expect(app.shows("id:board-item-comments")).toBe(true);
  expect(app.count("id:board-comment")).toBeGreaterThan(0);
  // The closing pull request's card, and its checks: the failing one first, the passes folded.
  expect(app.texts()).toContain("Pull request #702");
  expect(app.texts()).toContain("fx/702 → main");
  // The size in green and red with separators, then the files.
  for (const words of ["+1,840", "−1,792", "· 42 files"]) expect(app.texts()).toContain(words);
  expect(app.texts()).toContain("Review required · requested from mira · review-bot commented");
  expect(app.texts()).toContain("11 of 12 passed");
  expect(app.layout("id:board-check-Deploy – aurora-web")!.y).toBeLessThan(app.layout("id:board-check-build")!.y);
  expect(app.texts()).toContain("+ 6 more passed");
  expect(app.shows("id:board-check-preview")).toBe(false);
  // The session working on it, with its newest open need.
  expect(app.shows(`id:board-session-${SESSION}`)).toBe(true);
  expect(app.texts()).toContain("Set the deploy project's Root Directory to apps/web, then rebuild #702's preview");
  expect(app.texts()).toContain("New session from #691");
});

test("the fold unfolds the passes", async () => {
  using app = await start();
  await app.waitFor("id:board-checks-fold", { timeout: 20_000 });
  await app.press("id:board-checks-fold");
  await app.waitFor("id:board-check-preview");
  expect(app.shows("id:board-checks-fold")).toBe(false);
});

test("Open session goes to the session's route", async () => {
  using app = await start();
  await app.waitFor("id:board-open-session", { timeout: 20_000 });
  await app.press("id:board-open-session");
  await app.waitUntil(() => app.texts().includes(`/h/local/s/${SESSION}`));
});

test("a pull request with two sessions: each has its own Open session, none is the card's primary", async () => {
  using app = await start({ ref: `${AURORA}#702`, second: true });
  await app.waitFor("id:board-sessions", { timeout: 20_000 });
  expect(app.texts()).toContain(`${AURORA} · Pull request`);
  expect(app.shows("id:board-open-session")).toBe(false);
  expect(app.shows(`id:board-open-session-${SESSION}`)).toBe(true);
  expect(app.shows("id:board-open-session-ses_fx_board_702")).toBe(true);
  await app.press("id:board-open-session-ses_fx_board_702");
  await app.waitUntil(() => app.texts().includes("/h/local/s/ses_fx_board_702"));
});

test("an item no session links offers New session alone", async () => {
  using app = await start({ ref: `${AURORA}#387` });
  await app.waitFor("id:board-sessions", { timeout: 20_000 });
  expect(app.shows("id:board-open-session")).toBe(false);
  expect(app.shows("id:board-new-session")).toBe(true);
});

test("a narrow page stacks the cards under the title; a wide one puts them beside the text", async () => {
  using narrow = await start({}, 700, 860);
  await narrow.waitFor("id:board-item-stacked", { timeout: 20_000 });
  expect(narrow.shows("id:board-item-side")).toBe(false);
  using wide = await start({}, 1440, 860);
  await wide.waitFor("id:board-item-side", { timeout: 20_000 });
  expect(wide.shows("id:board-item-stacked")).toBe(false);
});

/** The text column's width and the room left and right of it inside the main scroller. */
function column(app: App) {
  const main = app.layout("id:board-item-main")!;
  const headline = app.layout("id:board-item-headline")!;
  const body = app.layout("id:board-item-body")!;
  return { width: body.width, headline: headline.width, left: body.x - main.x, right: main.x + main.width - body.x - body.width };
}

test("the text column takes the chat's width, centred beside the cards", async () => {
  // 1440: the main scroller is 1060 pt (the cards take 380), Standard caps the column at 900 pt.
  using standard = await start();
  await standard.waitFor("id:board-item-side", { timeout: 20_000 });
  const narrow = column(standard);
  expect(narrow.width).toBe(900);
  expect(narrow.headline).toBe(900);
  expect(Math.abs(narrow.left - narrow.right)).toBeLessThanOrEqual(1);
  expect(narrow.left).toBeGreaterThan(34);
  // 1800 with Wide: 1040 pt, still centred.
  using wide = await start({}, 1800, 860, { chatWidth: "wide" });
  await wide.waitFor("id:board-item-side", { timeout: 20_000 });
  const wider = column(wide);
  expect(wider.width).toBe(1040);
  expect(wider.headline).toBe(1040);
  expect(Math.abs(wider.left - wider.right)).toBeLessThanOrEqual(1);
  // Full window has no cap: the main scroller less its 34 pt padding.
  using full = await start({}, 1800, 860, { chatWidth: "full" });
  await full.waitFor("id:board-item-side", { timeout: 20_000 });
  expect(column(full).left).toBe(34);
});

test("a pane narrower than the column takes its width with the usual padding", async () => {
  using app = await start({}, 700, 860);
  await app.waitFor("id:board-item-stacked", { timeout: 20_000 });
  const stacked = column(app);
  expect(stacked.width).toBe(700 - 2 * 34);
  expect(stacked.left).toBe(34);
  expect(stacked.right).toBe(34);
});

test("a thread GitHub cuts says how many earlier comments there are; a cut description points at GitHub", async () => {
  using thread = await start({ ref: `${AURORA}#388` });
  await thread.waitFor("id:board-item-earlier-comments", { timeout: 20_000 });
  expect(thread.texts()).toContain("15 earlier comments on GitHub");
  using clipped = await start({ ref: `${AURORA}#389` });
  await clipped.waitFor("id:board-item-body-clipped", { timeout: 20_000 });
});

test("gh signed out says so by the host's name", async () => {
  using out = await start({ gh: "signed-out" });
  await out.waitFor("id:board-item-note", { timeout: 20_000 });
  expect(out.texts().some((line) => /^gh isn't signed in on .+\. Run gh auth login there$/.test(line))).toBe(true);
});

test("a failed read shows the error with Retry", async () => {
  using app = await start({ fail: "GitHub is unreachable" });
  await app.waitFor("id:board-item-error", { timeout: 20_000 });
  expect(app.shows("id:board-item-retry")).toBe(true);
});

test("the page reads once on open and again every minute", async () => {
  using app = await start();
  await app.waitFor("id:board-item-content", { timeout: 20_000 });
  expect(text(app, "reads 1")).toBe(true);
  await app.clock!.runFor(60_000);
  await app.waitUntil(() => text(app, "reads 2"));
});

test("the back chevron closes the page", async () => {
  using app = await start();
  await app.waitFor("id:board-item-back", { timeout: 20_000 });
  expect(text(app, "closed 0")).toBe(true);
  await app.press("id:board-item-back");
  await app.waitUntil(() => text(app, "closed 1"));
});

test("on the phone the item is a sheet: it closes before Open session jumps", async () => {
  using app = await start({ presentation: "sheet" }, 390, 844);
  await app.waitFor("id:board-item-sheet-content", { timeout: 20_000 });
  expect(app.texts()).toContain("repository: the product moves into apps/web");
  expect(app.shows("id:board-pull-status")).toBe(true);
  expect(app.shows("id:board-item-github")).toBe(true);
  await app.press("id:board-open-session");
  await app.waitUntil(() => text(app, "closed 1"));
  await app.waitUntil(() => app.texts().includes(`/h/local/s/${SESSION}`));
});

test("the item page's check and comment rows are at the Work card's size; the description stays at the content size", async () => {
  using app = await start();
  await app.waitFor("id:board-item-content", { timeout: 20_000 });
  expect(app.spanStyle("text:Deploy – aurora-web").fontSize).toBe(13.5);
  expect(app.spanStyle("text:mira >> nth=0").fontSize).toBe(13.5);
  using larger = await open("./ItemEntry.tsx", {
    platform: "macos",
    width: 1440,
    height: 860,
    clock: {},
    storage: {
      [KEY]: JSON.stringify({ ref: `${AURORA}#691`, presentation: "page" }),
      "@hoorse:app-settings": JSON.stringify({ workFontSize: 19 }),
    },
  });
  await larger.waitFor("id:board-item-content", { timeout: 20_000 });
  expect(larger.spanStyle("text:Deploy – aurora-web").fontSize! > 13.5).toBe(true);
});

test("an issue page shows From the PR: the closing PR description's first plain paragraph", async () => {
  using app = await start();
  await app.waitFor("id:board-pull-from", { timeout: 20_000 });
  expect(app.texts()).toContain("From the PR");
  expect(app.texts().some((text) => text.includes("the build, the deploy and the preview links move with it"))).toBe(true);
  // The session's need box is tinted.
  expect(app.shows("id:board-session-need")).toBe(true);
});

test("a pull request's page has no From the PR", async () => {
  using app = await start({ ref: `${AURORA}#702` });
  await app.waitFor("id:board-item-content", { timeout: 20_000 });
  expect(app.shows("id:board-pull-from")).toBe(false);
});

test("on the phone a refused Watch says why in the sheet, not under it", async () => {
  using app = await start({ ref: `${AURORA}#387`, presentation: "sheet", denyWrites: true }, 390, 844);
  await app.waitFor("id:board-item-more", { timeout: 20_000 });
  await app.press("id:board-item-more");
  await app.waitFor("id:board-watch");
  await app.press("id:board-watch");
  await app.waitFor("id:board-item-sheet >> text:/^Couldn't watch #387/");
});
