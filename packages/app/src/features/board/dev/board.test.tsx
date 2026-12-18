// Headless tests of the Board screen (the Project view under its header) and the sidebar's Board row over the fake
// Board source (no daemon, no gh).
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
const says = (app: App, text: string) => app.texts().includes(text);

async function openBoard(storage: Record<string, string> = BOARD_ROUTE, options: object = {}) {
  const app = await open(ENTRY, at(storage, options));
  await app.waitFor(storage === HISTORY_ROUTE || "@hoorse:app-settings" in storage ? "id:sidebar-machine" : "id:board-screen", { timeout: 10000 });
  return app;
}

test("the Board is the Project view: no view switch, and a saved or linked view from before opens it", async () => {
  const saved = {
    "@hoorse:app/last-route": JSON.stringify({ kind: "board", view: "mine" }),
    "@hoorse:board": JSON.stringify({ view: "pulls" }),
  };
  const app = await openBoard(saved);
  await app.waitFor("id:project-column-code-review", { timeout: 10000 });
  expect(app.count("id:board-view")).toBe(0);
  for (const name of ["My work", "Pull requests", "PRs"]) expect(says(app, name)).toBe(false);
  app.dispose();
});

test("pressing a card opens the item page in place of the columns; Back finds them as they were", async () => {
  const app = await openBoard();
  await app.waitFor(`id:project-card-${AURORA}#691`, { timeout: 10000 });
  const before = app.layout(`id:project-card-${AURORA}#691`)!;
  await app.press(`id:project-card-${AURORA}#691`);
  await app.waitFor("id:board-item-slot");
  expect(app.shows("id:project-board")).toBe(false);
  await app.press("id:board-item-back");
  await app.waitUntil(() => app.shows(`id:project-card-${AURORA}#691`));
  expect(app.layout(`id:project-card-${AURORA}#691`)).toEqual(before);
  app.dispose();
});

test("an older host shows one muted line where the content goes", async () => {
  const app = await openBoard(BOARD_ROUTE, { outdated: true });
  await app.waitFor("id:board-outdated");
  expect(app.texts()).toContain(BOARD_OUTDATED);
  expect(app.shows("id:project-board")).toBe(false);
  app.dispose();
});

test("gh signed out on the host says so", async () => {
  const app = await openBoard(BOARD_ROUTE, { gh: "signed-out" });
  await app.waitFor("id:project-gh-note");
  expect(app.texts().some((text) => text.startsWith("gh isn't signed in on ") && text.endsWith(". Run gh auth login there"))).toBe(true);
  app.dispose();
});
test("the Project view reads every 60 s while it shows, again on Refresh, and stops while Settings covers it", async () => {
  const app = await openBoard();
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

test("a stale Project view answer reads the project again about 5 s later", async () => {
  const app = await openBoard(BOARD_ROUTE, { stale: { forMs: 3_000 } });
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

test("stale answers read again at most three times in a row; a failed refresh's stale answer waits for the poll", async () => {
  const app = await openBoard(BOARD_ROUTE, { stale: { forMs: 3_600_000 } });
  await app.waitUntil(() => projectReads(app) >= 1);
  await app.wait(50);
  const first = projectReads(app);
  for (let step = 1; step <= 3; step++) {
    await app.clock!.fastForward(5_500);
    await app.waitUntil(() => projectReads(app) === first + step);
  }
  await app.clock!.fastForward(20_000);
  await app.wait(100);
  expect(projectReads(app)).toBe(first + 3);
  app.dispose();
  const failed = await openBoard(BOARD_ROUTE, { stale: { forMs: 3_600_000, error: "HTTP 502: Bad Gateway" } });
  await failed.waitUntil(() => projectReads(failed) >= 1);
  await failed.wait(50);
  const before = projectReads(failed);
  await failed.clock!.fastForward(20_000);
  await failed.wait(100);
  expect(projectReads(failed)).toBe(before);
  failed.dispose();
});
test("the Sources button opens the Sources sheet, and so does Choose a project… with no project to show", async () => {
  const app = await openBoard();
  await app.waitFor("id:board-sources-button");
  await app.press("id:board-sources-button");
  await app.waitFor("id:sources-sheet");
  app.dispose();
  const empty = await openBoard(BOARD_ROUTE, { suggested: null });
  await empty.waitFor("id:board-project-choose");
  await empty.press("id:board-project-choose");
  await empty.waitFor("id:sources-sheet");
  empty.dispose();
});

test("the Board row: last in the nav, no number drawn but its label carries the count, and Board opens from it", async () => {
  const app = await openBoard(HISTORY_ROUTE);
  const tops = ["sidebar-machine", "sidebar-board"].map((id) => app.layout(`id:${id}`)!.y);
  expect(tops[0]! < tops[1]!).toBe(true);
  await app.waitUntil(() => app.accessibility("id:sidebar-board")?.label === "Board · 4 need you", { timeout: 10000 });
  // The row draws no count, as the strip draws no badge: the label and the tooltip say it.
  expect(app.count("id:sidebar-board-count")).toBe(0);
  expect(app.count("id:sidebar-board >> text:4")).toBe(0);
  await app.press("id:sidebar-board");
  await app.waitUntil(() => app.accessibility("id:sidebar-board")?.selected === true);
  await app.waitFor("id:board-screen");
  app.dispose();
});

test("a hidden Board row reads nothing", async () => {
  const hidden = {
    "@hoorse:app-settings": JSON.stringify({ sidebarNavItems: [{ key: "board", visible: false }] }),
  };
  const app = await openBoard({ ...HISTORY_ROUTE, ...hidden });
  expect(app.count("id:sidebar-board")).toBe(0);
  await app.clock!.fastForward(6 * 60_000);
  await app.clock!.fastForward(6 * 60_000);
  await app.wait(100);
  expect(reads(app)).toBe(0);
  app.dispose();
});

test("the header names the project and its owner, never the raw source, and says when the host read it", async () => {
  const app = await openBoard();
  await app.waitFor("id:project-column-code-review", { timeout: 10000 });
  await app.waitUntil(() => says(app, "Aurora v2 · northwind"));
  expect(app.texts().some((text) => text.includes("projects/"))).toBe(false);
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Updated ")));
  app.dispose();
});
test("phone: the Project header reads the project's title and the filter", async () => {
  const app = await open(ENTRY, { ...at(BOARD_ROUTE), platform: "ios", width: 390, height: 844 });
  await app.waitFor("id:project-chip-code-review", { timeout: 10000 });
  await app.waitUntil(() => says(app, "Aurora v2 · Team"));
  expect(app.texts().some((text) => text.includes("projects/"))).toBe(false);
  await app.press("id:project-filter-mine");
  await app.waitUntil(() => says(app, "Aurora v2 · Mine"));
  app.dispose();
});

test("a narrow window's header keeps the title, Updated and every action inside the window", async () => {
  for (const width of [1000, 760]) {
    const app = await open(ENTRY, { ...at(BOARD_ROUTE), width });
    await app.waitFor("id:project-column-code-review", { timeout: 10000 });
    const title = app.layout("id:board-title")!;
    expect(app.layout("id:board-refresh")!.x).toBeGreaterThanOrEqual(title.x + title.width);
    expect(app.shows("id:board-updated")).toBe(true);
    const github = app.layout("id:board-github")!;
    expect(github.x + github.width).toBeLessThanOrEqual(width);
    app.dispose();
  }
});
test("the Board row and its strip button draw no dot; their labels carry the count", async () => {
  const app = await openBoard(HISTORY_ROUTE);
  await app.waitUntil(() => app.accessibility("id:sidebar-board")?.label === "Board · 4 need you", { timeout: 10000 });
  expect(app.count("id:sidebar-board-dot")).toBe(0);
  app.dispose();
  const short = await open(ENTRY, { ...at(HISTORY_ROUTE), height: 560 });
  await short.waitFor("id:sidebar-nav-strip", { timeout: 10000 });
  await short.waitUntil(() => short.accessibility("id:sidebar-board")?.label === "Board · 4 need you");
  expect(short.count("id:sidebar-board-dot")).toBe(0);
  short.dispose();
});
