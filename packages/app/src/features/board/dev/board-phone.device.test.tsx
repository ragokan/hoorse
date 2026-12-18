// The Board on the Android emulator, as frames: the Board, the drawer's Board row, the item sheet, the item
// menu as a sheet, and the session right after Start session.
//   scripts/device-test.sh android src/features/board/dev/board-phone.device.test.tsx
// Saved to artifacts/mobile/android/board-*.png.
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const DIR = "artifacts/mobile/android/board-";
const REF = "northwind/aurora#387";

function at(route: object) {
  return { platform: "android" as const, storage: { "@hoorse:app/last-route": JSON.stringify(route), "@hoorse:dev/board": "{}" } };
}

async function settle(app: App): Promise<void> {
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 30_000 }).catch(() => undefined);
  await app.wait(800);
}

test("phone: the Board, then the drawer with Board", async () => {
  using app = await open(ENTRY, at({ kind: "board" }));
  await app.waitFor(`id:project-card-${REF}`, { timeout: 30_000 });
  await settle(app);
  await app.screenshot(DIR + "01-board.png");
  await app.press("id:header-menu-button");
  await app.waitUntil(() => app.accessibility("id:sidebar-board")?.label === "Board · 4 need you", { timeout: 20_000 });
  await app.wait(800);
  await app.screenshot(DIR + "02-drawer.png");
});

test("phone: the item sheet", async () => {
  using app = await open(ENTRY, at({ kind: "board", item: "northwind/aurora#691" }));
  await app.waitFor("id:board-item-sheet", { timeout: 30_000 });
  await settle(app);
  await app.screenshot(DIR + "03-item-sheet.png");
});

test("phone: the item menu is a sheet, and Start session opens the session with the prompt", async () => {
  using app = await open(ENTRY, at({ kind: "board", item: REF }));
  await app.waitFor("id:board-item-more", { timeout: 30_000 });
  await settle(app);
  await app.press("id:board-item-more");
  await app.waitFor("id:board-start-here", { timeout: 20_000 });
  await app.wait(800);
  await app.screenshot(DIR + "04-item-menu-sheet.png");
  await app.press("id:board-start-here");
  await app.waitFor("id:route-session", { timeout: 20_000 });
  await app.wait(1200);
  await app.screenshot(DIR + "05-session-after-start.png");
});