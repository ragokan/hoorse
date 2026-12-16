// The Add project flow's result list across a query change (AddProjectFlow.tsx). The rows of the query before stay in
// the list until the new set lands: the list is never handed an empty `each` between two result sets, and its height
// never falls to 0 in between. Sampled frame by frame on a manual clock (the 250 ms debounce and the host's answer run
// on it), from the set of "" (the host's projects) to the set of "harb" (harbor-api).
//   nsh test src/features/add-project/dev/add-project-results.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const HOME = "/Users/demo";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, clock: {} };
const pathRow = (path: string) => `id:add-project-flow-path-${encodeURIComponent(path)}`;
const ROW_ICON = "id:add-project-flow-row-icon";
const RESULTS = "id:add-project-flow-results";
const AURORA = `${HOME}/code/aurora`;
const HARBOR = `${HOME}/code/harbor-api`;

test("a query change keeps the rows it replaces until the new rows land: the list is never empty and never 0 high between them", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:open-project-submit");
  await app.wait(50);
  await app.press("id:open-project-submit");
  await app.waitFor("id:add-project-flow-page-method");
  await app.press("id:add-project-flow-method-directory-search");
  await app.waitFor("id:add-project-flow-page-directory-search");
  await app.waitFor(pathRow(AURORA));
  // Set A is on screen. Each sample: the list's height, its rows, and whether the loading line shows.
  const samples: Array<{ height: number; rows: number; loading: boolean }> = [];
  const sample = () => samples.push({ height: app.layout(RESULTS)?.height ?? -1, rows: app.count(ROW_ICON), loading: app.shows("id:add-project-flow-loading") });
  sample();
  await app.type("id:add-project-flow-input", "harb");
  for (let step = 0; step < 300 && !app.shows(pathRow(HARBOR)); step++) {
    sample();
    await app.clock!.runFor(10);
  }
  sample();
  expect(app.shows(pathRow(HARBOR))).toBe(true);
  // The query changed while set A was shown: the loading line showed before set B landed.
  const from = samples.findIndex((s) => s.rows > 0);
  expect(samples.slice(from).some((s) => s.loading)).toBe(true);
  // From set A on, every frame had rows and a height: none was an empty list.
  const empty = samples.slice(from).filter((s) => s.rows === 0 || s.height <= 0);
  expect(empty.length).toBe(0);
  app.dispose();
});
