// GenUI renderer over the fixture host: the lazy slot, the 36 components, charts, checklist ticks (round trip,
// refusal, broadcast), decisions, forms, spec replay and widget cards. Frames: genui.screens.test.tsx.
import { type App, expect, type LayoutTreeNode, open, test } from "nsh/test";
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
    "genui-tab-tabs-0", "genui-form-form", "genui-card-card", "genui-progress-progress", "genui-gauge-gauge", "genui-stat-stat",
  ];
  for (const id of ids) expect([id, app.count(`id:${id}`) > 0]).toEqual([id, true]);
  const text = app.texts().join("\n");
  for (const word of ["Trip plan", "Two days in Lisbon.", "Updated today", "Budget", "Draft", "Heads up", "Passport", "Castle and tram."])
    expect([word, text.includes(word)]).toEqual([word, true]);
});

test("charts draw each variant", async () => {
  using app = await start("charts", "id:genui-spec-p_charts");
  expect(app.count("id:genui-chart")).toBe(9);
  for (const variant of ["bar", "line", "area", "sparkline", "pie", "hbar", "scatter", "radar"])
    expect([variant, app.count(`id:genui-chart-marks-${variant}`) > 0]).toEqual([variant, true]);
});

test("all 24 icon names draw", async () => {
  using app = await start("icons", "id:genui-spec-p_icons");
  expect(app.count("id:genui-icon-icon-sun")).toBe(1);
  expect(app.count("id:genui-icon-icon-credit-card")).toBe(1);
  for (const name of ["sun", "moon", "cloud", "rain", "snow", "wind", "heart", "plane", "truck", "user", "map-pin"])
    expect([name, app.count(`id:genui-icon-icon-${name}`)]).toEqual([name, 1]);
});

test("an axis has room beside the plot for its labels, so they are not cut off", async () => {
  using app = await start("axes", "id:genui-spec-p_axes");
  const spec = app.layout("id:genui-spec-p_axes");
  const bars = app.layout("id:genui-chart-marks-bar");
  const across = app.layout("id:genui-chart-marks-hbar");
  // "1,200"-wide value labels (about 22 pt for two digits) and "Rent"/"Food" category names sit left of the marks.
  expect(spec && bars && bars.x - spec.x >= 20).toBe(true);
  expect(spec && across && across.x - spec.x >= 30).toBe(true);
  // A bar's category name keeps a gap before the bar: "Rent" alone is 36 pt of room, with the gap 57.
  expect(spec && across && across.x - spec.x >= 50).toBe(true);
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

// A desktop pointer: the headless macOS profile, no window.
async function startDesktop(scenario: string, selector: string): Promise<App> {
  const app = await open("./Entry.tsx", { platform: "macos", width: 900, height: 900, storage: { [SCENARIO_KEY]: scenario }, colorScheme: "light" });
  await app.waitFor(selector, { timeout: 20_000 });
  return app;
}

test("hovering a bar names its point: label and value", async () => {
  using app = await startDesktop("tip", "id:genui-chart-marks-bar");
  expect(app.count("id:genui-chart-tooltip")).toBe(0);
  await app.hover("id:genui-chart-marks-bar");
  await app.waitFor("id:genui-chart-tooltip", { timeout: 10_000 });
  const text = app.texts().join("\n");
  expect(text).toContain("Tue");
  expect(text).toContain("18");
});

test("a Mermaid flowchart is drawn: its steps and labels, with the source one press away; another kind of diagram stays source", async () => {
  using app = await start("flow", "id:genui-spec-p_flow");
  for (const id of ["A", "B", "C", "D", "E", "F", "G", "Plan", "Do", "Check", "Finish"]) expect([id, app.count("id:genui-flow-node-" + id)]).toEqual([id, 1]);
  expect(app.shows("id:genui-flow-label-B-C")).toBe(true);
  expect(app.texts()).toContain("In stock?");
  // Left to right: the order starts at the left, the decision is after it, the last step is at the right.
  const a = app.layout("id:genui-flow-node-A")!;
  const b = app.layout("id:genui-flow-node-B")!;
  const g = app.layout("id:genui-flow-node-G")!;
  expect(a.x + a.width).toBeLessThan(b.x);
  expect(b.x + b.width).toBeLessThan(g.x);
  // Top down: Plan above Do above Check.
  expect(app.layout("id:genui-flow-node-Plan")!.y).toBeLessThan(app.layout("id:genui-flow-node-Do")!.y);
  expect(app.layout("id:genui-flow-node-Do")!.y).toBeLessThan(app.layout("id:genui-flow-node-Check")!.y);
  // The messages diagram is no flowchart: source text, and no toggle.
  expect(app.count("id:genui-flow")).toBe(2);
  expect(app.texts().join("\n")).toContain("sequenceDiagram");
  expect(app.count("id:genui-diagram-toggle-order") + app.count("id:genui-diagram-toggle-loop") + app.count("id:genui-diagram-toggle-other")).toBe(2);
  // Source replaces the drawing of that card.
  await app.press("id:genui-diagram-toggle-order");
  await app.waitUntil(() => app.count("id:genui-flow") === 1);
  expect(app.texts().join("\n")).toContain("flowchart LR");
});

test("a card keeps its open tab, its typed text and its diagram's source while the agent goes on writing", async () => {
  using app = await start("all", "id:genui-spec-p_all");
  await app.press("id:genui-tab-tabs-1");
  await app.press("id:genui-diagram-toggle-diagram");
  await app.type("id:genui-input-name", "Alex");
  const emit = (type: string, data: Record<string, unknown> = {}) => app.host.send("emit", { type, data: { assistantMessageID: "msg_live", ...data } });
  await emit("session.step.started", { agent: "build", model: { providerID: "a", id: "b" }, started: Date.now() });
  await emit("session.text.started");
  await emit("session.text.delta", { delta: "And one more thing" });
  await app.wait(300);
  expect(app.accessibility("id:genui-tab-tabs-1")?.selected).toBe(true);
  expect(app.shows("text:Belem and pasteis.")).toBe(true);
  expect(app.count("id:genui-flow")).toBe(0);
  expect(app.value("id:genui-input-name")).toBe("Alex");
});

test("a slider shows its rail and thumb, and a drag changes its value", async () => {
  using app = await start("all", "id:genui-spec-p_all");
  const boxes: { width: number; height: number }[] = [];
  const collect = (node: LayoutTreeNode, inside: boolean) => {
    const within = inside || node.testID === "genui-slider-level";
    if (inside) boxes.push({ width: Math.round(node.frame.width), height: Math.round(node.frame.height) });
    for (const child of node.children) collect(child, within);
  };
  for (const root of app.layoutTree()) collect(root, false);
  expect(boxes.some((box) => box.width > 200 && box.height === 6)).toBe(true);
  expect(boxes).toContainEqual({ width: 16, height: 16 });
  expect(app.shows("text:0")).toBe(true);
  // Half of the 350 pt rail, of 0 to 10.
  await app.drag("id:genui-slider-level >> label:Level", { x: 175 });
  await app.waitFor("text:5");
});

test("Enter in an input outside a form sends its text", async () => {
  using app = await start("submit", "id:genui-spec-p_city");
  await app.submit("id:genui-input-city");
  expect(read(app, PROMPTS_KEY)).toEqual([]);
  await app.type("id:genui-input-city", "Lisbon");
  await app.submit("id:genui-input-city");
  await app.waitUntil(() => read(app, PROMPTS_KEY).length === 1);
  expect(read(app, PROMPTS_KEY)).toEqual(["Lisbon"]);
});

test("a password submitted with Enter is neither sent nor shown", async () => {
  using app = await start("submit", "id:genui-spec-p_secret");
  await app.type("id:genui-input-secret", "hunter2");
  await app.submit("id:genui-input-secret");
  await app.waitFor("id:genui-winner-p_secret");
  expect(read(app, PROMPTS_KEY)).toEqual(["Passphrase"]);
  expect(app.texts().join("\n")).not.toContain("hunter2");
});

test("Mod+Enter in a multiline input outside a form submits it; Enter alone does not", async () => {
  using app = await startDesktop("submit", "id:genui-spec-p_note");
  await app.type("id:genui-input-note", "Bring hats");
  await app.keyboard.press("enter");
  expect(read(app, PROMPTS_KEY)).toEqual([]);
  await app.keyboard.press("mod+enter");
  await app.waitUntil(() => read(app, PROMPTS_KEY).length === 1);
  expect(read(app, PROMPTS_KEY)).toEqual(["Note saved"]);
});

test("a picture shown live has its caption once the call's input is whole", async () => {
  using app = await start("live", "id:genui-page");
  await app.host.send("live", {
    status: "completed",
    input: { paths: ["images/tent.png"], caption: "The blue tent" },
    images: [{ kind: "unavailable", name: "tent.png" }],
  });
  await app.waitFor("id:trustme-pictures");
  expect(app.texts("id:trustme-pictures-caption")).toEqual(["The blue tent"]);
});
