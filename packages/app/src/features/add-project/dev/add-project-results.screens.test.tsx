// The Add project result list after a query change, as a real window draws it: once the new set lands, the list shows
// the same pixels as a flow opened straight on that query. Saved to artifacts/add-project-results-*.png.
//   nsh test --target web src/features/add-project/dev/add-project-results.screens.test.tsx
// A headless run draws nothing (the screenshot rejects), so this file runs on a real platform only.
import { type App, expect, open, test } from "nsh/test";
import { type Pixels, readPng } from "../../timeline/dev/png";

const ENTRY = "./Entry.tsx";
const HOME = "/Users/demo";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const pathRow = (path: string) => `id:add-project-flow-path-${encodeURIComponent(path)}`;
const HARBOR = `${HOME}/code/harbor-api`;
type Box = { x: number; y: number; width: number; height: number };

/** The bounding box, in points, of the pixels in `area` where two screenshots of the window differ (null: none). */
function diffIn(a: Pixels, b: Pixels, points: number, area: Box): Box | null {
  const scale = a.width / points;
  const [x0, y0] = [Math.floor(area.x * scale), Math.floor(area.y * scale)];
  const [x1, y1] = [Math.ceil((area.x + area.width) * scale), Math.ceil((area.y + area.height) * scale)];
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * a.width + x) * a.channels;
      const j = (y * b.width + x) * b.channels;
      if (a.data[i] === b.data[j] && a.data[i + 1] === b.data[j + 1] && a.data[i + 2] === b.data[j + 2]) continue;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
  }
  if (right < 0) return null;
  return { x: left / scale, y: top / scale, width: (right - left + 1) / scale, height: (bottom - top + 1) / scale };
}

/** The flow on the directory search page; `query` typed and answered (its loading line gone). */
async function search(app: App, query: string) {
  await app.type("id:add-project-flow-input", query);
  await app.waitUntil(() => app.shows(pathRow(HARBOR)) && !app.shows("id:add-project-flow-loading"));
}

async function openSearch(storage: Record<string, string> = {}) {
  const app = await open(ENTRY, { ...WINDOW, storage });
  await app.waitFor("id:open-project-submit");
  await app.wait(50);
  await app.press("id:open-project-submit");
  await app.waitFor("id:add-project-flow-page-method");
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  return app;
}

test("after a query change the results draw the same pixels as a flow opened on that query", async () => {
  const app = await openSearch();
  await app.waitFor(pathRow(`${HOME}/code/aurora`));
  await app.screenshot("artifacts/add-project-results-a.png");
  await search(app, "harb");
  const changed = await app.screenshot("artifacts/add-project-results-b.png");
  const results = app.layout("id:add-project-flow-results")!;
  app.dispose();

  const fresh = await openSearch();
  await search(fresh, "harb");
  const direct = await fresh.screenshot("artifacts/add-project-results-b-direct.png");
  fresh.dispose();
  expect(diffIn(readPng(changed), readPng(direct), WINDOW.width, results)).toBeNull();
});
