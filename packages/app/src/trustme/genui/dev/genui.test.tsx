// GenUI renderer over the fixture host: the lazy slot, the 33 components, charts, checklist ticks (round trip,
// refusal, broadcast), decisions, forms, spec replay and widget cards. Frames: genui.screens.test.tsx.
import { type App, expect, open, test } from "nsh/test";
import { EGGS_KEY, MILK_KEY } from "./scenarios";

const SCENARIO_KEY = "@hoorse:dev/genui-scenario";
const TICKS_KEY = "@hoorse:dev/genui-ticks";
const PROMPTS_KEY = "@hoorse:dev/genui-prompts";

async function start(scenario: string, selector: string): Promise<App> {
  const app = await open("./Entry.tsx", { platform: "ios", storage: { [SCENARIO_KEY]: scenario }, colorScheme: "dark" });
  await app.waitFor(selector, { timeout: 20_000 });
  return app;
}

const checked = (app: App, selector: string): boolean => app.accessibility(selector)?.checked === "true";
const read = (app: App, key: string): unknown[] => JSON.parse(app.storage()[key] ?? "[]");

test("every catalog component draws", async () => {
  using app = await start("all", "id:genui-spec-p_all");
  const ids = [
    "genui-table", "genui-chart", "genui-btn-yes", "genui-btn-no", "genui-check-milk", "genui-checkgroup-group-charger",
    "genui-input-name", "genui-date-date", "genui-select-team", "genui-slider-level", "genui-radio-mode-walk",
    "genui-tab-tabs-0", "genui-form-form", "genui-card-card",
  ];
  for (const id of ids) expect([id, app.count(`id:${id}`) > 0]).toEqual([id, true]);
  const text = app.texts().join("\n");
  for (const word of ["Trip plan", "Two days in Lisbon.", "Updated today", "Budget", "Draft", "Heads up", "Passport", "Castle and tram."])
    expect([word, text.includes(word)]).toEqual([word, true]);
});

test("charts draw each variant", async () => {
  using app = await start("charts", "id:genui-spec-p_charts");
  expect(app.count("id:genui-chart")).toBe(6);
  for (const variant of ["bar", "line", "area", "sparkline", "pie"])
    expect([variant, app.count(`id:genui-chart-marks-${variant}`) > 0]).toEqual([variant, true]);
});

test("a checklist tick shows at once, is saved through the plugin RPC and follows a broadcast", async () => {
  using app = await start("checklist", "id:genui-spec-p_check");
  expect(checked(app, "id:genui-check-milk")).toBe(false);
  await app.press("id:genui-check-milk");
  await app.waitUntil(() => checked(app, "id:genui-check-milk"));
  await app.waitUntil(() => read(app, TICKS_KEY).length === 1);
  expect(read(app, TICKS_KEY)[0]).toMatchObject({ partId: "p_check", key: MILK_KEY, checked: true });
  await app.press("id:genui-checkgroup-group-eggs");
  await app.waitUntil(() => read(app, TICKS_KEY).length === 2);
  expect(read(app, TICKS_KEY)[1]).toMatchObject({ partId: "p_check", key: EGGS_KEY, checked: true });
  // Another viewer unticks it: the daemon's trustme.genui.ticked broadcast.
  await app.host.send("ticked", { partId: "p_check", key: MILK_KEY, checked: false });
  await app.waitUntil(() => !checked(app, "id:genui-check-milk"));
});

test("ticks saved on the message show checked", async () => {
  using app = await start("ticked", "id:genui-spec-p_check");
  expect(checked(app, "id:genui-check-milk")).toBe(true);
  expect(checked(app, "id:genui-checkgroup-group-eggs")).toBe(true);
  expect(checked(app, "id:genui-checkgroup-group-bread")).toBe(false);
});

test("a refused tick rolls back and says so", async () => {
  using app = await start("refuse", "id:genui-spec-p_check");
  await app.press("id:genui-check-milk");
  await app.waitFor("text:Could not save that tick.", { timeout: 10_000 });
  await app.waitUntil(() => !checked(app, "id:genui-check-milk"));
});

test("the first decision wins and the second is ignored", async () => {
  using app = await start("decision", "id:genui-spec-p_decide");
  await app.press("id:genui-btn-yes");
  await app.waitFor("id:genui-winner-p_decide");
  expect(app.texts().join("\n")).toContain("Chosen: Yes");
  expect(read(app, PROMPTS_KEY)).toEqual(["yes please"]);
  expect(app.enabled("id:genui-btn-no")).toBe(false);
  await app.press("id:genui-btn-no").catch(() => {});
  expect(read(app, PROMPTS_KEY)).toEqual(["yes please"]);
});

test("a form with a submit action sends it", async () => {
  using app = await start("form", "id:genui-spec-p_form");
  await app.type("id:genui-input-name", "Alex");
  await app.press("id:genui-btn-send");
  await app.waitUntil(() => read(app, PROMPTS_KEY).length === 1);
  expect(read(app, PROMPTS_KEY)).toEqual(["Submitted"]);
});

test("a spec replays its earlier patches and a failed call shows a note", async () => {
  using app = await start("replay", "id:genui-spec-p_v1");
  await app.waitFor("id:genui-spec-p_v2");
  const text = app.texts().join("\n");
  expect(text).toContain("Plan v1");
  expect(text).toContain("Plan v2");
  expect(app.count("id:genui-spec-note-p_bad")).toBe(1);
});

test("widgets: the latest of a title shows, a failed edit says so", async () => {
  using app = await start("widgets", "id:genui-widget-w_new");
  expect(app.count("id:genui-widget-note-w_miss")).toBe(1);
  expect(app.texts().join("\n")).toContain("Totals could not be updated.");
  // The edit is the widget of its title (the first call is replaced), and the later of two "Same" widgets shows.
  for (const [id, shown] of [["w_calc", 0], ["w_edit", 1], ["w_old", 0], ["w_new", 1], ["w_miss", 1]] as const)
    expect([id, app.count("id:genui-widget-" + id)]).toEqual([id, shown]);
  expect(app.count("id:genui-widget-page-w_edit")).toBe(1);
  expect(app.count("id:genui-widget-page-w_miss")).toBe(0);
});
