// Frames of the Board's search and filters over the fake Board source, drawn headless in Chrome:
//   nsh test --target web src/features/board/filters/dev/filters.screens.test.tsx
// Saved to artifacts/board/filters-*.png. A build without the controls draws the same four states with none of them
// open (the "before" frames).
import { type App, open, test } from "nsh/test";
import { FILTERS_DEV_KEY } from "./Entry";

const ENTRY = "./Entry.tsx";
let drawn = true;

const route = (view?: string) => JSON.stringify({ kind: "board", ...(view ? { view } : {}) });
const storage = (view?: string) => ({ "@hoorse:app/last-route": route(view), "@hoorse:dev/board": "{}", [FILTERS_DEV_KEY]: "{}" });

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board/filters-" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

const SIZES = {
  "mac-1440": { platform: "macos" as const, width: 1440, height: 900, colorScheme: "dark" as const },
  "mac-1000": { platform: "macos" as const, width: 1000, height: 900, colorScheme: "dark" as const },
  // No `platform` on the web target: the compact layout follows the width.
  phone: { width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, colorScheme: "dark" as const },
};

async function board(size: keyof typeof SIZES, view?: string) {
  const app = await open(ENTRY, { ...SIZES[size], storage: storage(view) });
  await app.waitFor(view === "project" ? "id:project-toolbar" : "id:board-mine-list", { timeout: 20_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 20_000 }).catch(() => undefined);
  await app.wait(500);
  return app;
}

const has = (app: App, id: string) => app.shows(id);
async function tap(app: App, id: string) {
  if (has(app, id)) await app.press(id);
}

for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
  test(size + ": My work, a search typed", async () => {
    using app = await board(size);
    if (has(app, "id:board-search-button")) {
      await app.press("id:board-search-button");
      await app.type("id:board-search-input", "billing");
      await app.clock?.fastForward(300);
      await app.wait(400);
    }
    await shot(app, size + "-1-my-work-search");
  });

  test(size + ": My work, the Label menu", async () => {
    using app = await board(size);
    await tap(app, "id:board-filter-label");
    await app.wait(500);
    await shot(app, size + "-2-my-work-label-menu");
  });

  test(size + ": Project, a label picked, the Assignee menu", async () => {
    using app = await board(size, "project");
    await app.waitFor("id:project-column-triage", { timeout: 20_000 }).catch(() => undefined);
    if (has(app, "id:board-filter-label")) {
      await app.press("id:board-filter-label");
      await app.press("id:board-filter-label-option-billing");
      await app.keyboard.press("escape");
      await app.wait(300);
      await app.press("id:board-filter-assignee");
    }
    await app.wait(500);
    await shot(app, size + "-3-project-assignee-menu");
  });

  test(size + ": My work, nothing matches", async () => {
    using app = await board(size);
    if (has(app, "id:board-search-button")) {
      await app.press("id:board-search-button");
      await app.type("id:board-search-input", "no such item");
      await app.waitFor("id:board-nothing-matches");
    }
    await app.wait(400);
    await shot(app, size + "-4-my-work-nothing");
  });
}
