// Frames of the pull request pipeline (mockup screen 06) over the Board fixture, drawn headless in Chrome:
//   nsh test --target macos src/features/board/pulls/dev/pulls.screens.test.tsx   (or --target web where Chrome is)
// Saved to artifacts/board-pulls/.
import { type App, open, test } from "nsh/test";

const BOARD = "../../dev/Entry.tsx";
const SOURCES = "../../sources/dev/Entry.tsx";
const PULLS = JSON.stringify({ kind: "board", view: "pulls" });
let drawn = true;

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-pulls/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

const MAC = { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const };
// The compact layout follows the width.
const PHONE = { platform: "macos" as const, width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, colorScheme: "dark" as const };
const board = (prefs: object = {}) => ({
  "@hoorse:app/last-route": PULLS,
  "@hoorse:dev/board": "{}",
  "@hoorse:board": JSON.stringify({ view: "pulls", startFolders: {}, ...prefs }),
});

test("01 Mac 1440: the pipeline", async () => {
  using app = await open(BOARD, { ...MAC, storage: board() });
  await app.waitFor("id:pulls-grid", { timeout: 20_000 });
  await app.waitFor("id:pulls-card-northwind/aurora#702");
  await app.wait(400);
  await shot(app, "01-mac-1440-pipeline");
});

test("02 Mac 1440: a cell opened in place", async () => {
  using app = await open(BOARD, { ...MAC, storage: board() });
  await app.waitFor("id:pulls-more-northwind/aurora-review", { timeout: 20_000 });
  await app.press("id:pulls-more-northwind/aurora-review");
  await app.waitFor("id:pulls-card-northwind/aurora#557");
  await app.wait(400);
  await shot(app, "02-mac-1440-cell-open");
});

test("03 Mac 1000: the grid scrolls sideways", async () => {
  using app = await open(BOARD, { ...MAC, width: 1000, storage: board() });
  await app.waitFor("id:pulls-grid", { timeout: 20_000 });
  await app.waitFor("id:pulls-card-northwind/aurora#702");
  await app.wait(400);
  await shot(app, "03-mac-1000-pipeline");
});

test("04 Mac 1440: Review requested", async () => {
  using app = await open(BOARD, { ...MAC, storage: board({ pullsFilter: "requested" }) });
  await app.waitFor("id:pulls-card-northwind/aurora#687", { timeout: 20_000 });
  await app.wait(400);
  await shot(app, "04-mac-1440-review-requested");
});

test("05 phone 390: chips on Review", async () => {
  using app = await open(BOARD, { ...PHONE, storage: board() });
  await app.waitFor("id:pulls-chips", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 });
  await app.press("id:pulls-chip-review");
  await app.waitFor("id:pulls-phone-repo-northwind/harbor-api");
  await app.wait(400);
  await shot(app, "05-phone-390-review");
});

test("06 Sources: the Repositories group", async () => {
  using app = await open(SOURCES, {
    platform: "macos",
    width: 1280,
    height: 1000,
    colorScheme: "dark",
    storage: { "@hoorse:dev/board-sources": JSON.stringify({ sources: { project: "northwind/projects/1" } }) },
  });
  await app.waitFor("id:sources-repo-northwind/aurora", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("all open PRs · 13 open"));
  await app.wait(400);
  await shot(app, "06-mac-sources-repositories");
});

test("07 phone 390: Sources, the Repositories group", async () => {
  using app = await open(SOURCES, {
    ...PHONE,
    height: 1400,
    storage: { "@hoorse:dev/board-sources": JSON.stringify({ sources: { project: "northwind/projects/1" } }) },
  });
  await app.waitFor("id:sources-repo-northwind/aurora", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("all open PRs · 13 open"));
  await app.wait(400);
  await shot(app, "07-phone-sources-repositories");
});