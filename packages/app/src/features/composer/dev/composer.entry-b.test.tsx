// Merged into one file: each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/dev/composer.entry-b.test.tsx
import { describe, type App, expect, open, test } from "nsh/test";
import { callLog } from "./call-log";

describe("controls.test", () => {
  const ENTRY = "./Entry.tsx";
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
  // Adds a "Reviewer" Agent (and older models, speed tiers; see Entry.tsx).
  const EXTENDED = { ...WINDOW, storage: { "@hoorse:dev/composer-catalog": "extended" } };

  const { calls, find, waitForCall } = callLog();

  // A 1×1 PNG.
  const PNG = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
    (c) => c.charCodeAt(0),
  );

  test("the model picker: providers rail, search, picking a model; no Agents entry or Create Agent", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("text:Claude Sonnet 5.5");
    await app.press("id:combined-model-selector");
    await app.waitFor("id:model-picker");
    expect(app.layout("id:model-picker")?.width).toBe(560);
    expect(app.layout("id:model-picker-rail")?.width).toBe(192);
    // No Agents entry above the providers, no Create Agent row (the owner's request).
    expect(app.count("id:model-picker-rail-agents")).toBe(0);
    expect(app.count("id:model-profiles-empty")).toBe(0);
    expect(app.texts()).not.toContain("Create Agent");
    expect(app.texts()).not.toContain("Agents");
    await app.waitFor("id:model-picker-rail-provider-anthropic");
    await app.waitFor("id:model-picker-rail-provider-openai");
    expect(app.value("id:model-search-input")).toBe("");
    expect(app.accessibility("id:model-search-input")?.name ?? "").toBe("Search models");
    // The first rail row is the first provider, at the rail's top: no divider above it.
    expect(app.layout("id:model-picker-rail-provider-anthropic")!.y).toBe(app.layout("id:model-picker-rail")!.y + 4);
    // The selected model's provider is open: its models list.
    await app.waitFor("id:model-row-anthropic-claude-opus-5-5");
    await app.press("id:model-picker-rail-provider-openai");
    await app.waitFor("id:model-row-openai-gpt-next");
    // Deprecated models are not offered.
    expect(app.count("id:model-row-openai-gpt-legacy")).toBe(0);
    await app.type("id:model-search-input", "opus");
    await app.waitFor("id:model-row-anthropic-claude-opus-5-5");
    expect(app.count("id:model-picker-rail")).toBe(0);
    expect(app.count("id:model-row-anthropic-claude-haiku-5-5")).toBe(0);
    await app.press("id:model-row-anthropic-claude-opus-5-5");
    await app.waitFor("id:model-picker", { state: "gone" });
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/model");
    expect((call.body?.model as { id?: string })?.id).toBe("claude-opus-5-5");
    await app.waitFor("text:Claude Opus 5.5");
    // Opus has a max variant: the thinking list offers it.
    await app.press("id:agent-thinking-selector");
    await app.waitFor("text:Max");
    app.dispose();
  });

  test("the model picker: a configured Agent is reached through search, never as a rail entry", async () => {
    const app = await open(ENTRY, EXTENDED);
    await app.waitFor("id:combined-model-selector");
    await app.press("id:combined-model-selector");
    // The fixture's Reviewer Agent exists, but the rail lists providers only and no pane lists it.
    expect(app.count("id:model-picker-rail-agents")).toBe(0);
    expect(app.count("id:model-profile-row-reviewer")).toBe(0);
    expect(app.count("id:model-profiles-empty")).toBe(0);
    expect(app.texts()).not.toContain("Create Agent");
    await app.type("id:model-search-input", "reviewer");
    await app.waitFor("id:model-profile-row-reviewer");
    // AgentIcon: the star takes the Agent's color (Icon runtimeColor; tested in icon-tints.test.tsx).
    expect(app.shows("id:model-profile-star-reviewer")).toBe(true);
    // The results keep their Agents heading; modes are not listed; a row sums up what the Agent runs (agentSummary).
    expect(app.texts()).toContain("Agents");
    expect(app.count("id:model-profile-row-plan")).toBe(0);
    expect(app.texts()).toContain("Anthropic · Claude Opus 5.5 · Full access · High");
    await app.keyboard.press("enter");
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/agent");
    expect(call.body).toEqual({ agent: "reviewer" });
    app.dispose();
  });

  test("closing the model picker returns focus to the message field (desktop)", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:combined-model-selector");
    await app.press("id:combined-model-selector");
    await app.waitFor("id:model-row-anthropic-claude-opus-5-5");
    await app.press("id:model-row-anthropic-claude-opus-5-5");
    await app.waitFor("id:model-picker", { state: "gone" });
    // Typing continues in the editor without any further press.
    await app.keyboard.press("x");
    await app.waitUntil(() => app.value("id:message-input") === "x");
    app.dispose();
  });
  test("while an IME composes in model search, Enter confirms the candidate, not the model", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:combined-model-selector");
    await app.press("id:combined-model-selector");
    await app.waitFor("id:model-search-input");
    await app.type("id:model-search-input", "opus");
    await app.waitFor("id:model-row-anthropic-claude-opus-5-5");
    await app.compose("id:model-search-input", "o");
    await app.keyboard.press("enter");
    // The picker is still open: Enter went to the IME, which committed the candidate into the field (the headless runner
    // does that since NSH #6437, as the hosts do), and no model was selected.
    expect(app.shows("id:model-picker")).toBe(true);
    expect(app.value("id:model-search-input")).toBe("opuso");
    await app.clear("id:model-search-input");
    await app.type("id:model-search-input", "opus");
    await app.waitFor("id:model-row-anthropic-claude-opus-5-5");
    await app.keyboard.press("enter");
    await app.waitFor("id:model-picker", { state: "gone" });
    await app.waitFor("text:Claude Opus 5.5");
    app.dispose();
  });

  test("the thinking select sets the variant", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:agent-thinking-selector");
    await app.press("id:agent-thinking-selector");
    await app.press("text:Low");
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/model");
    expect(call.body).toEqual({ model: { providerID: "anthropic", id: "claude-sonnet-5-5", variant: "low" } });
    await app.waitFor("label:Select thinking option (Low)");
    app.dispose();
  });

  test("the mode select sets the session's permission rules", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:mode-control");
    await app.waitFor("label:Select agent mode (Full access)");
    await app.press("id:mode-control");
    await app.press("text:Ask");
    const call = await waitForCall(app, "PATCH", "/api/session/ses_fx_idle");
    expect(Array.isArray(call.body?.permissions)).toBe(true);
    expect(JSON.stringify(call.body?.permissions)).not.toBe(JSON.stringify([{ action: "*", resource: "*", effect: "allow" }]));
    await app.waitFor("label:Select agent mode (Ask)");
    app.dispose();
  });

  test("the model, reasoning and access labels share the reasoning picker's text style, at the pointer picker step (14 pt)", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:agent-thinking-selector");
    await app.waitFor("id:mode-control");
    const model = app.spanStyle("id:combined-model-selector >> text:Claude Sonnet 5.5");
    const thinking = app.spanStyle("id:agent-thinking-selector >> text:High");
    const access = app.spanStyle("id:mode-control >> text:Full access");
    const expected = { color: "#b2b2b2ff", fontSize: 14, fontWeight: 400, letterSpacing: 0 };
    expect(model).toMatchObject(expected);
    expect(thinking).toEqual(model);
    expect(access).toEqual(model);
    app.dispose();
  });

  test("at the narrowest desktop composer width (368 pt) the 14 pt labels stay on one line, unclipped, and the row keeps its 28 pt rhythm", async () => {
    const wide = await open(ENTRY, WINDOW);
    await wide.waitFor("id:combined-model-selector");
    const naturalModel = wide.layout("id:combined-model-selector >> text:Claude Sonnet 5.5")!.width;
    const naturalAccess = wide.layout("id:mode-control >> text:Full access")!.width;
    expect(naturalModel).toBeGreaterThan(0);
    expect(naturalAccess).toBeGreaterThan(0);
    wide.dispose();

    // The pane is the 400 pt minimum main column; its composer surface is 400 less the two 16 pt rails.
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-pane-width": "400" } });
    await app.waitFor("id:combined-model-selector");
    await app.waitFor("id:agent-thinking-selector");
    await app.waitFor("id:mode-control");
    const surface = app.layout("id:message-input-surface")!;
    expect([surface.width, surface.height]).toEqual([368, 106]);
    const toolbar = app.layout("id:message-input-toolbar")!;
    expect([toolbar.width, toolbar.height]).toEqual([350, 28]);
    expect(toolbar.clipped).toBe(false);
    const agentControls = app.layout("id:agent-controls")!;
    expect(agentControls.height).toBe(28);
    // The reasoning picker folds to its disc so the model and access labels stay; every pill sits inside the row.
    const modelPill = app.layout("id:combined-model-selector")!;
    const accessPill = app.layout("id:mode-control")!;
    for (const pill of [modelPill, accessPill]) {
      expect(pill.height).toBe(28);
      expect(pill.clipped).toBe(false);
      expect(pill.x).toBeGreaterThanOrEqual(agentControls.x);
      expect(pill.x + pill.width).toBeLessThanOrEqual(agentControls.x + agentControls.width + 1);
    }
    expect(app.spanStyle("id:combined-model-selector >> text:Claude Sonnet 5.5").fontSize).toBe(14);
    expect(app.spanStyle("id:mode-control >> text:Full access").fontSize).toBe(14);
    const model = app.layout("id:combined-model-selector >> text:Claude Sonnet 5.5")!;
    const access = app.layout("id:mode-control >> text:Full access")!;
    for (const text of [model, access]) {
      expect(text.clipped).toBe(false);
      expect(text.height).toBeLessThanOrEqual(20);
    }
    // The labels take the room left on one line: the model picker truncates rather than wrapping or overflowing,
    // and its accessible name keeps the full model name.
    expect(model.width).toBeLessThan(naturalModel);
    expect(model.x + model.width).toBeLessThanOrEqual(modelPill.x + modelPill.width - 8 + 1);
    expect(access.width).toBeLessThanOrEqual(naturalAccess + 1);
    expect(access.x + access.width).toBeLessThanOrEqual(accessPill.x + accessPill.width - 8 + 1);
    expect(app.accessibility("id:combined-model-selector")?.label).toBe("Select model (Claude Sonnet 5.5)");
    app.dispose();
  });

  test("Add image attaches the picked image; it goes out with the prompt", async () => {
    const app = await open(ENTRY, WINDOW);
    const picks: string[] = [];
    app.onPick((pick) => {
      picks.push(pick.kind);
      return [{ name: "dot.png", type: "image/png", data: PNG }];
    });
    await app.waitFor("id:message-input-attach-button");
    await app.press("id:message-input-attach-button");
    await app.press("id:message-input-attach-image");
    await app.waitFor("id:composer-image-attachment-pill");
    expect(picks).toEqual(["images"]);
    // Removing and adding back. The button shows on the pill's hover on the desktop, so hover first.
    await app.hover("id:composer-image-attachment-open");
    await app.press("id:composer-attachment-remove");
    await app.waitFor("id:composer-image-attachment-pill", { state: "gone" });
    await app.press("id:message-input-attach-button");
    await app.press("id:message-input-attach-image");
    await app.waitFor("id:composer-image-attachment-pill");
    await app.type("id:message-input", "What is this?");
    await app.keyboard.press("enter");
    const prompt = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    const files = prompt.body?.files as { uri?: string; mime?: string; name?: string }[] | undefined;
    expect(files?.length).toBe(1);
    expect(files?.[0]?.uri?.startsWith("data:image/png;base64,")).toBe(true);
    await app.waitFor("id:composer-image-attachment-pill", { state: "gone" });
    app.dispose();
  });

  test("on a desktop the remove button of an image attachment shows on hover, takes no press while hidden, and removes when shown", async () => {
    const app = await open(ENTRY, WINDOW);
    app.onPick(() => [{ name: "dot.png", type: "image/png", data: PNG }]);
    await app.waitFor("id:message-input-attach-button");
    await app.press("id:message-input-attach-button");
    await app.press("id:message-input-attach-image");
    await app.waitFor("id:composer-image-attachment-pill");
    const removeOpacity = () => app.viewStyle("id:composer-attachment-remove")?.opacity;
    // At rest the button is hidden; over the pill or the button itself it shows; off both it hides again.
    await app.hover("id:message-input");
    expect(removeOpacity()).toBe(0);
    // Pressed where the hidden button is drawn it takes no press, so the attachment stays.
    await app.press("id:composer-attachment-remove").catch(() => undefined);
    expect(app.count("id:composer-image-attachment-pill")).toBe(1);
    // The hidden press may have opened the image under the button; close it before hovering on.
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("id:attachment-lightbox-overlay") === 0);
    // Over the pill's body it shows; so does the button itself, which sits 8 points outside the pill's corner.
    await app.hover("id:composer-image-attachment-open");
    expect(removeOpacity()).toBe(1);
    await app.hover("id:composer-attachment-remove");
    expect(removeOpacity()).toBe(1);
    await app.press("id:composer-attachment-remove");
    await app.waitFor("id:composer-image-attachment-pill", { state: "gone" });
    app.dispose();
  });

  test("in a narrow window (compact) the remove button of an image attachment always shows and removes it", async () => {
    const app = await open(ENTRY, { ...WINDOW, width: 480 });
    app.onPick(() => [{ name: "dot.png", type: "image/png", data: PNG }]);
    await app.waitFor("id:message-input-attach-button");
    await app.press("id:message-input-attach-button");
    await app.press("id:message-input-attach-image");
    await app.waitFor("id:composer-image-attachment-pill");
    await app.hover("id:message-input");
    expect(app.viewStyle("id:composer-attachment-remove")?.opacity).toBe(1);
    await app.press("id:composer-attachment-remove");
    await app.waitFor("id:composer-image-attachment-pill", { state: "gone" });
    app.dispose();
  });
  test("an image pill opens the image in the lightbox; Close and Escape close it", async () => {
    const app = await open(ENTRY, WINDOW);
    app.onPick(() => [{ name: "dot.png", type: "image/png", data: PNG }]);
    await app.waitFor("id:message-input-attach-button");
    await app.press("id:message-input-attach-button");
    await app.press("id:message-input-attach-image");
    await app.waitFor("id:composer-image-attachment-open");
    await app.press("id:composer-image-attachment-open");
    await app.waitFor("id:attachment-lightbox-overlay");
    await app.waitFor("id:attachment-lightbox-image");
    // The toolbar's Close (shown while hovered).
    await app.hover("id:attachment-lightbox");
    await app.press("id:attachment-lightbox-close");
    await app.waitFor("id:attachment-lightbox-overlay", { state: "gone" });
    // Escape closes it too; the attachment stays.
    await app.press("id:composer-image-attachment-open");
    await app.waitFor("id:attachment-lightbox-overlay");
    await app.keyboard.press("escape");
    await app.waitFor("id:attachment-lightbox-overlay", { state: "gone" });
    expect(app.count("id:composer-image-attachment-pill")).toBe(1);
    app.dispose();
  });

  const CONTEXT = "@hoorse:dev/composer-context";
  const USAGE = "/api/experimental/session/ses_fx_idle/context/usage";

  test("the context window meter shows the prompt OpenCode measured against the model's window", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:context-window-meter");
    // Before Send / Stop, in the toolbar's right group.
    expect(app.layout("id:context-window-meter")!.y).toBeGreaterThan(app.layout("id:message-input")!.y);
    await app.waitFor("label:Context window 0% used");
    await app.hover("id:context-window-meter");
    await app.waitFor("id:context-window-details");
    for (const text of ["Context window", "0% used", "4k / 1m tokens"]) expect(app.texts()).toContain(text);
    app.dispose();
  });

  test("the meter takes its limit and its compaction point from OpenCode, and reads once when the session opens", async () => {
    const window = { sessionID: "ses_fx_idle", measured: 129_600, limit: 432_000, compactionTrigger: 367_200 };
    const app = await open(ENTRY, { ...WINDOW, storage: { [CONTEXT]: JSON.stringify(window) } });
    await app.waitFor("label:Context window 30% used");
    await app.hover("id:context-window-meter");
    await app.waitFor("id:context-window-details");
    for (const text of ["30% used", "130k / 432k tokens", "Compacts at 367k"]) expect(app.texts()).toContain(text);
    expect(find(app, "GET", USAGE)).toHaveLength(1);
    expect(find(app, "GET", USAGE)[0]!.query).toEqual({ topItems: "1" });
    app.dispose();
  });

  test("a step's usage moves the meter without a read; a turn's end reads the window again", async () => {
    const window = { sessionID: "ses_fx_idle", measured: 43_200, limit: 432_000, compactionTrigger: 367_200 };
    const app = await open(ENTRY, { ...WINDOW, storage: { [CONTEXT]: JSON.stringify(window) } });
    await app.waitFor("label:Context window 10% used");
    app.host.send("dev.composer-step-ended", { sessionID: "ses_fx_idle", tokens: { input: 200, output: 50, reasoning: 0, cache: { read: 99_800, write: 16_000 } } });
    await app.waitFor("label:Context window 27% used");
    expect(find(app, "GET", USAGE)).toHaveLength(1);
    app.host.send("dev.composer-turn-ended", { sessionID: "ses_fx_idle", window: { measured: 216_000, limit: 432_000, compactionTrigger: 367_200 } });
    await app.waitFor("label:Context window 50% used");
    expect(find(app, "GET", USAGE)).toHaveLength(2);
    app.dispose();
  });

  test("a host without the context usage route keeps the old sum against the model's limit, with no compaction point, and asks once", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { [CONTEXT]: "missing" } });
    await app.waitFor("label:Context window 0% used");
    await app.hover("id:context-window-meter");
    await app.waitFor("id:context-window-details");
    for (const text of ["0% used", "5k / 1m tokens"]) expect(app.texts()).toContain(text);
    expect(app.texts().some((text) => text.startsWith("Compacts at"))).toBe(false);
    // A turn ending does not ask the host again: it already said it has no such route.
    app.host.send("dev.composer-turn-ended", { sessionID: "ses_fx_idle" });
    await app.waitUntil(() => find(app, "GET", USAGE).length >= 1);
    expect(find(app, "GET", USAGE)).toHaveLength(1);
    app.dispose();
  });

  test("on an OpenAI model the context details show no account usage", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:combined-model-selector");
    await app.press("id:combined-model-selector");
    await app.press("id:model-picker-rail-provider-openai");
    await app.press("id:model-row-openai-gpt-next");
    await app.waitUntil(() => app.count("id:model-picker") === 0);
    await app.hover("id:message-input");
    await app.hover("id:context-window-meter");
    await app.waitFor("id:context-window-details");
    // No provider reports account usage here: the details are the context summary only.
    expect(app.count("id:context-window-agent-usage")).toBe(0);
    expect(app.texts()).toContain("Context window");
    app.dispose();
  });

  test("Add to chat attaches the folder file (whole or a line range) to the open composer and focuses it", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.press("id:dev-add-lines-to-chat");
    await app.waitFor("id:composer-file-attachment-pill");
    await app.waitUntil(() => app.texts().includes("README.md · 1-1"));
    // The source moves the focus to the chat: the next key goes to the composer's input.
    await app.keyboard.press("x");
    await app.waitUntil(() => app.value("id:message-input") === "x");
    await app.press("id:dev-add-to-chat");
    await app.waitUntil(() => app.count("id:composer-file-attachment-pill") === 2);
    expect(app.texts()).toContain("README.md");
    await app.keyboard.press("enter");
    await app.waitUntil(() => calls(app).some((call) => call.method === "POST" && call.path === "/api/session/ses_fx_idle/prompt"));
    const prompt = calls(app).findLast((call) => call.method === "POST" && call.path === "/api/session/ses_fx_idle/prompt")!;
    const files = prompt.body?.files as { name?: string; uri?: string }[] | undefined;
    expect(files?.map((file) => file.name)).toEqual(["README.md · 1-1", "README.md"]);
    expect(files?.every((file) => file.uri?.startsWith("data:"))).toBe(true);
    app.dispose();
  });

  test("Upload file attaches a file pill", async () => {
    const app = await open(ENTRY, WINDOW);
    app.onPick(() => [{ name: "notes.txt", type: "text/plain", data: new TextEncoder().encode("hello") }]);
    await app.waitFor("id:message-input-attach-button");
    await app.press("id:message-input-attach-button");
    await app.press("id:message-input-attach-file");
    await app.waitFor("id:composer-file-attachment-pill");
    await app.waitFor("text:notes.txt");
    app.dispose();
  });
});

describe("phone-model-list.test", () => {
  const ENTRY = "./Entry.tsx";
  const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
  const ROUTE = "@hoorse:dev/composer-route";
  const CATALOG = "@hoorse:dev/composer-catalog";
  const SETTINGS = "id:agent-controls-model-sheet";
  const MODEL_PAGE = "id:agent-controls-model-browser-sheet";
  const BULK_SECTION = "id:model-picker-section-provider-bulk";
  const BULK_LIST = "id:compact-model-list";
  const SEARCH = "id:phone-model-search-results";
  const bulkRow = (n: number) => `id:model-row-bulk-bulk-model-${String(n).padStart(3, "0")}`;
  /** The rows on screen whose label is a bulk model's (a row's accessibility label). */
  const mountedBulkRows = (app: App) => app.count("label:/^Bulk Model /");

  async function openModelPage(app: App) {
    // The cold launch cover sits over the phone until the app settles; a press under it lands on the cover (the
    // sweep's load made that happen). Wait for it to clear, as the other phone tests do.
    await app.waitFor("id:launch-cover", { state: "gone" });
    // The Select model sheet stays open after a model is chosen (its back goes to the home page).
    if (!app.shows(SETTINGS)) {
      await app.press("id:combined-model-selector");
      await app.waitFor(SETTINGS);
    }
    await app.press("id:agent-controls-model");
    await app.waitFor(MODEL_PAGE);
  }

  function within(row: { y: number; height: number }, box: { y: number; height: number }) {
    return row.y >= box.y && row.y + row.height <= box.y + box.height;
  }

  test("an open 300-model section mounts only the rows near its viewport", async () => {
    using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE]: "session:ses_fx_idle", [CATALOG]: "long" } });
    await openModelPage(app);
    await app.press(BULK_SECTION);
    await app.waitFor(bulkRow(1));
    const mounted = mountedBulkRows(app);
    console.log(`PHONE_MODEL_LIST browse mounted=${mounted} of 300`);
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(40);
  });

  test("typing filters the 300 models to a result list that mounts its visible rows only", async () => {
    using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE]: "session:ses_fx_idle", [CATALOG]: "long" } });
    await openModelPage(app);
    await app.type("id:model-search-input", "bulk model 2");
    await app.waitFor(SEARCH);
    await app.waitFor(bulkRow(200));
    const mounted = mountedBulkRows(app);
    console.log(`PHONE_MODEL_LIST search mounted=${mounted}`);
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(40);
    // 250 matches too, but it sits far below the viewport, so its row is not mounted.
    expect(app.shows(bulkRow(250))).toBe(false);
    expect(app.shows(bulkRow(150))).toBe(false);
  });

  test("the selected model is scrolled into view when its section opens", async () => {
    using app = await open(ENTRY, { ...PHONE, storage: { [ROUTE]: "session:ses_fx_idle", [CATALOG]: "long" } });
    await openModelPage(app);
    await app.type("id:model-search-input", "bulk model 250");
    await app.waitFor(bulkRow(250));
    await app.press(bulkRow(250));
    await app.waitUntil(() => !app.shows(MODEL_PAGE));
    await openModelPage(app);
    await app.waitFor(BULK_LIST);
    await app.waitUntil(() => {
      const box = app.layout(BULK_LIST);
      const row = app.layout(bulkRow(250));
      return !!box && !!row && within(row, box);
    });
    const box = app.layout(BULK_LIST)!;
    const row = app.layout(bulkRow(250))!;
    console.log(`PHONE_MODEL_LIST selected row=${JSON.stringify(row)} list=${JSON.stringify(box)}`);
    expect(within(row, box)).toBe(true);
  });
});

describe("picker-list.test", () => {
  const ENTRY = "./PickerListEntry.tsx";
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
  const rowId = (n: number) => `id:model-row-big-m${String(n).padStart(3, "0")}`;

  function mounted(app: App, ids: string[]): number {
    let n = 0;
    for (const id of ids) n += app.count(id);
    return n;
  }

  const allRows = Array.from({ length: 300 }, (_, i) => rowId(i + 1));

  test("a 300-model catalog mounts a viewport of rows, not every row", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:model-picker");
    await app.waitFor(rowId(1));
    const n = mounted(app, allRows);
    const wc = app.workCounts();
    console.log(`PICKER_LIST mounted-models=${n} ops=${wc.ops} commits=${wc.commits} mountItems=${wc.mountItems} layouts=${wc.layouts}`);
    console.log(`PICKER_LIST picker=${JSON.stringify(app.layout("id:model-picker"))} list=${JSON.stringify(app.layout("id:model-picker-list"))}`);
    // Searching the whole catalog mounts a viewport of results too, and clearing it again.
    const t0 = Date.now();
    await app.type("id:model-search-input", "Model");
    await app.waitUntil(() => app.count(rowId(1)) === 1);
    const searchMs = Date.now() - t0;
    const searchN = mounted(app, allRows);
    const t1 = Date.now();
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.waitUntil(() => app.value("id:model-search-input") === "");
    await app.waitUntil(() => app.count(rowId(1)) === 1);
    const clearMs = Date.now() - t1;
    const clearN = mounted(app, allRows);
    const wc2 = app.workCounts();
    console.log(`PICKER_LIST search-mounted=${searchN} clear-mounted=${clearN} searchMs=${searchMs} clearMs=${clearMs} ops=${wc2.ops} commits=${wc2.commits} mountItems=${wc2.mountItems}`);
    expect(n).toBeLessThan(60);
    expect(searchN).toBeLessThan(60);
    expect(clearN).toBeLessThan(60);
    app.dispose();
  });

  test("Down then Up keeps the cursor row in view at every press", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor(rowId(1));
    const inView = (n: number) => {
      const row = app.layout(rowId(n));
      const list = app.layout("id:model-picker-list");
      return !!row && !!list && row.y >= list.y - 1 && row.y + row.height <= list.y + list.height + 1;
    };
    for (let n = 1; n <= 24; n++) {
      await app.keyboard.press("down");
      await app.waitUntil(() => inView(n));
    }
    for (let n = 23; n >= 1; n--) {
      await app.keyboard.press("up");
      await app.waitUntil(() => inView(n));
    }
    app.dispose();
  });

  test("the gap below the last row is the old 32pt padding", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/picker-list-mode": "small" } });
    await app.waitFor(rowId(1));
    await app.scroll("id:model-picker-list", 5000);
    await app.waitUntil(() => {
      const last = app.layout(rowId(30));
      const list = app.layout("id:model-picker-list");
      return !!last && !!list && list.y + list.height - (last.y + last.height) === 32;
    });
    app.dispose();
  });
});
