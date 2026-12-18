// Frames of the Board's people over the fake Board source, drawn headless in Chrome:
//   nsh test --target web src/features/board/avatar.screens.test.tsx
// Saved to artifacts/board-avatars/. Run once before and once after a change to the avatars, and compare.
import { type App, open, test } from "nsh/test";

const ENTRY = "./dev/Entry.tsx";
let drawn = true;

function storage(route: object, options: object = {}) {
  return { "@hoorse:app/last-route": JSON.stringify(route), "@hoorse:dev/board": JSON.stringify(options) };
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-avatars/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

const MAC = { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const };
// No `platform` on the web target: the compact layout follows the width.
const PHONE = { width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, colorScheme: "dark" as const };

async function ready(app: App, id: string) {
  await app.waitFor(id, { timeout: 20_000 });
  // Avatars come in a read behind the first paint.
  await app.wait(800);
}

test("01 Mac: My work, a reviewer on a row", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage({ kind: "board" }) });
  await ready(app, "id:board-today");
  await shot(app, "01-mac-my-work");
});

test("02 Mac: Project cards, assignees", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage({ kind: "board", view: "project" }) });
  await ready(app, "id:project-card-northwind/aurora#691");
  await shot(app, "02-mac-project");
});

test("03 Mac: the item page, authors of the comments", async () => {
  using app = await open(ENTRY, { ...MAC, storage: storage({ kind: "board", item: "northwind/aurora#691" }) });
  await ready(app, "id:board-item-comments");
  await shot(app, "03-mac-item");
});

test("04 Phone: My work", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage({ kind: "board" }) });
  await ready(app, "id:board-mine-list");
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await shot(app, "04-phone-my-work");
});

test("05 Phone: Project, the Code Review column", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage({ kind: "board", view: "project" }) });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.waitFor("id:project-chip-code-review", { timeout: 20_000 });
  await app.press("id:project-chip-code-review");
  await ready(app, "id:project-card-northwind/aurora#691");
  await shot(app, "05-phone-project");
});

test("06 Phone: the item sheet", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage({ kind: "board", item: "northwind/aurora#691" }) });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await ready(app, "id:board-item-comments");
  // The sheet opens over the checks; the authors are in the comments below.
  await app.scroll("id:board-item-sheet-content", 700);
  await app.wait(400);
  await shot(app, "06-phone-item");
});
