// The model picker's folds, keyboard and the Speed control (model-picker-view.ts, model-folding.ts,
// model-speed.ts), headless over the fixture Core:
//   nsh test src/features/composer/dev/model-picker.test.tsx
// Storage "@hoorse:dev/composer-catalog" = "extended" adds older Claude releases and Opus 5.5's
// Flex and Fast tiers (see Entry.tsx).
import { type App, expect, open, test } from "nsh/test";
import {
  createModelPickerState,
  type ModelPickerInput,
  type PickerModel,
  projectModelPicker,
  providerRailKey,
  resolveModelPickerKey,
  resolveModelPickerHeight,
  resolveModelPickerLayout,
} from "../logic/model-picker-view";
import {
  createPhoneModelPageState,
  type PhoneModelPageAction,
  projectPhoneModelPage,
  reducePhoneModelPage,
} from "../logic/phone-model-page-view";
import { warmUp } from "../../../testing/warm-up";
import { callLog } from "./call-log";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const EXTENDED = { ...WINDOW, storage: { "@hoorse:dev/composer-catalog": "extended" } };
const row = (id: string) => `id:model-row-anthropic-${id}`;

const { calls } = callLog();

const modelCalls = (app: App) => calls(app).filter((call) => call.method === "POST" && call.path === "/api/session/ses_fx_idle/model");
const chosen = (app: App) => (modelCalls(app).at(-1)?.body?.model as { id?: string } | undefined)?.id;

async function openPicker(app: App) {
  await app.waitFor("id:combined-model-selector");
  await app.press("id:combined-model-selector");
  await app.waitFor("id:model-picker");
}

await warmUp(ENTRY, EXTENDED);

test("older releases fold behind Older models; the heading counts what shows", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.waitFor("id:model-fold-anthropic");
  // Two-pane browse: the rail already names the open provider, so the list has no duplicate heading.
  expect(app.texts()).not.toContain("Anthropic · 3 of 6");
  const pickerHeight = app.layout("id:model-picker")?.height ?? 0;
  expect(pickerHeight).toBeLessThan(392);
  expect(app.texts()).toContain("Older models (3)");
  // The rail counts the shown models; speed tiers list under their standard model.
  for (const id of ["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]) expect(app.count(row(id))).toBe(1);
  for (const id of ["claude-opus-4-6", "claude-opus-4-1", "claude-sonnet-4-6", "claude-opus-5-5-fast"]) expect(app.count(row(id))).toBe(0);
  // The fold sits after the shown rows; opening it lists the older ones under it.
  await app.press("id:model-fold-anthropic");
  await app.waitFor(row("claude-opus-4-6"));
  expect(app.layout(row("claude-opus-4-6"))!.y > app.layout("id:model-fold-anthropic")!.y).toBe(true);
  expect(app.layout("id:model-fold-anthropic")!.y > app.layout(row("claude-sonnet-5-5"))!.y).toBe(true);
  await app.press("id:model-fold-anthropic");
  await app.waitFor(row("claude-opus-4-6"), { state: "gone" });
  app.dispose();
});

test("search finds folded models with an Older tag; a folded selection opens its fold", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.type("id:model-search-input", "opus 4.6");
  await app.waitFor(row("claude-opus-4-6"));
  expect(app.count("id:model-row-tag")).toBeGreaterThan(0);
  expect(app.texts()).toContain("Older");
  expect(app.texts()).toContain("Anthropic · claude-opus-4-6");
  await app.press(row("claude-opus-4-6"));
  await app.waitFor("id:model-picker", { state: "gone" });
  await app.waitUntil(() => chosen(app) === "claude-opus-4-6");
  await app.waitFor("text:Claude Opus 4.6");
  await openPicker(app);
  // The selected model is folded, so the fold opens to show it.
  await app.waitFor(row("claude-opus-4-6"));
  expect(app.count("id:model-fold-anthropic")).toBe(1);
  app.dispose();
});

test("arrow keys move the cursor; Enter picks; Left and Right cross the rail", async () => {
  const app = await open(ENTRY, WINDOW);
  await openPicker(app);
  await app.waitFor(row("claude-sonnet-5-5"));
  // The cursor starts on the selected model (Sonnet); Up moves to Opus above it.
  await app.keyboard.press("down");
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await app.waitFor("id:model-picker", { state: "gone" });
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5");
  await app.waitFor("text:Claude Opus 5.5");

  await openPicker(app);
  await app.waitFor(row("claude-opus-5-5"));
  // Left focuses the rail on the open provider; Down opens OpenAI; Right enters its list.
  await app.keyboard.press("left");
  await app.keyboard.press("down");
  await app.waitFor("id:model-row-openai-gpt-next");
  await app.keyboard.press("right");
  await app.keyboard.press("enter");
  await app.waitFor("id:model-picker", { state: "gone" });
  await app.waitUntil(() => chosen(app) === "gpt-next");
  app.dispose();
});

test("Enter on the fold toggles it; Escape clears the search, then closes", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.waitFor("id:model-fold-anthropic");
  // Sonnet (selected), then the fold under it.
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor(row("claude-opus-4-6"));
  expect(app.count("id:model-picker")).toBe(1);
  await app.type("id:model-search-input", "haiku");
  await app.waitUntil(() => app.count(row("claude-opus-5-5")) === 0);
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.value("id:model-search-input") === "");
  expect(app.count("id:model-picker")).toBe(1);
  await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone" });
  expect(modelCalls(app).length).toBe(0);
  app.dispose();
});

test("a search that matches no model says so, Enter picks nothing and clearing the search brings the models back", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.type("id:model-search-input", "zzzz");
  await app.waitFor('text:No models match "zzzz"');
  expect(app.count(row("claude-opus-5-5"))).toBe(0);
  await app.keyboard.press("enter");
  expect(modelCalls(app).length).toBe(0);
  expect(app.count("id:model-picker")).toBe(1);
  await app.keyboard.press("escape");
  await app.waitFor(row("claude-opus-5-5"));
  expect(app.texts()).not.toContain('No models match "zzzz"');
  app.dispose();
});

test("a narrow pane opens one settings dialog with Thinking, Speed, Mode and a Model page", async () => {
  const app = await open(ENTRY, {
    ...EXTENDED,
    storage: { ...EXTENDED.storage, "@hoorse:dev/composer-pane-width": "250" },
  });
  await app.waitFor("id:combined-model-selector");
  await app.waitFor("id:agent-thinking-selector", { state: "gone" });
  expect(app.count("id:mode-control")).toBe(0);
  await app.press("id:combined-model-selector");
  await app.waitFor("id:agent-controls-model-sheet");
  expect(app.layout("id:agent-controls-model-sheet")?.width).toBe(520);
  expect(app.layout("id:agent-controls-model-sheet")?.height).toBe(640);
  expect(app.count("id:model-search-input")).toBe(0);
  await app.press("id:session-variant:low");
  await app.waitUntil(() => (modelCalls(app).at(-1)?.body?.model as { variant?: string })?.variant === "low");
  await app.press("id:mode-option-ask");
  await app.waitUntil(() => calls(app).some((call) =>
    call.method === "PATCH" && call.path === "/api/session/ses_fx_idle" && JSON.stringify(call.body).includes('"effect":"ask"'),
  ));

  await app.press("id:agent-controls-model");
  await app.waitFor("id:agent-controls-model-browser-sheet");
  // No Agents section among the providers (the owner's request), and no Create Agent row.
  expect(app.count("id:model-picker-section-agents")).toBe(0);
  expect(app.count("id:model-profiles-empty")).toBe(0);
  expect(app.count("id:model-profile-row-reviewer")).toBe(0);
  expect(app.texts()).not.toContain("Create Agent");
  await app.waitFor("id:model-picker-section-provider-openai");
  await app.waitFor("id:model-fold-anthropic");
  expect(app.layout("id:model-search-input")!.y).toBeGreaterThan(app.layout("id:model-picker-section-provider-openai")!.y);
  await app.press("id:model-fold-anthropic");
  await app.waitFor(row("claude-opus-4-6"));
  await app.press("id:model-picker-section-provider-openai");
  await app.waitFor("id:model-row-openai-gpt-next");
  expect(app.count(row("claude-opus-4-6"))).toBe(0);
  await app.type("id:model-search-input", "opus 4.6");
  await app.waitFor(row("claude-opus-4-6"));
  await app.waitFor("text:Older");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.value("id:model-search-input") === "");
  await app.waitFor("id:model-row-openai-gpt-next");
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-controls-model-sheet");
  await app.keyboard.press("escape");
  await app.waitFor("id:agent-controls-model-sheet", { state: "gone" });

  await app.press("id:combined-model-selector");
  await app.press("id:agent-controls-model");
  await app.press(row("claude-opus-5-5"));
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5");
  await app.waitFor("id:agent-controls-model-sheet");
  await app.press("id:session-speed:claude-opus-5-5-fast");
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5-fast");
  await app.press("id:agent-settings-close");
  await app.waitFor("id:agent-controls-model-sheet", { state: "gone" });
  await app.keyboard.press("mod+e");
  await app.keyboard.press("mod+/");
  await app.waitFor("id:agent-controls-model-sheet");
  await app.keyboard.press("mod+/");
  await app.waitFor("id:agent-controls-model-sheet", { state: "gone" });
  app.dispose();
});

test("the Speed control lists a model's tiers with their price; the choice is remembered", async () => {
  const app = await open(ENTRY, EXTENDED);
  await app.waitFor("text:Claude Sonnet 5.5");
  // Sonnet has no tiers: no Speed control.
  expect(app.count("id:agent-speed-selector")).toBe(0);
  await openPicker(app);
  await app.press(row("claude-opus-5-5"));
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5");
  await app.waitFor("id:agent-speed-selector");
  expect(app.texts()).toContain("Standard");
  await app.press("id:agent-speed-selector");
  await app.waitFor("text:6× price");
  for (const text of ["Flex", "0.5× price", "1× price", "Fast"]) expect(app.texts()).toContain(text);
  // Slower first, then Standard, then faster.
  expect(app.layout("text:Flex")!.y < app.layout("text:Fast")!.y).toBe(true);
  await app.press("text:Fast");
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5-fast");
  // The model pill names the standard model; the Speed pill names the tier.
  await app.waitUntil(() => app.texts().includes("Fast") && app.texts().includes("Claude Opus 5.5"));
  expect(app.storage()["@hoorse:composer-model-speeds"]).toContain("claude-opus-5-5-fast");
  // Away to Sonnet and back to Opus: it comes back at Fast.
  await openPicker(app);
  await app.press(row("claude-sonnet-5-5"));
  await app.waitUntil(() => chosen(app) === "claude-sonnet-5-5");
  await app.waitFor("id:agent-speed-selector", { state: "gone" });
  await openPicker(app);
  await app.press(row("claude-opus-5-5"));
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5-fast");
  app.dispose();
});

const SPEEDS_KEY = "@hoorse:composer-model-speeds";

test("the speed remembered for a model comes back after a restart", async () => {
  const saved = JSON.stringify({ state: { "anthropic/claude-opus-5-5": "claude-opus-5-5-fast" }, version: 0 });
  const app = await open(ENTRY, { ...EXTENDED, storage: { ...EXTENDED.storage, [SPEEDS_KEY]: saved } });
  await app.waitFor("text:Claude Sonnet 5.5");
  await openPicker(app);
  await app.press(row("claude-opus-5-5"));
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5-fast");
  app.dispose();
});

test("an OpenDesign model's rail and row show its mark", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.waitFor("id:model-picker-rail-provider-opendesign");
  // The icon's testID names the brand it draws: OpenCode before the mapping, OpenDesign's mark after it.
  expect(app.shows("id:model-picker-rail-provider-icon-opendesign")).toBe(true);
  await app.press("id:model-picker-rail-provider-opendesign");
  await app.waitFor("id:model-row-opendesign-deepseek-v4.1-flash");
  expect(app.shows("id:model-row-provider-icon-opendesign")).toBe(true);
  app.dispose();
});

test("the AI Gateway model's rail and row show the gateway mark", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-catalog": "ai-gateway" } });
  await openPicker(app);
  await app.waitFor("id:model-picker-rail-provider-aigateway");
  // The icon's testID names the brand it draws: OpenCode before the mapping, the gateway mark after it.
  expect(app.shows("id:model-picker-rail-provider-icon-gateway")).toBe(true);
  await app.press("id:model-picker-rail-provider-aigateway");
  await app.waitFor("id:model-row-aigateway-deepseek-v4.1-flash");
  expect(app.shows("id:model-row-provider-icon-gateway")).toBe(true);
  app.dispose();
});

// The picker's projection without an app: providers, the fixture's selected model and one configured Agent.
const model = (providerID: string, id: string): PickerModel => ({
  key: `${providerID}/${id}`,
  providerID,
  modelId: id,
  label: id,
  providerLabel: providerID,
});
const PROVIDERS = [
  { id: "openai", label: "OpenAI", models: [model("openai", "gpt-next")] },
  { id: "anthropic", label: "Anthropic", models: [model("anthropic", "claude-opus-5-5"), model("anthropic", "claude-sonnet-5-5")] },
];
const input = (overrides: Partial<ModelPickerInput> = {}): ModelPickerInput => ({
  providers: PROVIDERS,
  agents: [{ id: "reviewer", name: "Reviewer" }],
  selectedKey: null,
  ...overrides,
});

// The "providers" catalog: 8 providers in the rail, none with more than 7 rows (the user's picker cut its 4th provider).
const MANY_PROVIDERS = (height: number) => ({ ...WINDOW, height, storage: { "@hoorse:dev/composer-catalog": "providers" } });
const RAIL = ["anthropic", "groq", "mistral", "openai", "opencode-go", "opendesign", "together", "xai"];
const railRow = (id: string) => `id:model-picker-rail-provider-${id}`;

test("with 8 providers the picker grows until every rail row shows whole, above its chip", async () => {
  using app = await open(ENTRY, MANY_PROVIDERS(800));
  await openPicker(app);
  const rail = app.layout("id:model-picker-rail")!;
  const whole = RAIL.map((id) => {
    const row = app.layout(railRow(id))!;
    return { id, whole: row.y >= rail.y && row.y + row.height <= rail.y + rail.height };
  });
  expect(whole).toEqual(RAIL.map((id) => ({ id, whole: true })));
  // Short names: the rail keeps its 192 and the popover its 560.
  expect(app.layout("id:model-picker-rail")!.width).toBe(192);
  const chip = app.layout("id:combined-model-selector")!;
  const picker = app.layout("id:model-picker")!;
  expect(picker.y + picker.height).toBeLessThanOrEqual(chip.y);
});

// The user's own list ("five"): AI Gateway 1, Claude Agent 3, OpenAI 2, OpenCode API 1, OpenCode Go 2, OpenDesign 2.
const FIVE = { ...WINDOW, storage: { "@hoorse:dev/composer-catalog": "five" } };
const FIVE_RAIL = ["anthropic", "aigateway", "openai", "opencode-api", "opencode-go", "opendesign"];

test("the rail sits between its floor and cap and the popover grows with it; every row of both panes shows whole", async () => {
  using app = await open(ENTRY, FIVE);
  await openPicker(app);
  await app.waitFor(railRow("aigateway"));
  await app.wait(200);
  const picker = app.layout("id:model-picker")!;
  const rail = app.layout("id:model-picker-rail")!;
  const list = app.layout("id:model-picker-list")!;
  // Sized to its content between 192 (min-w-48) and 256 (max-w-64): the user's names are all short now, so it keeps the floor (the next test widens it).
  expect(rail.width >= 192 && rail.width < 256).toBe(true);
  // The list keeps its 368; the popover grows by the rail's growth.
  expect(list.width).toBe(368);
  expect(picker.width).toBe(rail.width + 368);
  const whole = (box: { y: number; height: number }, pane: { y: number; height: number }) => box.y >= pane.y && box.y + box.height <= pane.y + pane.height;
  expect(FIVE_RAIL.filter((id) => !whole(app.layout(railRow(id))!, rail))).toEqual([]);
  expect(["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"].filter((id) => !whole(app.layout(row(id))!, list))).toEqual([]);
});

test("two mounted pickers whose provider names differ keep their own rail and popover widths", async () => {
  using app = await open("./ModelPickerPairEntry.tsx", WINDOW);
  const picker = (id: string) => app.layout(`id:${id} >> id:model-picker`)!;
  const rail = (id: string) => app.layout(`id:${id} >> id:model-picker-rail`)!;
  const list = (id: string) => app.layout(`id:${id} >> id:model-picker-list`)!;
  await app.waitFor("id:picker-wide >> id:model-picker-rail-provider-example-gateway");
  await app.wait(200);
  const shortRail = rail("picker-short");
  const wideRail = rail("picker-wide");
  // Short names keep the rail's 192; the longest name widens the other one, under the 256 cap.
  expect(shortRail.width).toBe(192);
  expect(wideRail.width > 192 && wideRail.width < 256).toBe(true);
  // Each popover is its own rail plus the list's 368, never its neighbor's measurement.
  expect(picker("picker-short").width).toBe(shortRail.width + 368);
  expect(list("picker-short").width).toBe(368);
  expect(picker("picker-wide").width).toBe(wideRail.width + 368);
  expect(list("picker-wide").width).toBe(368);
});

test("a short window caps the picker to the room above its chip: the rail scrolls, its last row in view cut through", async () => {
  // A macOS window keeps its own size whatever `open` asks (--target macos); setViewport resizes it in both forms.
  using app = await open(ENTRY, MANY_PROVIDERS(400));
  await app.setViewport(1200, 400);
  await openPicker(app);
  const chip = app.layout("id:combined-model-selector")!;
  const picker = app.layout("id:model-picker")!;
  // The popover's 8 pt margin from the window's edge, its 4 pt offset from the chip.
  expect(picker.y).toBeGreaterThanOrEqual(8);
  expect(picker.y + picker.height).toBeLessThanOrEqual(chip.y);
  const rail = app.layout("id:model-picker-rail")!;
  const bottom = rail.y + rail.height;
  const cut = RAIL.map((id) => app.layout(railRow(id))!).find((row) => row.y < bottom && row.y + row.height > bottom);
  expect(cut).toBeDefined();
  // Cut through its middle, so it reads as more below, never as the last row.
  const shown = (bottom - cut!.y) / cut!.height;
  expect(shown > 0.3 && shown < 0.7).toBe(true);
  // The keys walk the rail to its last provider, which scrolls into view.
  await app.keyboard.press("arrowleft");
  for (let step = 0; step < RAIL.length - 1; step++) await app.keyboard.press("arrowdown");
  await app.wait(200);
  const last = app.layout(railRow("xai"))!;
  expect(last.y >= rail.y && last.y + last.height <= bottom).toBe(true);
});

test("the view logic: the picker opens on the selected model's provider, else the first provider", () => {
  // The selected model sits in the second provider: it opens there.
  const selected = input({ selectedKey: "anthropic/claude-sonnet-5-5" });
  expect(createModelPickerState(selected).railKey).toBe(providerRailKey("anthropic"));
  expect(projectModelPicker(selected, createModelPickerState(selected)).pane).toMatchObject({ kind: "provider", providerID: "anthropic" });
  // So with the selection's provider alone (a speed tier's standard model can be gone).
  expect(createModelPickerState(input({ selectedProvider: "anthropic", selectedKey: null })).railKey).toBe(providerRailKey("anthropic"));
  // Nothing selected: the first provider.
  expect(createModelPickerState(input()).railKey).toBe(providerRailKey("openai"));
  expect(projectModelPicker(input(), createModelPickerState(input())).pane).toMatchObject({ kind: "provider", providerID: "openai" });
  // A selection no provider has: the first provider again.
  expect(createModelPickerState(input({ selectedKey: "gone/model" })).railKey).toBe(providerRailKey("openai"));
});

test("the view logic: the rail lists providers only, without Agents or Create Agent", () => {
  const projection = projectModelPicker(input(), createModelPickerState(input()));
  expect(projection.rail.map((item) => item.key)).toEqual([providerRailKey("openai"), providerRailKey("anthropic")]);
  expect(resolveModelPickerLayout(input())).toBe("twoPane");
  // An Agent no longer makes two panes of a single provider.
  expect(resolveModelPickerLayout(input({ providers: [PROVIDERS[1]!] }))).toBe("singlePane");
  expect(projectModelPicker(input({ providers: [PROVIDERS[1]!] }), createModelPickerState(input({ providers: [PROVIDERS[1]!] }))).rail).toEqual([]);
  // Nothing browses to an Agent: no Agents pane kind exists, so Create Agent has nothing to hang on either.
  const pane = projectModelPicker(input(), { ...createModelPickerState(input()), railKey: "agents" });
  expect(pane.railKey).toBe(providerRailKey("openai"));
  expect(pane.pane.kind).toBe("provider");
  for (const item of pane.pane.items) expect(item.kind).not.toBe("createAgent");
  // Search still lists the configured Agent.
  const search = projectModelPicker(input(), { ...createModelPickerState(input()), query: "review" });
  expect(search.pane).toMatchObject({ kind: "search", agents: [{ kind: "agent", key: "agent:reviewer" }] });
});

test("the view logic: the keyboard still crosses and walks the rail", () => {
  // `step` resolves one key and returns the next state (it throws on anything but a state change).
  const step = (state: ReturnType<typeof createModelPickerState>, key: string) => {
    const result = resolveModelPickerKey(input(), state, { key });
    if (result?.kind !== "state") throw new Error(`${key}: ${JSON.stringify(result)}`);
    return result.state;
  };
  // Left focuses the rail on the open provider; Down moves to the next one; Down again wraps; Up goes back.
  const onRail = step(createModelPickerState(input()), "ArrowLeft");
  expect(onRail).toMatchObject({ focus: "rail", railKey: providerRailKey("openai") });
  const next = step(onRail, "ArrowDown");
  expect(next).toMatchObject({ focus: "rail", railKey: providerRailKey("anthropic") });
  expect(projectModelPicker(input(), next).pane).toMatchObject({ kind: "provider", providerID: "anthropic" });
  expect(step(next, "ArrowDown")).toMatchObject({ focus: "rail", railKey: providerRailKey("openai") });
  const up = step(step(next, "ArrowDown"), "ArrowUp");
  expect(up).toMatchObject({ focus: "rail", railKey: providerRailKey("anthropic") });
  // Right enters the open provider's list on its first row; Enter there picks it.
  const inList = step(up, "ArrowRight");
  expect(inList).toMatchObject({ focus: "list", activeKey: "anthropic/claude-opus-5-5" });
  expect(resolveModelPickerKey(input(), inList, { key: "Enter" })).toEqual({ kind: "selectModel", key: "anthropic/claude-opus-5-5" });
});

test("the view logic: the phone page opens the selected model's provider and stacks providers only", () => {
  const selected = input({ selectedKey: "anthropic/claude-opus-5-5" });
  const page = projectPhoneModelPage(selected, createPhoneModelPageState(selected));
  expect(page).toMatchObject({
    kind: "browse",
    showSectionHeaders: true,
    sections: [
      { kind: "provider", providerID: "openai", expanded: false },
      { kind: "provider", providerID: "anthropic", expanded: true },
    ],
  });
  expect(projectPhoneModelPage(input(), createPhoneModelPageState(input()))).toMatchObject({
    kind: "browse",
    sections: [{ providerID: "openai", expanded: true }, { providerID: "anthropic", expanded: false }],
  });
  // Collapsing the open section leaves nothing listed; search still finds the Agent.
  const closed = projectPhoneModelPage(input(), reducePhone(input(), { kind: "toggleSection", key: providerRailKey("openai") }));
  expect(closed).toMatchObject({ kind: "browse", body: null });
  expect(projectPhoneModelPage(input(), reducePhone(input(), { kind: "query", query: "rev" }))).toMatchObject({
    kind: "search",
    agents: [{ kind: "agent", key: "agent:reviewer" }],
  });
});

function reducePhone(source: ModelPickerInput, action: PhoneModelPageAction) {
  return reducePhoneModelPage(createPhoneModelPageState(source), action);
}

/** The picker's height for providers with these model counts, as drawn (an 80 chrome and 36 rows by default). */
function sizedPicker(counts: number[], metrics: { chrome: number; row: number; room?: number } = { chrome: 80, row: 36 }) {
  const many = (n: number) => Array.from({ length: n }, (_, i) => model("p", `m${i}`));
  return resolveModelPickerHeight(
    {
      providers: counts.map((n, i) => ({ id: `p${i}`, label: `P${i}`, models: many(n).map((m) => ({ ...m, providerID: `p${i}`, key: `p${i}/${m.modelId}` })) })),
      agents: [],
      selectedKey: null,
    },
    metrics,
  );
}

test("the view logic: a two-pane picker sizes to its longer list, the rail or the largest provider, floored and capped to its room", () => {
  // Chrome (80 as drawn) + rows x 36 (as drawn) + 16, floored at 360.
  expect(sizedPicker([1, 2])).toBe(360);
  // Five rows (276 pt) fall under the floor; eight (384 pt) clear it.
  expect(sizedPicker([1, 5, 2])).toBe(360);
  expect(sizedPicker([1, 8, 2])).toBe(96 + 8 * 36);
  expect(sizedPicker([20, 1])).toBe(96 + 20 * 36);
  // The rail counts: 8 providers of 1 to 3 models are 8 rows (the user's picker sized to 3).
  expect(sizedPicker([3, 2, 2, 2, 2, 2, 1, 1])).toBe(96 + 8 * 36);
  // Larger type: its rows and chrome as drawn.
  expect(sizedPicker([3, 2, 2, 2, 2, 2, 1, 1], { chrome: 88, row: 40 })).toBe(88 + 8 * 40 + 16);
  // Capped to its room: a part row shows at the bottom of the scroll (the rail's 4 pt top, whole rows, half a row).
  const capped = sizedPicker([20, 1], { chrome: 80, row: 36, room: 400 });
  expect(capped).toBeLessThanOrEqual(400);
  expect((capped - 80 - 4) % 36).toBe(18);
  expect(sizedPicker([1, 2], { chrome: 80, row: 36, room: 600 })).toBe(360);
});

test("the view logic: a picker with three providers is at least 360 pt, however few models, and a short window still caps it", () => {
  // The user's shape: three providers (2, 3 and 2 models). Its rows make 204 pt, under the floor.
  expect(sizedPicker([2, 3, 2])).toBeGreaterThanOrEqual(360);
  expect(sizedPicker([1, 1, 1])).toBeGreaterThanOrEqual(360);
  // Nothing to list yet is the same minimum.
  expect(sizedPicker([])).toBe(360);
  // Still clamped to the room when it is smaller: 282 pt here, a part row shown at the bottom of the scroll.
  const short = sizedPicker([2, 3, 2], { chrome: 80, row: 36, room: 300 });
  expect(short).toBeLessThanOrEqual(300);
  expect(short).toBe(282);
});

test("the view logic: moving the cursor keeps the same pane and items", () => {
  const source = input();
  const state = createModelPickerState(source);
  const first = projectModelPicker(source, state);
  const activeKey = first.pane.items[0]!.key;
  const moved = projectModelPicker(source, { ...state, activeKey });
  expect(moved.pane).toBe(first.pane);
  expect(moved.rail).toBe(first.rail);
  expect(moved.activeKey).toBe(activeKey);
  // A new query rebuilds.
  const searched = projectModelPicker(source, { ...state, query: "opus" });
  expect(searched.pane).not.toBe(first.pane);
});

test("the view logic: a new input or fold override rebuilds the cached projection", () => {
  const folded = (id: string, label: string, day: number): PickerModel => ({
    ...model("anthropic", id),
    label,
    family: "claude-opus",
    released: day * 86_400_000,
  });
  const providers = [
    {
      id: "anthropic",
      label: "Anthropic",
      models: [folded("claude-opus-5-5", "Claude Opus 5.5", 200), folded("claude-opus-4-6", "Claude Opus 4.6", 100)],
    },
  ];
  const source = input({ providers });
  const state = createModelPickerState(source);
  const first = projectModelPicker(source, state);
  expect(first.pane.items.some((item) => item.key === "anthropic/claude-opus-4-6")).toBe(false);
  // A fold override rebuilds the browse pane.
  const expanded = projectModelPicker(source, { ...state, foldOverrides: { anthropic: true } });
  expect(expanded.pane).not.toBe(first.pane);
  expect(expanded.pane.items.some((item) => item.key === "anthropic/claude-opus-4-6")).toBe(true);
  const collapsed = projectModelPicker(source, { ...state, foldOverrides: { anthropic: false } });
  expect(collapsed.pane.items.some((item) => item.key === "anthropic/claude-opus-4-6")).toBe(false);
  // A new input with the same state reflects a new selection, including a folded selection opening its fold.
  const selected = input({ providers, selectedKey: "anthropic/claude-opus-4-6" });
  const selectedProjection = projectModelPicker(selected, createModelPickerState(selected));
  expect(selectedProjection.pane.items.some((item) => item.key === "anthropic/claude-opus-4-6")).toBe(true);
  // A new input with new providers rebuilds the rail and pane too.
  const added = { ...model("anthropic", "claude-opus-6-0"), label: "Claude Opus 6.0", family: "claude-opus", released: 300 * 86_400_000 };
  const updated = input({ providers: [{ ...providers[0]!, models: [...providers[0]!.models, added] }] });
  const updatedProjection = projectModelPicker(updated, state);
  expect(updatedProjection.pane).not.toBe(first.pane);
  expect(updatedProjection.pane.items.some((item) => item.key === "anthropic/claude-opus-6-0")).toBe(true);
});
