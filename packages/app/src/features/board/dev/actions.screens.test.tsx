// The Board's item actions as frames, from the whole Board's fake source (dev/fixture.ts): the item menu, its Start session in… pages,
// the session right after a start (its Work card links #387, the composer holds the prompt), the Status picker open and disabled.
// Desktop at 1360 x 860 and the phone's width at 390 x 844, drawn headless in Chrome (the compact layout follows the width; a Menu
// becomes a sheet only on a phone platform, so the menu frames at 390 pt show the popover, not the sheet):
//   nsh test --target web src/features/board/dev/actions.screens.test.tsx
// Saved to artifacts/board-e/ (pulled by rb.sh --pull artifacts/board-e, from packages/app).
import { type App, open, test } from "nsh/test";
import type { BoardFixtureOptions } from "./fixture";

const KEY = "@hoorse:dev/board-actions";
const DIR = "artifacts/board-e/";

async function frame(variant: "menu" | "picker", width: number, height: number, options: BoardFixtureOptions = {}): Promise<App> {
  const app = await open("./ActionsEntry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [KEY]: JSON.stringify({ variant, board: true, options }) },
  });
  await app.setViewport(width, height);
  return app;
}

async function sessionFrame(width: number, height: number): Promise<App> {
  const app = await open("./SessionEntry.tsx", { platform: "macos", width, height });
  await app.setViewport(width, height);
  return app;
}

/** The new session is open and the composer holds the prompt, unsent; on the wide layout #387 is in the Work card beside it (a phone keeps the card in the side panel). */
async function sessionOpened(app: App, workCard = true): Promise<void> {
  await app.waitFor("id:message-input", { timeout: 25_000 });
  await app.waitUntil(() => (app.value("id:message-input") ?? "").startsWith("Pick up #387"), { timeout: 10_000 });
  if (workCard) await app.waitFor("id:work-card", { timeout: 10_000 });
  await app.wait(800);
}

async function showMenu(app: App, open: () => Promise<void>): Promise<void> {
  await app.waitFor("id:board-row", { timeout: 20_000 });
  await open();
  await app.waitFor("id:board-start-in");
  // The folder row and what GitHub allows (Assign, Watch) have loaded.
  await app.waitFor("id:board-start-here");
  await app.waitFor("text:Already assigned to you");
  await app.wait(400);
}

test("desktop: the item menu on a row", async () => {
  using app = await frame("menu", 1360, 860);
  await showMenu(app, () => app.rightClick("id:board-row"));
  await app.screenshot(DIR + "01-menu.png");
});

test("desktop: Start session in… lists the folders that hold the repository, then every project", async () => {
  using app = await frame("menu", 1360, 860);
  await showMenu(app, () => app.rightClick("id:board-row"));
  await app.press("id:board-start-in");
  await app.waitFor("text:In northwind/aurora");
  await app.wait(400);
  await app.screenshot(DIR + "02-start-in-pages.png");
});

test("desktop: the session right after Start session: #387 in its Work card, the prompt in the composer, not sent", async () => {
  using app = await sessionFrame(1360, 860);
  await sessionOpened(app);
  await app.screenshot(DIR + "03-session-after-start.png");
});

test("desktop: the Status picker open on #691's Code Review", async () => {
  using app = await frame("picker", 1360, 860);
  await app.waitFor("id:board-status-picker", { timeout: 20_000 });
  await app.press("id:board-status-picker");
  await app.waitFor("id:board-status-option-opt_done");
  await app.wait(400);
  await app.screenshot(DIR + "04-status-picker-open.png");
});

test("desktop: the Status picker disabled, with its reason in the tooltip", async () => {
  using app = await frame("picker", 1360, 860, { denyWrites: true });
  await app.waitFor("id:board-status-picker", { timeout: 20_000 });
  await app.hover("id:board-status-picker");
  await app.waitFor("text:You can't edit Aurora v2");
  await app.wait(300);
  await app.screenshot(DIR + "05-status-picker-disabled.png");
});

test("desktop: a Status pick written: Done shows at once", async () => {
  using app = await frame("picker", 1360, 860);
  await app.waitFor("id:board-status-picker", { timeout: 20_000 });
  await app.press("id:board-status-picker");
  await app.waitFor("id:board-status-option-opt_done");
  await app.press("id:board-status-option-opt_done");
  await app.wait(600);
  await app.screenshot(DIR + "06-status-picker-written.png");
});

test("390 pt: the item menu (a popover on this macOS host; the sheet needs a phone platform)", async () => {
  using app = await frame("menu", 390, 844);
  await showMenu(app, () => app.rightClick("id:board-row"));
  await app.screenshot(DIR + "07-phone-menu.png");
});

test("390 pt: Start session in… as the menu's next page", async () => {
  using app = await frame("menu", 390, 844);
  await showMenu(app, () => app.rightClick("id:board-row"));
  await app.press("id:board-start-in");
  await app.waitFor("text:In northwind/aurora");
  await app.wait(400);
  await app.screenshot(DIR + "08-phone-start-in-pages.png");
});

test("390 pt: the session right after Start session, the compact layout", async () => {
  using app = await sessionFrame(390, 844);
  await sessionOpened(app, false);
  await app.screenshot(DIR + "09-phone-session-after-start.png");
});
