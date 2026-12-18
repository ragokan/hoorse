// Frames of the Board over the fake Board source, drawn headless in Chrome:
//   nsh test --target web src/features/board/dev/board.screens.test.tsx
// Saved to artifacts/board/.
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const BOARD = JSON.stringify({ kind: "board" });
const HISTORY = JSON.stringify({ kind: "history" });
let drawn = true;

function storage(route: string, options: object = {}, extra: Record<string, string> = {}) {
  return { "@hoorse:app/last-route": route, "@hoorse:dev/board": JSON.stringify(options), ...extra };
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

const MAC = { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const };
// No `platform` on the web target: the compact layout follows the width.
const PHONE = { width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, colorScheme: "dark" as const };

test("01 Mac: My work with the Today rail, the Board row with its count", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(BOARD) });
  await app.waitFor("id:board-today", { timeout: 20_000 });
  await app.waitFor("id:sidebar-board-count", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "01-mac-my-work");
});

test("02 Mac: the Board row hidden", async () => {
  const hidden = { "@hoorse:app-settings": JSON.stringify({ sidebarNavItems: [{ key: "board", visible: false }] }) };
  using app = await open(ENTRY, { ...MAC, storage: storage(HISTORY, {}, hidden) });
  await app.waitFor("id:sidebar-machine", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "02-mac-row-hidden");
});

test("03 Mac: an older host", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(BOARD, { outdated: true }) });
  await app.waitFor("id:board-outdated", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "03-mac-outdated");
});

test("04 Mac: 1000 pt window, no rail", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1000, storage: storage(BOARD) });
  await app.waitFor("id:board-mine-list", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "04-mac-narrow-no-rail");
});

test("05 Phone: My work list", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(BOARD) });
  await app.waitFor("id:board-mine-list", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.wait(400);
  await shot(app, "05-phone-my-work");
});

test("06 Phone: the drawer with Board and its count", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(BOARD) });
  await app.waitFor("id:board-mine-list", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-board-count", { timeout: 20_000 });
  await app.wait(500);
  await shot(app, "06-phone-drawer");
});
test("07 Mac: My work empty, the host limits the Board to an owner with none of the items", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(BOARD, { owners: ["harbor"] }) });
  await app.waitFor("id:board-mine-owners", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "07-mac-my-work-owners-empty");
});

test("08 Phone: My work empty, the host limits the Board to an owner with none of the items", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(BOARD, { owners: ["harbor"] }) });
  await app.waitFor("id:board-mine-owners", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.wait(400);
  await shot(app, "08-phone-my-work-owners-empty");
});

test("09 Mac: My work with the owners set to northwind: the same list, no line", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(BOARD, { owners: ["northwind"] }) });
  await app.waitFor("id:board-today", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "09-mac-my-work-owners-northwind");
});
