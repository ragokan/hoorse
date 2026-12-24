// The model picker's folds, keyboard and the Speed control (model-picker-view.ts, model-folding.ts,
// model-speed.ts), headless over the fixture Core:
//   nsh test src/features/composer/dev/model-picker.test.tsx
// Storage "@hoorse:dev/composer-catalog" = "extended" adds older Claude releases and Opus 5.5's
// Flex and Fast tiers (see Entry.tsx).
import { type App, expect, open, test } from "nsh/test";
import {
  listRows,
  type ModelPickerInput,
  type ModelPickerView,
  type PickerModel,
  projectModelPicker,
  providerRailKey,
  resolveInitialRailKey,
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

// A config edit made while no view held the folder sends it no event.
test("an old model list is read again when the chat comes back to the front and when the picker opens", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:combined-model-selector");
  const reads = () => calls(app).filter((call) => call.path.endsWith("/catalog.model.list")).length;
  await app.waitUntil(() => reads() > 0);
  const first = reads();
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  // Just read: nothing to do.
  expect(reads()).toBe(first);
  await app.setLifecycle("background");
  await app.clock!.runFor(61_000);
  await app.setLifecycle("active");
  await app.waitUntil(() => reads() === first + 1);
  await app.clock!.runFor(6_000);
  await app.press("id:combined-model-selector");
  await app.waitUntil(() => reads() === first + 2);
  app.dispose();
});

test("older releases fold behind Older models; the heading counts what shows", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.waitFor("id:model-fold-anthropic");
  // The heading names the provider and counts the models it shows; speed tiers list under their standard model.
  expect(app.shows("id:model-picker-provider-anthropic")).toBe(true);
  const pickerHeight = app.layout("id:model-picker")?.height ?? 0;
  expect(app.texts()).toContain("Older models (3)");
  for (const id of ["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]) expect(app.count(row(id))).toBe(1);
  for (const id of ["claude-opus-4-6", "claude-opus-4-1", "claude-sonnet-4-6", "claude-opus-5-5-fast"]) expect(app.count(row(id))).toBe(0);
  // The fold sits after the shown rows; opening it lists the older ones under it.
  await app.press("id:model-fold-anthropic");
  await app.waitFor(row("claude-opus-4-6"));
  expect(app.layout(row("claude-opus-4-6"))!.y > app.layout("id:model-fold-anthropic")!.y).toBe(true);
  expect(app.layout("id:model-fold-anthropic")!.y > app.layout(row("claude-sonnet-5-5"))!.y).toBe(true);
  // Opening the fold does not move the picker: it keeps the height it opened at.
  expect(app.layout("id:model-picker")?.height).toBe(pickerHeight);
  await app.press("id:model-fold-anthropic");
  await app.waitFor(row("claude-opus-4-6"), { state: "gone" });
  expect(app.layout("id:model-picker")?.height).toBe(pickerHeight);
  app.dispose();
});

test("search finds folded models with an Older tag; a folded selection opens its fold", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.type("label:Search models", "opus 4.6");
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

test("arrow keys move the highlight, which starts on the selected model; Enter picks; Down crosses into the next provider", async () => {
  const app = await open(ENTRY, WINDOW);
  await openPicker(app);
  await app.waitFor(row("claude-sonnet-5-5"));
  // The highlight starts on the selected model (Sonnet); Up moves to Opus above it.
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await app.waitFor("id:model-picker", { state: "gone" });
  await app.waitUntil(() => chosen(app) === "claude-opus-5-5");
  await app.waitFor("text:Claude Opus 5.5");

  await openPicker(app);
  await app.waitFor(row("claude-opus-5-5"));
  // Opus is the selected model now: Down to Sonnet, Down again into OpenAI's list.
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("id:model-picker", { state: "gone" });
  await app.waitUntil(() => chosen(app) === "gpt-next");
  app.dispose();
});
test("Enter on the fold toggles it; Escape clears the search, then closes", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.waitFor("id:model-fold-anthropic");
  // Sonnet is the highlighted selection, the fold sits under it.
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor(row("claude-opus-4-6"));
  expect(app.count("id:model-picker")).toBe(1);
  await app.type("label:Search models", "haiku");
  await app.waitUntil(() => app.count(row("claude-opus-5-5")) === 0);
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.value("label:Search models") === "");
  expect(app.count("id:model-picker")).toBe(1);
  await app.keyboard.press("escape");
  await app.waitFor("id:model-picker", { state: "gone" });
  expect(modelCalls(app).length).toBe(0);
  app.dispose();
});
test("a search that matches no model says so, Enter picks nothing and clearing the search brings the models back", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.type("label:Search models", "zzzz");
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

test("Android tablet: Back returns from the settings dialog's Model page, then closes the dialog", async () => {
  using app = await open(ENTRY, {
    ...EXTENDED,
    platform: "android",
    width: 900,
    height: 1200,
    storage: { ...EXTENDED.storage, "@hoorse:dev/composer-pane-width": "250" },
  });
  await app.waitFor("id:combined-model-selector");
  await app.press("id:combined-model-selector");
  await app.waitFor("id:agent-controls-model-sheet");
  await app.press("id:agent-controls-model");
  await app.waitFor("id:agent-controls-model-browser-sheet");
  await app.back();
  await app.waitFor("id:agent-controls-model-sheet");
  await app.back();
  await app.waitFor("id:agent-controls-model-sheet", { state: "gone" });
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

test("an OpenDesign model's row shows its mark; the heading is its name alone", async () => {
  const app = await open(ENTRY, EXTENDED);
  await openPicker(app);
  await app.waitFor("id:model-picker-provider-opendesign");
  expect(app.shows("id:model-picker-provider-opendesign >> text:OpenDesign")).toBe(true);
  expect(app.count("id:model-picker-provider-icon-opendesign")).toBe(0);
  await app.waitFor("id:model-row-opendesign-deepseek-v4.1-flash");
  expect(app.shows("id:model-row-provider-icon-opendesign")).toBe(true);
  app.dispose();
});

test("the AI Gateway model's row shows the gateway mark; the heading is its name alone", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-catalog": "ai-gateway" } });
  await openPicker(app);
  await app.waitFor("id:model-picker-provider-aigateway");
  expect(app.shows("id:model-picker-provider-aigateway >> text:AI Gateway")).toBe(true);
  expect(app.count("id:model-picker-provider-icon-gateway")).toBe(0);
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

// The "providers" catalog: 8 providers, none with more than 7 rows (the user's picker cut its 4th provider).
const MANY_PROVIDERS = (height: number) => ({ ...WINDOW, height, storage: { "@hoorse:dev/composer-catalog": "providers" } });
const heading = (id: string) => `id:model-picker-provider-${id}`;

for (const height of [800, 400]) {
  test(`in a ${height} pt window the picker stays above its chip and inside the window's margin`, async () => {
    // A macOS window keeps its own size whatever `open` asks (--target macos); setViewport resizes it in both forms.
    using app = await open(ENTRY, MANY_PROVIDERS(height));
    await app.setViewport(1200, height);
    await openPicker(app);
    const chip = app.layout("id:combined-model-selector")!;
    const picker = app.layout("id:model-picker")!;
    // The popover's 8 pt margin from the window's edge, its 4 pt offset from the chip.
    expect(picker.y).toBeGreaterThanOrEqual(8);
    expect(picker.y + picker.height).toBeLessThanOrEqual(chip.y);
    expect(picker.width).toBe(368);
  });
}

// The user's own list ("five"): AI Gateway 1, Claude Agent 3, OpenAI 2, OpenCode API 1, OpenCode Go 2, OpenDesign 2.
const FIVE = { ...WINDOW, storage: { "@hoorse:dev/composer-catalog": "five" } };

test("the picker is one 368 pt list: every provider's heading and rows show, whole, where the window has room", async () => {
  using app = await open(ENTRY, FIVE);
  await openPicker(app);
  await app.waitFor(heading("aigateway"));
  await app.wait(200);
  const picker = app.layout("id:model-picker")!;
  expect(picker.width).toBe(368);
  expect(app.count("id:model-picker-rail")).toBe(0);
  const whole = (box: { y: number; height: number }) => box.y >= picker.y && box.y + box.height <= picker.y + picker.height;
  const shown = ["anthropic", "aigateway", "openai"].filter((id) => app.count(heading(id)) > 0);
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.filter((id) => !whole(app.layout(heading(id))!))).toEqual([]);
  expect(["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"].filter((id) => !whole(app.layout(row(id))!))).toEqual([]);
});
const view = (source: ModelPickerInput, overrides: Partial<ModelPickerView> = {}): ModelPickerView => ({
  query: "",
  railKey: resolveInitialRailKey(source),
  foldOverrides: {},
  ...overrides,
});

test("the view logic: the picker opens on the selected model's provider, else the first provider", () => {
  // The selected model sits in the second provider: it opens there.
  const selected = input({ selectedKey: "anthropic/claude-sonnet-5-5" });
  expect(resolveInitialRailKey(selected)).toBe(providerRailKey("anthropic"));
  expect(projectModelPicker(selected, view(selected)).pane).toMatchObject({ kind: "provider", providerID: "anthropic" });
  // So with the selection's provider alone (a speed tier's standard model can be gone).
  expect(resolveInitialRailKey(input({ selectedProvider: "anthropic", selectedKey: null }))).toBe(providerRailKey("anthropic"));
  // Nothing selected: the first provider.
  expect(resolveInitialRailKey(input())).toBe(providerRailKey("openai"));
  expect(projectModelPicker(input(), view(input())).pane).toMatchObject({ kind: "provider", providerID: "openai" });
  // A selection no provider has: the first provider again.
  expect(resolveInitialRailKey(input({ selectedKey: "gone/model" }))).toBe(providerRailKey("openai"));
});

test("the view logic: the phone's sections list providers only, without Agents or Create Agent", () => {
  const projection = projectModelPicker(input(), view(input()));
  expect(projection.rail.map((item) => item.key)).toEqual([providerRailKey("openai"), providerRailKey("anthropic")]);
  expect(resolveModelPickerLayout(input())).toBe("sections");
  // An Agent no longer makes sections of a single provider.
  expect(resolveModelPickerLayout(input({ providers: [PROVIDERS[1]!] }))).toBe("single");
  expect(projectModelPicker(input({ providers: [PROVIDERS[1]!] }), view(input())).rail).toEqual([]);
  // Nothing browses to an Agent: no Agents pane kind exists, so Create Agent has nothing to hang on either.
  const pane = projectModelPicker(input(), view(input(), { railKey: "agents" }));
  expect(pane.railKey).toBe(providerRailKey("openai"));
  expect(pane.pane.kind).toBe("provider");
  for (const item of pane.pane.items) expect(item.kind).not.toBe("createAgent");
  // Search still lists the configured Agent.
  const search = projectModelPicker(input(), view(input(), { query: "review" }));
  expect(search.pane).toMatchObject({ kind: "search", agents: [{ kind: "agent", key: "agent:reviewer" }] });
});

test("the view logic: the Mac's list is every provider under its heading; a query ranks the Agents and models", () => {
  const browse = listRows(input(), { query: "", foldOverrides: {} });
  expect(browse.map((row) => [row.group?.label, row.item.key])).toEqual([
    ["OpenAI", "openai/gpt-next"],
    ["Anthropic", "anthropic/claude-opus-5-5"],
    ["Anthropic", "anthropic/claude-sonnet-5-5"],
  ]);
  expect(browse[1]!.group).toEqual({ label: "Anthropic", providerID: "anthropic" });
  // Agents head their results, and the models under them get a heading of their own.
  const search = listRows(input(), { query: "re", foldOverrides: {} });
  expect(search.map((row) => [row.group?.label, row.item.key])).toEqual([["Agents", "agent:reviewer"]]);
  const both = listRows(input({ agents: [{ id: "oracle", name: "Opus oracle" }] }), { query: "opus", foldOverrides: {} });
  expect(both.map((row) => [row.group?.label, row.item.key])).toEqual([
    ["Agents", "agent:oracle"],
    ["Models", "anthropic/claude-opus-5-5"],
  ]);
  // Without Agents the models list under no heading; a query nothing matches lists nothing.
  expect(listRows(input({ agents: [] }), { query: "opus", foldOverrides: {} }).map((row) => row.group)).toEqual([null]);
  expect(listRows(input(), { query: "zzzz", foldOverrides: {} })).toEqual([]);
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

test("the view logic: the picker sizes to its list, a heading and the rows of every provider, floored and capped to its room", () => {
  // Chrome (80 as drawn) + rows x 36 (as drawn) + 16, floored at 360.
  expect(sizedPicker([1, 2])).toBe(360);
  // Five rows (276 pt) fall under the floor; eleven (a heading each) clear it.
  expect(sizedPicker([1, 5, 2])).toBe(96 + 11 * 36);
  expect(sizedPicker([1, 8, 2])).toBe(96 + 14 * 36);
  expect(sizedPicker([20, 1])).toBe(96 + 23 * 36);
  expect(sizedPicker([3, 2, 2, 2, 2, 2, 1, 1])).toBe(96 + 23 * 36);
  // Larger type: its rows and chrome as drawn.
  expect(sizedPicker([3, 2, 2, 2, 2, 2, 1, 1], { chrome: 88, row: 40 })).toBe(88 + 23 * 40 + 16);
  // Capped to its room: a part row shows at the bottom of the scroll (whole rows, then half a row).
  const capped = sizedPicker([20, 1], { chrome: 80, row: 36, room: 400 });
  expect(capped).toBeLessThanOrEqual(400);
  expect((capped - 80) % 36).toBe(18);
  expect(sizedPicker([1, 2], { chrome: 80, row: 36, room: 600 })).toBe(360);
  // The user's shape: three providers (2, 3 and 2 models): ten rows make 456 pt; the smallest catalog stays at the floor, and nothing to list yet is the same.
  expect(sizedPicker([2, 3, 2])).toBe(96 + 10 * 36);
  expect(sizedPicker([1, 1, 1])).toBe(360);
  expect(sizedPicker([])).toBe(360);
  // A room smaller than the floor caps it: 278 pt here, a part row shown at the bottom of the scroll.
  expect(sizedPicker([2, 3, 2], { chrome: 80, row: 36, room: 300 })).toBe(278);
});

test("the view logic: the same view keeps the same pane and items; a new query rebuilds them", () => {
  const source = input();
  const first = projectModelPicker(source, view(source));
  const again = projectModelPicker(source, view(source));
  expect(again.pane).toBe(first.pane);
  expect(again.rail).toBe(first.rail);
  const searched = projectModelPicker(source, view(source, { query: "opus" }));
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
  const state = view(source);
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
  const selectedProjection = projectModelPicker(selected, view(selected));
  expect(selectedProjection.pane.items.some((item) => item.key === "anthropic/claude-opus-4-6")).toBe(true);
  // A new input with new providers rebuilds the rail and pane too.
  const added = { ...model("anthropic", "claude-opus-6-0"), label: "Claude Opus 6.0", family: "claude-opus", released: 300 * 86_400_000 };
  const updated = input({ providers: [{ ...providers[0]!, models: [...providers[0]!.models, added] }] });
  const updatedProjection = projectModelPicker(updated, state);
  expect(updatedProjection.pane).not.toBe(first.pane);
  expect(updatedProjection.pane.items.some((item) => item.key === "anthropic/claude-opus-6-0")).toBe(true);
});
