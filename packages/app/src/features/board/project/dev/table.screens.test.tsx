// Frames of the Project view's Table over the fake Board source, drawn headless in Chrome (07 hovered row, 08 a pull request's menu):
//   nsh test --target web src/features/board/project/dev/table.screens.test.tsx
// Saved to artifacts/board-table/.
import { type App, open, test } from "nsh/test";

const ENTRY = "../../dev/Entry.tsx";
const PROJECT = JSON.stringify({ kind: "board" });
let drawn = true;

function storage(prefs: object = { projectLayout: "table" }) {
  return { "@hoorse:app/last-route": PROJECT, "@hoorse:dev/board": JSON.stringify({}), "@hoorse:board": JSON.stringify(prefs) };
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-table/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

const MAC = { platform: "macos" as const, height: 900, colorScheme: "dark" as const };
const PHONE = { width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, colorScheme: "dark" as const };
const ROW = "id:table-row-northwind/aurora#691";

test("00 Mac 1200: the Board layout with the layout switch at the end of the toolbar", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1200, storage: storage({}) });
  await app.waitFor("id:project-card-northwind/aurora#691", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "00-mac-1200-board-layout");
});

test("01 Mac 1440: the Table, Team", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1440, storage: storage() });
  await app.waitFor(ROW, { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "01-mac-1440-table-team");
});

test("02 Mac 1440: Done unfolded", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1440, storage: storage() });
  await app.waitFor("id:table-group-done", { timeout: 20_000 });
  await app.press("id:table-group-to-do");
  await app.press("id:table-group-in-progress");
  await app.press("id:table-group-done");
  await app.waitFor("id:table-more-done");
  await app.wait(400);
  await shot(app, "02-mac-1440-table-done-unfolded");
});

test("03 Mac 1440: the Table, Mine", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1440, storage: storage({ projectLayout: "table", mineOnly: true }) });
  await app.waitFor(ROW, { timeout: 20_000 });
  await app.waitFor("id:table-row-northwind/aurora#640", { state: "gone" });
  await app.wait(400);
  await shot(app, "03-mac-1440-table-mine");
});

test("04 Mac 1000: the table scrolls sideways", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1000, storage: storage() });
  await app.waitFor(ROW, { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "04-mac-1000-table");
});

test("05 Mac 900: the table scrolls sideways", async () => {
  using app = await open(ENTRY, { ...MAC, width: 900, storage: storage() });
  await app.waitFor(ROW, { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "05-mac-900-table");
});

test("06 phone 390: the saved Table layout falls back to chips, with no switch", async () => {
  using app = await open(ENTRY, { ...PHONE, storage: storage() });
  await app.waitFor("id:project-chip-code-review", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:project-chip-code-review");
  await app.waitFor("id:project-card-northwind/aurora#691");
  await app.wait(400);
  await shot(app, "06-phone-390-chips");
});

test("07 Mac 1440: a row under the pointer takes the Work card's link-row fill", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1440, storage: storage() });
  await app.waitFor(ROW, { timeout: 20_000 });
  await app.hover("id:table-row-northwind/aurora#640");
  await app.wait(200);
  await shot(app, "07-mac-1440-table-hover");
});

test("08 Mac 1440: a right click on an issue's pull request opens the item menu", async () => {
  using app = await open(ENTRY, { ...MAC, width: 1440, storage: storage() });
  await app.waitFor(ROW, { timeout: 20_000 });
  await app.rightClick("id:table-pull-northwind/aurora#692");
  await app.waitFor("id:board-start-in");
  await app.wait(400);
  await shot(app, "08-mac-1440-table-pull-menu");
});
