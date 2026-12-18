// The Board's item menu and Status picker over the fixture host: what the menu offers, what a start does, and what each write
// shows when GitHub allows it, refuses it or the host is too old.
//   nsh test src/features/board/dev/actions.test.tsx
import { type App, expect, open, test } from "nsh/test";
import type { ActionsFixtureOptions } from "./actions-fixture";

const KEY = "@hoorse:dev/board-actions";

/** The plugin requests began with `first`, and a landed write was followed by the Board reading the nav row's count again. */
async function wroteThenReread(app: App, first: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.startsWith(`requests:${first}`) && text.slice(`requests:${first}`.length).includes("board.mine")));
}

async function start(variant: "menu" | "picker", options: ActionsFixtureOptions = {}, project: Record<string, unknown> = {}): Promise<App> {
  const app = await open("./ActionsEntry.tsx", {
    platform: "macos",
    width: 1200,
    height: 720,
    storage: { [KEY]: JSON.stringify({ variant, options, project }) },
  });
  await app.waitFor("id:board-actions-page", { timeout: 20_000 });
  return app;
}

const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };

async function openMenu(app: App): Promise<void> {
  await app.waitFor("id:board-row");
  await app.rightClick("id:board-row");
  await app.waitFor("id:board-start-in");
}

test("the menu offers Start session in the folder that holds the repository, Start session in…, Assign, Watch and Open on GitHub", async () => {
  using app = await start("menu");
  await app.waitFor("id:board-row");
  // A row's menu draws nothing until it opens: a list of rows holds no hidden items.
  expect(app.shows("text:Open on GitHub")).toBe(false);
  await openMenu(app);
  await app.waitFor("id:board-start-here");
  expect(app.shows("text:Start session in aurora")).toBe(true);
  expect(app.shows("text:Start session in…")).toBe(true);
  expect(app.shows("text:Assign to me")).toBe(true);
  expect(app.shows("text:Watch on GitHub")).toBe(true);
  expect(app.shows("text:Open on GitHub")).toBe(true);
  // Opening reads what GitHub lets this user do with the item.
  await app.waitFor("text:requests:board.folders,board.item", { timeout: 10_000 }).catch(() => undefined);
  expect(app.shows("text:You can't assign in northwind/aurora")).toBe(false);
});

test("a repository no folder holds leaves Start session in… as the only start", async () => {
  using app = await start("menu", { repos: {} });
  await openMenu(app);
  expect(app.count("id:board-start-here")).toBe(0);
  expect(app.shows("text:Start session in…")).toBe(true);
});

test("pressing the first row starts the session and opens it", async () => {
  using app = await start("menu");
  await openMenu(app);
  await app.waitFor("id:board-start-here");
  await app.press("id:board-start-here");
  await app.waitFor("text:route:session", { timeout: 10_000 });
  expect(app.shows("text:requests:board.folders,board.item,board.link")).toBe(true);
  // The session opens with a hint about what the composer holds, for 4 s.
  await app.waitFor("text:The issue is in the composer as a reference. The agent reads it with gh.");
});

test("Start session in… lists the folders that hold the repository, then every project, and a pick starts there and is remembered", async () => {
  // Two folders hold it: the one with the newest session is the first row's until the user picks the other.
  using app = await start("menu", { repos: { "/Users/demo/code/aurora": ["northwind/aurora"], "/Users/demo/code/harbor-api": ["northwind/aurora"] } });
  await openMenu(app);
  await app.press("id:board-start-in");
  await app.waitFor("text:In northwind/aurora");
  expect(app.shows("text:aurora")).toBe(true);
  expect(app.shows("text:harbor-api")).toBe(true);
  expect(app.shows("text:signal-lab")).toBe(true);
  await app.press("id:board-start-in-local-/Users/demo/code/harbor-api");
  await app.waitFor("text:route:session", { timeout: 10_000 });
  // The pick is remembered for this repository (and its session is now the newest there): the first row starts in it. That the
  // remembered folder outranks a newer session elsewhere is start.test.ts's.
  await openMenu(app);
  await app.waitFor("text:Start session in harbor-api");
});

test("Assign and Watch are disabled with their reasons when GitHub won't allow them, and press nothing", async () => {
  using app = await start("menu", { detail: { canUpdate: false, canSubscribe: false } });
  await openMenu(app);
  await app.waitFor("text:You can't assign in northwind/aurora");
  expect(app.shows("text:You can't watch in northwind/aurora")).toBe(true);
  await app.press("id:board-assign").catch(() => undefined);
  await app.press("id:board-watch").catch(() => undefined);
  await app.wait(300);
  expect(app.shows("text:requests:board.folders,board.item")).toBe(true);
});

test("Watch turns into Unwatch once GitHub has the subscription", async () => {
  using app = await start("menu");
  await openMenu(app);
  await app.waitFor("text:Watch on GitHub");
  await app.press("id:board-watch");
  await app.waitFor("text:Watching #387 on GitHub");
  await wroteThenReread(app, "board.folders,board.item,board.subscribe");
  await app.keyboard.press("escape");
  await openMenu(app);
  await app.waitFor("text:Unwatch");
});

test("Unwatch is offered when GitHub already has the subscription, and asks to turn it off", async () => {
  using app = await start("menu", { detail: { subscription: "subscribed" } });
  await openMenu(app);
  await app.waitFor("text:Unwatch");
  await app.press("id:board-watch");
  await app.waitFor("text:Stopped watching #387");
  await wroteThenReread(app, "board.folders,board.item,board.subscribe");
});

test("Assign to me assigns once: the menu then says it already is", async () => {
  using app = await start("menu");
  await openMenu(app);
  await app.waitFor("id:board-assign");
  await app.press("id:board-assign");
  await app.waitFor("text:Assigned #387 to you");
  await wroteThenReread(app, "board.folders,board.item,board.assign");
  await app.keyboard.press("escape");
  await openMenu(app);
  await app.waitFor("text:Already assigned to you");
});

test("a refused Assign tells the user why in a toast", async () => {
  using app = await start("menu", { refuse: { assign: ["forbidden", "FORBIDDEN"] } });
  await openMenu(app);
  await app.waitFor("id:board-assign");
  await app.press("id:board-assign");
  await app.waitFor("text:Couldn't assign #387: You can't assign in northwind/aurora");
});

// A menu opened with the pointer has no focused row until a key moves there (NSH's rule): Down, then ⏎, which the first row shows.
test("Down and ⏎ on the opened menu start in the first row's folder", async () => {
  using app = await start("menu");
  await openMenu(app);
  await app.waitFor("id:board-start-here");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("text:route:session", { timeout: 10_000 });
});

test("an older plugin leaves Start session in… working and tells the rest to update", async () => {
  using app = await start("menu", { outdated: true });
  await openMenu(app);
  await app.waitFor("text:Update Hoorse on this host to use the Board");
  expect(app.shows("text:Start session in…")).toBe(true);
  expect(app.count("id:board-start-here")).toBe(0);
});

// ---- the Status picker ----

async function pickStatus(app: App, option: string): Promise<void> {
  await app.waitFor("id:board-status-picker");
  await app.press("id:board-status-picker");
  await app.waitFor("id:board-status-option-" + option);
  await app.press("id:board-status-option-" + option);
}

test("the picker shows the item's Status, writes a pick at once and keeps it", async () => {
  using app = await start("picker");
  await app.waitFor("text:Todo");
  await pickStatus(app, "opt_done");
  await app.waitFor("text:Done");
  await wroteThenReread(app, "board.status.set");
  expect(app.shows("id:board-status-error")).toBe(false);
});

test("a Status write GitHub refuses puts the old value back and leaves an Alert until it is dismissed", async () => {
  using app = await start("picker", { refuse: { status: ["scope", "Resource not accessible"] } });
  await app.waitFor("text:Todo");
  await pickStatus(app, "opt_done");
  await app.waitFor("id:board-status-error");
  expect(app.shows("text:Needs the project scope on studio: gh auth refresh -s project")).toBe(true);
  expect(app.shows("text:Todo")).toBe(true);
  expect(app.shows("text:Done")).toBe(false);
  await app.press("id:board-status-error-dismiss");
  await app.waitFor("id:board-status-error", { state: "gone" });
});

test("without write access the picker stays, disabled, and its tooltip says why; no menu opens", async () => {
  using app = await start("picker", {}, { canWrite: false });
  await app.waitFor("text:Todo");
  await app.hover("id:board-status-picker");
  await app.waitFor("text:You can't edit Aurora v2");
  await app.press("id:board-status-picker").catch(() => undefined);
  expect(app.count("id:board-status-option-opt_done")).toBe(0);
});

test("phone: the menu is a sheet with rows at least 44 pt tall, and Start session in… is its next page", async () => {
  using app = await open("./ActionsEntry.tsx", { ...PHONE, storage: { [KEY]: JSON.stringify({ variant: "menu" }) } });
  await app.waitFor("id:board-actions-page", { timeout: 20_000 });
  await app.waitFor("id:board-more");
  await app.press("id:board-more");
  await app.waitFor("id:board-start-in");
  // A sheet (its grabber is there), not a popover, and every row is a touch target.
  expect(app.shows("label:Bottom sheet handle")).toBe(true);
  for (const id of ["board-start-here", "board-start-in"]) expect(app.layout(`id:${id}`)!.height).toBeGreaterThanOrEqual(44);
  await app.press("id:board-start-in");
  await app.waitFor("text:In northwind/aurora");
  await app.press("id:board-start-in-local-/Users/demo/code/aurora");
  await app.waitFor("text:route:session", { timeout: 10_000 });
});
