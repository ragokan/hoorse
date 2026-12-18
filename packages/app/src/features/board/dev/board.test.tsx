// Headless tests of the Board screen, My work and the sidebar's Board row over the fake Board source (no daemon, no gh).
//   nsh test src/features/board/dev/board.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { BOARD_OUTDATED } from "../api";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1440, height: 860 };
const BOARD_ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "board" }) };
const HISTORY_ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "history" }) };
const AURORA = "northwind/aurora";

function at(storage: Record<string, string>, options: object = {}) {
  return { ...WINDOW, storage: { ...storage, "@hoorse:dev/board": JSON.stringify(options) } };
}

const reads = (app: App) => Number(app.storage()["@hoorse:dev/board-mine-reads"] ?? "0");
const projectReads = (app: App) => Number(app.storage()["@hoorse:dev/board-project-reads"] ?? "0");
const group = (app: App, name: string) => app.accessibility(`id:board-group-${name}`)?.label;

async function openBoard(storage: Record<string, string> = BOARD_ROUTE, options: object = {}) {
  const app = await open(ENTRY, at(storage, options));
  await app.waitFor(storage === BOARD_ROUTE ? "id:board-screen" : "id:sidebar-machine", { timeout: 10000 });
  return app;
}

test("My work: the four groups in order with their counts, and a linked session's need promotes its item", async () => {
  const app = await openBoard();
  await app.waitFor("id:board-mine-list");
  await app.waitFor(`id:board-row-need-${AURORA}#691`);
  const groups = ["needs", "waiting", "approved", "shipped"];
  const tops = groups.map((group) => app.layout(`id:board-group-${group}`)?.y ?? -1);
  expect(tops.every((y) => y >= 0)).toBe(true);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  // #691 waits on #702, but its session has an open need: it moves to Needs you.
  expect(app.layout(`id:board-row-${AURORA}#691`)!.y < app.layout("id:board-group-waiting")!.y).toBe(true);
  const texts = app.texts();
  expect(group(app, "needs")).toBe("Needs you, 4");
  expect(group(app, "waiting")).toBe("Waiting on others, 3");
  expect(group(app, "approved")).toBe("You approved, not merged, 1");
  expect(group(app, "shipped")).toBe("Shipped today, 5");
  for (const text of ["assigned to you", "waits on #702", "Today"]) expect(texts).toContain(text);
  // The view switch carries the needs count; the header says how many repositories.
  expect(texts).toContain("My work 4");
  expect(texts.some((text) => text.startsWith("Assigned to you, your pull requests and your reviews · 2 repositories"))).toBe(true);
  // A shipped issue's merged PRs sit 30 pt in.
  const issue = app.layout(`id:board-row-${AURORA}#675`)!;
  const pr = app.layout(`id:board-row-${AURORA}#680`)!;
  expect(pr.x - issue.x).toBe(30);
  // Wide: the Today rail.
  expect(app.shows("id:board-today")).toBe(true);
  app.dispose();
});

test("owners set on the host: My work keeps only their items, and its empty state says whose repositories are read", async () => {
  // The fixture's items are all northwind's: nothing is left under another owner, and the reason shows.
  const empty = await openBoard(BOARD_ROUTE, { owners: ["harbor"] });
  await empty.waitFor("id:board-mine-empty");
  await empty.waitFor("id:board-mine-owners");
  expect(empty.texts()).toContain("Only harbor's repositories · set on this host");
  expect(empty.shows("id:board-mine-list")).toBe(false);
  empty.dispose();
  const list = await openBoard(BOARD_ROUTE, { owners: ["northwind"] });
  await list.waitFor("id:board-mine-list");
  expect(list.shows("id:board-mine-owners")).toBe(false);
  list.dispose();
});

test("pressing a row opens the item page in place of the list", async () => {
  const app = await openBoard();
  await app.waitFor(`id:board-row-${AURORA}#702`);
  await app.press(`id:board-row-${AURORA}#702`);
  await app.waitFor("id:board-item-slot");
  expect(app.shows("id:board-mine-list")).toBe(false);
  app.dispose();
});

test("closing an item finds My work scrolled where it was", async () => {
  const app = await open(ENTRY, { ...at(BOARD_ROUTE), height: 520 });
  await app.waitFor("id:board-mine-list", { timeout: 10000 });
  await app.waitFor(`id:board-row-${AURORA}#702`);
  await app.scroll("id:board-mine-list", 260);
  await app.wait(50);
  const refs = ["#702", "#387", "#691", "#688", "#701", "#675", "#680", "#679", "#677"].map((n) => `${AURORA}${n}`);
  const row = refs.find((ref) => app.shows(`id:board-row-${ref}`) && (app.layout(`id:board-row-${ref}`)?.y ?? -1) > 120)!;
  const before = app.layout(`id:board-row-${row}`)!.y;
  await app.press(`id:board-row-${row}`);
  await app.waitFor("id:board-item-back");
  await app.press("id:board-item-back");
  await app.waitUntil(() => app.shows("id:board-mine-list"));
  await app.wait(50);
  expect(app.layout(`id:board-row-${row}`)?.y).toBe(before);
  app.dispose();
});

test("an older host shows one muted line where the content goes", async () => {
  const app = await openBoard(BOARD_ROUTE, { outdated: true });
  await app.waitFor("id:board-outdated");
  expect(app.texts()).toContain(BOARD_OUTDATED);
  expect(app.shows("id:board-mine-list")).toBe(false);
  app.dispose();
});

test("gh signed out on the host says so", async () => {
  const app = await openBoard(BOARD_ROUTE, { gh: "signed-out" });
  await app.waitFor("id:board-gh");
  expect(app.texts().some((text) => text.startsWith("gh isn't signed in on ") && text.endsWith(". Run gh auth login there"))).toBe(true);
  app.dispose();
});

test("My work reads every 60 s while it shows, and stops while Settings covers it", async () => {
  const app = await openBoard();
  await app.waitFor("id:board-mine-list");
  await app.waitUntil(() => reads(app) >= 1);
  const first = reads(app);
  await app.clock!.fastForward(61_000);
  await app.waitUntil(() => reads(app) > first);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-settings");
  const covered = reads(app);
  await app.clock!.fastForward(61_000);
  await app.clock!.fastForward(61_000);
  await app.wait(100);
  expect(reads(app)).toBe(covered);
  app.dispose();
});

test("the Project view reads every 60 s while it shows, again on Refresh, and stops while Settings covers it", async () => {
  const app = await openBoard({ "@hoorse:app/last-route": JSON.stringify({ kind: "board", view: "project" }) });
  await app.waitUntil(() => projectReads(app) >= 1);
  await app.wait(50);
  const opened = projectReads(app);
  await app.press("id:board-refresh");
  await app.waitUntil(() => projectReads(app) > opened);
  const refreshed = projectReads(app);
  await app.clock!.fastForward(61_000);
  await app.waitUntil(() => projectReads(app) > refreshed);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-settings");
  const covered = projectReads(app);
  await app.clock!.fastForward(61_000);
  await app.clock!.fastForward(61_000);
  await app.wait(100);
  expect(projectReads(app)).toBe(covered);
  app.dispose();
});

test("a stale My work answer (the host's last reading) reads again about 5 s later; a fresh one waits for the poll", async () => {
  const app = await openBoard(BOARD_ROUTE, { stale: { forMs: 3_000 } });
  await app.waitFor("id:board-mine-list");
  await app.waitUntil(() => reads(app) >= 1);
  await app.wait(50);
  const first = reads(app);
  await app.clock!.fastForward(4_000);
  await app.wait(50);
  expect(reads(app)).toBe(first);
  await app.clock!.fastForward(1_500);
  await app.waitUntil(() => reads(app) > first);
  await app.wait(100);
  expect(reads(app)).toBe(first + 1);
  // That answer is fresh: nothing more until the 60 s poll.
  await app.clock!.fastForward(20_000);
  await app.wait(100);
  expect(reads(app)).toBe(first + 1);
  app.dispose();
});

test("stale answers read again at most three times in a row; a failed refresh's stale answer waits for the poll", async () => {
  const app = await openBoard(BOARD_ROUTE, { stale: { forMs: 3_600_000 } });
  await app.waitFor("id:board-mine-list");
  await app.waitUntil(() => reads(app) >= 1);
  await app.wait(50);
  const first = reads(app);
  for (let step = 1; step <= 3; step++) {
    await app.clock!.fastForward(5_500);
    await app.waitUntil(() => reads(app) === first + step);
  }
  await app.clock!.fastForward(20_000);
  await app.wait(100);
  expect(reads(app)).toBe(first + 3);
  app.dispose();
  const failed = await openBoard(BOARD_ROUTE, { stale: { forMs: 3_600_000, error: "HTTP 502: Bad Gateway" } });
  await failed.waitFor("id:board-mine-list");
  await failed.waitUntil(() => reads(failed) >= 1);
  await failed.wait(50);
  const before = reads(failed);
  await failed.clock!.fastForward(20_000);
  await failed.wait(100);
  expect(reads(failed)).toBe(before);
  failed.dispose();
});

test("a stale Project view answer reads the project again about 5 s later", async () => {
  const app = await openBoard({ "@hoorse:app/last-route": JSON.stringify({ kind: "board", view: "project" }) }, { stale: { forMs: 3_000 } });
  await app.waitUntil(() => projectReads(app) >= 1);
  await app.wait(50);
  const first = projectReads(app);
  await app.clock!.fastForward(5_500);
  await app.waitUntil(() => projectReads(app) === first + 1);
  await app.clock!.fastForward(20_000);
  await app.wait(100);
  expect(projectReads(app)).toBe(first + 1);
  app.dispose();
});

test("the Sources button opens the Sources sheet, and so does the Project view's Choose a project… with nothing to show", async () => {
  const app = await openBoard();
  await app.waitFor("id:board-sources-button");
  await app.press("id:board-sources-button");
  await app.waitFor("id:sources-sheet");
  app.dispose();
  const empty = await openBoard({ "@hoorse:app/last-route": JSON.stringify({ kind: "board", view: "project" }) }, { suggested: null });
  await empty.waitFor("id:board-project-choose");
  await empty.press("id:board-project-choose");
  await empty.waitFor("id:sources-sheet");
  empty.dispose();
});

test("the Board row: last in the nav, its needs count, and Board opens from it", async () => {
  const app = await openBoard(HISTORY_ROUTE);
  const tops = ["sidebar-machine", "sidebar-board"].map((id) => app.layout(`id:${id}`)!.y);
  expect(tops[0]! < tops[1]!).toBe(true);
  await app.waitFor("id:sidebar-board-count");
  expect(app.accessibility("id:sidebar-board-count")?.label).toBe("4 need you");
  await app.press("id:sidebar-board");
  await app.waitUntil(() => app.accessibility("id:sidebar-board")?.selected === true);
  await app.waitFor("id:board-screen");
  app.dispose();
});

test("a hidden Board row reads nothing (with the sidebar section off too: the section reads on its own)", async () => {
  const hidden = {
    "@hoorse:app-settings": JSON.stringify({ sidebarNavItems: [{ key: "board", visible: false }] }),
    "@hoorse:board": JSON.stringify({ sidebarSection: false }),
  };
  const app = await openBoard({ ...HISTORY_ROUTE, ...hidden });
  expect(app.count("id:sidebar-board")).toBe(0);
  await app.clock!.fastForward(6 * 60_000);
  await app.clock!.fastForward(6 * 60_000);
  await app.wait(100);
  expect(reads(app)).toBe(0);
  app.dispose();
});
const PROJECT_ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "board", view: "project" }) };
const says = (app: App, text: string) => app.texts().includes(text);

test("the Project header names the project and its owner, never the raw source", async () => {
  const app = await openBoard(PROJECT_ROUTE);
  await app.waitFor("id:project-column-code-review", { timeout: 10000 });
  await app.waitUntil(() => says(app, "Aurora v2 · northwind"));
  expect(app.texts().some((text) => text.includes("projects/"))).toBe(false);
  app.dispose();
});

test("phone: the Project header reads the project's title and the filter", async () => {
  const app = await open(ENTRY, { ...at(PROJECT_ROUTE), platform: "ios", width: 390, height: 844 });
  await app.waitFor("id:project-chip-code-review", { timeout: 10000 });
  await app.waitUntil(() => says(app, "Aurora v2 · Team"));
  expect(app.texts().some((text) => text.includes("projects/"))).toBe(false);
  await app.press("id:project-filter-mine");
  await app.waitUntil(() => says(app, "Aurora v2 · Mine"));
  app.dispose();
});

test("at 1000 pt the title keeps its room and the subtitle is the one cut", async () => {
  const wide = await openBoard();
  await wide.waitFor("id:board-mine-list");
  const title = wide.layout("id:board-title")!.width;
  const full = wide.layout("id:board-subtitle")!.width;
  wide.dispose();
  const app = await open(ENTRY, { ...at(BOARD_ROUTE), width: 1000 });
  await app.waitFor("id:board-mine-list", { timeout: 10000 });
  expect(app.layout("id:board-title")!.width).toBe(title);
  expect(app.layout("id:board-subtitle")!.width < full).toBe(true);
  app.dispose();
});

test("a narrow window's header fits its four views and actions between the title and the window's edge", async () => {
  for (const width of [1000, 900]) {
    const app = await open(ENTRY, { ...at(BOARD_ROUTE), width });
    await app.waitFor("id:board-mine-list", { timeout: 10000 });
    const title = app.layout("id:board-title")!;
    // Refresh opens the actions (there is no rail at this width); the last one ends inside the window.
    expect(app.layout("id:board-refresh")!.x).toBeGreaterThanOrEqual(title.x + title.width);
    const github = app.layout("id:board-github")!;
    expect(github.x + github.width).toBeLessThanOrEqual(width);
    // The switch takes the phone's short names, and Refresh drops its text.
    expect(app.texts()).toContain("PRs");
    expect(app.count("id:board-updated")).toBe(0);
    app.dispose();
  }
});

test("the Board row and its strip button draw no dot; the strip's label carries the count", async () => {
  const app = await openBoard(HISTORY_ROUTE);
  await app.waitFor("id:sidebar-board-count");
  expect(app.accessibility("id:sidebar-board-count")?.label).toBe("4 need you");
  expect(app.count("id:sidebar-board-dot")).toBe(0);
  app.dispose();
  const short = await open(ENTRY, { ...at(HISTORY_ROUTE), height: 560 });
  await short.waitFor("id:sidebar-nav-strip", { timeout: 10000 });
  await short.waitUntil(() => short.accessibility("id:sidebar-board")?.label === "Board · 4 need you");
  expect(short.count("id:sidebar-board-dot")).toBe(0);
  short.dispose();
});

const SETTINGS = "@hoorse:app-settings";
async function lineSizes(settings: object = {}) {
  const app = await open(ENTRY, at({ ...BOARD_ROUTE, [SETTINGS]: JSON.stringify(settings) }));
  await app.waitFor(`id:board-row-${AURORA}#387`, { timeout: 10000 });
  const sizes = {
    title: app.spanStyle("text:#387 Sign-in: keep the redirect after a password reset").fontSize,
    meta: app.spanStyle("text:assigned to you >> nth=0").fontSize,
  };
  app.dispose();
  return sizes;
}

test("My work's lines are at the Work card's size: it moves them, the Interface and chat sizes don't", async () => {
  // The Mac's default Work card size is 16: primary lines at its sm (14), secondary at its xs (13.5).
  const base = await lineSizes();
  expect(base).toEqual({ title: 14, meta: 13.5 });
  const larger = await lineSizes({ workFontSize: 19 });
  expect(larger.title! > 14 && larger.meta! > 13.5).toBe(true);
  expect(await lineSizes({ uiBaseFontSize: 18, contentFontSize: 20 })).toEqual(base);
});

test("My work's rows say your PR, a shipped issue's merged count and an unreviewed PR's size; the rail says who reviewed, merged and updated", async () => {
  using app = await openBoard();
  await app.waitFor("id:board-mine-list");
  await app.waitFor("id:board-today");
  const texts = app.texts();
  expect(texts.some((text) => text.includes("your PR · "))).toBe(true);
  expect(texts).toContain("3 of 3 pull requests merged");
  // #688 has no review yet: its size shows, in green and red.
  for (const words of ["+96", "−31"]) expect(texts).toContain(words);
  // The rail: mira's review of #702, the update after your approval of #701, your merge of #680, #675's move to Done.
  for (const key of [`review:${AURORA}#702:mira`, `after:${AURORA}#701`, `merged:${AURORA}#680`, `done:${AURORA}#675`]) expect(app.shows(`id:board-today-${key}`)).toBe(true);
  for (const words of ["mira reviewed", "mira updated", "You merged", "after you approved it", "moved to Done · Aurora v2"])
    expect(texts.some((text) => text.includes(words))).toBe(true);
});
