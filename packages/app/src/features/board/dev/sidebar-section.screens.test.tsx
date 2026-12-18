// Frames of the Board's sidebar section over the fake Board source, drawn headless in Chrome:
//   nsh test --target web src/features/board/dev/sidebar-section.screens.test.tsx
// Saved to artifacts/board-sidebar/.
import { type App, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const HISTORY = JSON.stringify({ kind: "history" });
let drawn = true;

function storage(route: string, options: object = {}, extra: Record<string, string> = {}) {
  return { "@hoorse:app/last-route": route, "@hoorse:dev/board": JSON.stringify(options), ...extra };
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-sidebar/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

const MAC = { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const };
// No `platform` on the web target: the compact layout follows the width.
const PHONE = { width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, colorScheme: "dark" as const };
const OFF = { "@hoorse:board": JSON.stringify({ sidebarSection: false }) };

test("01 Mac: the sidebar with the section", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(HISTORY) });
  await app.waitFor("id:sidebar-board-section", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "01-mac-with-section");
});

test("02 Mac: the sidebar without it", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(HISTORY, {}, OFF) });
  await app.waitFor("id:sidebar-board-count", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "02-mac-without-section");
});

test("03 Mac: the header's menu", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(HISTORY) });
  await app.waitFor("id:sidebar-board-section", { timeout: 20_000 });
  await app.rightClick("id:sidebar-board-section-header");
  await app.waitFor("id:sidebar-board-hide");
  await app.wait(400);
  await shot(app, "03-mac-hide-menu");
});

test("04 Mac: a row hovered", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(HISTORY) });
  await app.waitFor("id:sidebar-board-row-northwind/aurora#702", { timeout: 20_000 });
  await app.hover("id:sidebar-board-row-northwind/aurora#702");
  await app.wait(400);
  await shot(app, "04-mac-row-hover");
});

test("05 Mac: a row opened, marked in the sidebar, next to My work", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(HISTORY) });
  await app.waitFor("id:sidebar-board-row-northwind/aurora#702", { timeout: 20_000 });
  await app.press("id:sidebar-board-row-northwind/aurora#702");
  await app.waitFor("id:board-item-slot", { timeout: 20_000 });
  await app.wait(600);
  await shot(app, "05-mac-row-opened");
});

test("06 Mac: two need you, no summary part for more", async () => {
  const sources = { mine: { assigned: true, authored: false, reviews: true } };
  using app = await open(ENTRY, { ...MAC, storage: storage(HISTORY, { sources }) });
  await app.waitFor("id:sidebar-board-section", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "06-mac-two-need-you");
});

test("07 Mac: Sources, This device", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage(JSON.stringify({ kind: "board" })) });
  await app.waitFor("id:board-sources-button", { timeout: 20_000 });
  await app.press("id:board-sources-button");
  await app.waitFor("id:sources-sidebar-section", { timeout: 20_000 });
  await app.scroll("id:sources-body", 600);
  await app.wait(500);
  await shot(app, "07-mac-sources-this-device");
});

test("08 Phone: the drawer with the section", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(HISTORY) });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  if (!app.shows("id:sidebar-board-section")) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-board-section", { timeout: 20_000 });
  await app.wait(600);
  await shot(app, "08-phone-drawer");
});

test("09 Phone: the drawer without it", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(HISTORY, {}, OFF) });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  if (!app.shows("id:sidebar-board-count")) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-board-count", { timeout: 20_000 });
  await app.wait(600);
  await shot(app, "09-phone-drawer-without");
});

test("10 Phone: the header's menu, a sheet", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(HISTORY) });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  if (!app.shows("id:sidebar-board-section")) await app.press("id:header-menu-button");
  await app.waitFor("id:sidebar-board-section", { timeout: 20_000 });
  // The web target has no touch long press: a secondary click opens the same context menu, as a sheet at this width.
  await app.rightClick("id:sidebar-board-section-header");
  await app.waitFor("id:sidebar-board-hide", { timeout: 20_000 });
  await app.wait(600);
  await shot(app, "10-phone-hide-menu");
});

test("11 Phone: Sources, This device", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage(JSON.stringify({ kind: "board" })) });
  await app.waitFor("id:board-sources-button", { timeout: 20_000 });
  await app.press("id:board-sources-button");
  await app.waitFor("id:sources-sidebar-section", { timeout: 20_000 });
  await app.scroll("id:sources-body", 600);
  await app.wait(600);
  await shot(app, "11-phone-sources-this-device");
});
