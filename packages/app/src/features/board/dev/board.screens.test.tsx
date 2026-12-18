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

test("01 Mac: the Board, an issue's pull requests in its card, and the Board row", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(BOARD) });
  await app.waitFor("id:project-card-pull-northwind/aurora#692", { timeout: 20_000 });
  await app.waitUntil(() => app.accessibility("id:sidebar-board")?.label === "Board · 4 need you", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "01-mac-board");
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

test("04 Mac: a 900 pt window's header", async () => {
  using app = await open(ENTRY, { ...MAC, width: 900, storage: storage(BOARD) });
  await app.waitFor("id:project-column-code-review", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "04-mac-narrow-header");
});

test("05 Phone: the Board", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(BOARD) });
  await app.waitFor("id:project-chip-in-progress", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.wait(400);
  await shot(app, "05-phone-board");
});

test("06 Phone: the drawer with Board", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(BOARD) });
  await app.waitFor("id:project-chip-in-progress", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:header-menu-button");
  await app.waitUntil(() => app.accessibility("id:sidebar-board")?.label === "Board · 4 need you", { timeout: 20_000 });
  await app.wait(500);
  await shot(app, "06-phone-drawer");
});

test("07 Mac: the Table, an issue's pull requests as rows under it", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(BOARD, {}, { "@hoorse:board": JSON.stringify({ projectLayout: "table" }) }) });
  await app.waitFor("id:table-pull-northwind/aurora#702", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "07-mac-table");
});

test("08 Phone: In Progress, its issues' pull requests in their cards", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(BOARD) });
  await app.waitFor("id:project-chip-in-progress", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:project-chip-in-progress");
  await app.waitFor("id:project-card-pull-northwind/aurora#692", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "08-phone-in-progress");
});