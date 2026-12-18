// The New session screen, headless over the fixture Core (no network), through the composer's dev
// entry (Storage "@hoorse:dev/composer-route" = "new"):
//   nsh test src/features/new-session/new-session.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { CONTENT_MAX_WIDTH, DEFAULT_APPEARANCE_SETTINGS } from "../../ui/appearance/settings";
import { scaleFontSize } from "../../ui/appearance/theme";
import { RADIUS } from "../../ui";
import { composerToolbarGeometry } from "../composer/logic/geometry";
import { callLog } from "../composer/dev/call-log";

const ENTRY = "../composer/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, storage: { "@hoorse:dev/composer-route": "new" } };
const ROUTE_KEY = "@hoorse:dev/composer-route";
const HOME = "/Users/demo";

const { calls, find, waitForCall } = callLog();

const PROMPT = /^\/api\/session\/[^/]+\/prompt$/;

/** New session on an Android phone, with the agent drawer that can open over it at launch swiped away. */
async function openPhone(width = 411, height = 915, timeout?: number) {
  const app = await open(ENTRY, { platform: "android", width, height, safeArea: { top: 24, bottom: 24 }, storage: { [ROUTE_KEY]: "new" } });
  await app.waitFor("id:workspace-create-submit", timeout ? { timeout } : undefined);
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 }).catch(() => {});
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1).catch(() => undefined);
    if ((app.viewStyle(drawer)?.effectiveOpacity ?? 0) > 0.5) {
      await app.drag(drawer, { x: -width * 0.45 });
      await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 0);
    }
  }
  return app;
}

/** New session on the Mac with `storage` over the default route. */
const openWith = (storage: Record<string, string>) => open(ENTRY, { ...WINDOW, storage: { ...WINDOW.storage, ...storage } });

async function openNew() {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:new-workspace-screen");
  await app.waitFor("id:workspace-create-submit");
  return app;
}

test("the launcher shows an optional title, Host and Project, and the composer controls", async () => {
  using app = await openNew();
  await app.waitFor("id:new-workspace-title");
  await app.waitFor("id:host-picker-trigger");
  await app.waitFor("text:studio");
  await app.waitFor("text:Aurora");
  const projectInitial = app.spanStyle("id:new-workspace-project-picker-trigger >> id:project-icon-fallback >> text:A");
  // 16 pt tile: 16 × 0.5 + 2.5 = 10.5, lifted to the 12 pt type floor.
  expect(projectInitial.fontSize).toBe(12);
  expect(projectInitial.fontWeight).toBe(500);
  await app.waitFor("id:new-session-title-input");
  await app.waitFor("id:mode-control");
  expect(app.count("label:Workspace isolation")).toBe(0);
  expect(app.count("label:Workspace worktree")).toBe(0);
  await app.waitFor("id:combined-model-selector");
  expect(app.enabled("id:workspace-create-submit")).toBe(true);
  expect(app.accessibility("id:workspace-create-submit")?.label).toBe("Create");
});

test("a project with an icon shows its image in the Project picker row and in the chip", async () => {
  using app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "new", "@hoorse:dev/composer-project-icon": "prj_lab" },
  });
  await app.waitFor("id:workspace-create-submit");
  const trigger = "id:new-workspace-project-picker-trigger";
  const option = "id:new-workspace-project-picker-option-srv_fixture:prj_lab";
  await app.press(trigger);
  await app.waitFor(option);
  expect(app.count(`${option} >> id:project-icon-image`)).toBe(1);
  expect(app.count(`${option} >> id:project-icon-fallback`)).toBe(0);
  await app.press(option);
  await app.waitUntil(() => !app.shows(option));
  await app.waitFor("id:new-workspace-project-picker-trigger >> text:Signal Lab");
  await app.waitUntil(() => app.count(`${trigger} >> id:project-icon-image`) === 1);
  expect(app.count(`${trigger} >> id:project-icon-fallback`)).toBe(0);
  const icon = app.layout(`${trigger} >> id:project-icon-image`)!;
  expect([icon.width, icon.height]).toEqual([16, 16]);
});

test("project rows in the Project picker have no Hide control, and the chosen project keeps its check", async () => {
  using app = await openNew();
  const option = (id: string) => `id:new-workspace-project-picker-option-srv_fixture:${id}`;
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor(option("prj_aurora"));
  await app.waitFor(option("prj_lab"));
  await app.waitFor(option("prj_harbor"));
  // Hiding lives in Settings › Projects only: no project row carries a Hide control.
  for (const id of ["prj_aurora", "prj_lab", "prj_harbor"]) {
    expect(app.count(`id:new-workspace-project-picker-hide-${id}`)).toBe(0);
  }
  expect(app.count("label:Hide Signal Lab")).toBe(0);
  expect(app.count("label:Hide harbor-api")).toBe(0);
  // The chosen row (Aurora) keeps its check and stays selected.
  expect(app.accessibility(option("prj_aurora"))?.selected).toBe(true);
  expect(app.accessibility(option("prj_lab"))?.selected).toBe(false);
  expect(app.count(`${option("prj_aurora")} >> id:list-row-check`)).toBe(1);
});

test("on the Mac the launcher's picker labels take the composer input's content size (15.5 pt), with scaled glyphs, carets and Attach disc", async () => {
  using app = await openNew();
  await app.waitFor("id:agent-thinking-selector");
  await app.waitFor("id:mode-control");
  // The input and its placeholder use the content step (BareInput size="content"); the labels take the same token.
  const content = scaleFontSize(DEFAULT_APPEARANCE_SETTINGS.pointer.uiBaseFontSize, DEFAULT_APPEARANCE_SETTINGS.pointer.contentFontSize, DEFAULT_APPEARANCE_SETTINGS.pointer.codeFontSize, "pointer").content;
  expect(content).toBe(15.5);
  const expected = { color: "#b2b2b2ff", fontSize: content, fontWeight: 400, letterSpacing: 0 };
  const model = app.spanStyle("id:combined-model-selector >> text:Claude Sonnet 5.5");
  const thinking = app.spanStyle("id:agent-thinking-selector >> text:High");
  const access = app.spanStyle("id:mode-control >> text:Full access");
  expect(model).toMatchObject(expected);
  expect(thinking).toEqual(model);
  expect(access).toEqual(model);
  // The pointer content geometry: 17 pt glyphs, 14 pt carets, the 27 / 13 Attach disc and glyph, row 28.
  const contentGeometry = composerToolbarGeometry(false, false, "content");
  expect([contentGeometry.row, contentGeometry.glyph, contentGeometry.iconGlyph, contentGeometry.caret]).toEqual([28, 17, 17, 14]);
  expect([contentGeometry.attachDisc, contentGeometry.attachGlyph, contentGeometry.attachSlop, contentGeometry.attachGap]).toEqual([27, 13, 0.5, 4]);
  // The in-session picker geometry keeps the +1 pt step: label 14 (the picker step), glyphs 15, caret 13, Attach 24 / 12.
  const pickerGeometry = composerToolbarGeometry(false, false);
  expect([pickerGeometry.row, pickerGeometry.glyph, pickerGeometry.iconGlyph, pickerGeometry.caret]).toEqual([28, 15, 15, 13]);
  expect([pickerGeometry.attachDisc, pickerGeometry.attachGlyph, pickerGeometry.attachSlop, pickerGeometry.attachGap]).toEqual([24, 12, 2, 4]);
  // Touch layouts ignore the content variant: phone and iPad keep the touch picker geometry.
  const touchPicker = composerToolbarGeometry(true, true);
  expect(composerToolbarGeometry(true, true, "content")).toEqual(touchPicker);
  expect([touchPicker.row, touchPicker.glyph, touchPicker.iconGlyph, touchPicker.caret]).toEqual([44, 16, 20, 12]);
  expect([touchPicker.attachDisc, touchPicker.attachGlyph]).toEqual([26, 12]);
  // The row keeps its 28 pt rhythm and the Attach disc takes the larger 27 pt frame.
  expect(app.layout("id:message-input-surface")!.height).toBe(106);
  expect(app.layout("id:message-input-toolbar")!.height).toBe(28);
  const attach = app.layout("id:message-input-attach-button")!;
  expect([attach.width, attach.height]).toEqual([27, 27]);
  for (const [selector, pillId] of [
    ["id:combined-model-selector >> text:Claude Sonnet 5.5", "combined-model-selector"],
    ["id:agent-thinking-selector >> text:High", "agent-thinking-selector"],
    ["id:mode-control >> text:Full access", "mode-control"],
  ] as const) {
    const text = app.layout(selector)!;
    const pill = app.layout("id:" + pillId)!;
    expect(text.clipped).toBe(false);
    expect(text.height).toBeLessThanOrEqual(22);
    expect(text.x + text.width).toBeLessThanOrEqual(pill.x + pill.width);
    expect(pill.height).toBe(28);
  }
});

test("at the narrowest desktop composer width (368 pt) the launcher's 15.5 pt labels stay on one line, unclipped, in the 28 pt row", async () => {
  using app = await open(ENTRY, { ...WINDOW, width: 600, height: 800 });
  await app.waitFor("id:workspace-create-submit");
  await app.waitFor("id:combined-model-selector");
  await app.waitFor("id:agent-thinking-selector");
  await app.waitFor("id:mode-control");
  const surface = app.layout("id:message-input-surface")!;
  expect([surface.width, surface.height]).toEqual([368, 106]);
  expect(surface.clipped).toBe(false);
  const toolbar = app.layout("id:message-input-toolbar")!;
  expect([toolbar.width, toolbar.height]).toEqual([348, 28]);
  expect(toolbar.clipped).toBe(false);
  expect(app.layout("id:message-input-attach-button")!.width).toBe(27);
  const model = app.layout("id:combined-model-selector >> text:Claude Sonnet 5.5")!;
  expect(model.clipped).toBe(false);
  expect(model.height).toBeLessThanOrEqual(22);
  const pill = app.layout("id:combined-model-selector")!;
  expect(pill.clipped).toBe(false);
  expect(pill.height).toBe(28);
  expect(pill.x + pill.width).toBeLessThanOrEqual(toolbar.x + toolbar.width + 1);
  expect(model.x + model.width).toBeLessThanOrEqual(pill.x + pill.width);
  expect(app.spanStyle("id:combined-model-selector >> text:Claude Sonnet 5.5").fontSize).toBe(15.5);
});

test("the wide launcher's Host and Project triggers rest as quiet boxes: surface1, radius 8, secondary values, 28 tall", async () => {
  using app = await openNew();
  for (const id of ["host-picker-trigger", "new-workspace-project-picker-trigger"]) {
    expect(app.layout(`id:${id}`)!.height).toBe(28);
    expect(app.viewStyle(`id:${id}`)?.backgroundColor).toBe("#202020ff");
    expect(app.viewStyle(`id:${id}`)?.cornerRadii).toEqual(Array(4).fill(RADIUS.control));
  }
  const normalize = (color: string) => {
    const hex = color.toLowerCase();
    return hex.length === 9 ? hex.slice(0, 7) : hex;
  };
  expect(normalize(app.spanStyle("id:host-picker-trigger >> text:studio").color)).toBe("#b2b2b2");
  expect(normalize(app.spanStyle("id:new-workspace-project-picker-trigger >> text:Aurora").color)).toBe("#b2b2b2");
});

test("the wide launcher centers the whole form with only the header balance below it", async () => {
  using app = await openNew();
  const form = app.layout("id:new-workspace-form")!;
  const title = app.layout("id:new-workspace-title")!;
  const composer = app.layout("id:message-input-surface")!;
  const center = (title.y + composer.y + composer.height) / 2;
  // ComposerDock centers the group in the space remaining after the 44 pt header balance plus 24 pt.
  expect(Math.abs(center - (form.y + (form.height - 68) / 2))).toBeLessThan(1);
});

test("the launcher's composer and fields use the session dock column: centred on the Mac, 8 pt inset on the phone", async () => {
  const mac = await openNew();
  const form = mac.layout("id:new-workspace-form")!;
  const composer = mac.layout("id:message-input-surface")!;
  const fields = mac.layout("id:new-workspace-ref-picker-row")!;
  const title = mac.layout("id:new-workspace-title")!;
  const column = Math.min(CONTENT_MAX_WIDTH, form.width - 32);
  expect(composer.width).toBe(column);
  expect(fields.width).toBe(column);
  expect(Math.abs(composer.x + composer.width / 2 - (form.x + form.width / 2))).toBeLessThan(1);
  expect(title.x).toBe(fields.x);
  mac.dispose();

  using phone = await openPhone();
  const phoneForm = phone.layout("id:new-workspace-form")!;
  const phoneComposer = phone.layout("id:message-input-surface")!;
  const phoneFields = phone.layout("id:new-workspace-ref-picker-row")!;
  expect(phoneComposer.x - phoneForm.x).toBe(8);
  expect(phoneComposer.width).toBe(phoneForm.width - 16);
  expect(phoneFields.x).toBe(phoneComposer.x);
  expect(phoneFields.width).toBe(phoneComposer.width);
});

test("the launcher's composer and fields follow the chat width setting at every width, Full window included", async () => {
  const choices = [["standard", 900], ["wide", 1040], ["wider", 1240], ["full", null]] as const;
  for (const wide of [700, 900, 1100, 1280, 1600, 2560]) {
    for (const [chatWidth, cap] of choices) {
      using app = await open(ENTRY, {
        ...WINDOW,
        width: wide,
        height: 900,
        storage: { [ROUTE_KEY]: "new", "@hoorse:app-settings": JSON.stringify({ chatWidth }) },
      });
      await app.waitFor("id:workspace-create-submit");
      await app.waitFor("id:message-input-surface");
      const form = app.layout("id:new-workspace-form")!;
      const composer = app.layout("id:message-input-surface")!;
      const fields = app.layout("id:new-workspace-ref-picker-row")!;
      const title = app.layout("id:new-workspace-title")!;
      const available = form.width - 32;
      const width = cap === null ? available : Math.min(cap, available);
      const x = form.x + 16 + (available - width) / 2;
      expect([composer.x, composer.width]).toEqual([x, width]);
      expect([fields.x, fields.width]).toEqual([x, width]);
      expect(title.x).toBe(composer.x);
    }
  }
  for (const [chatWidth, cap] of choices) {
    using app = await open(ENTRY, {
      platform: "ios",
      width: 1194,
      height: 834,
      safeArea: { top: 24, bottom: 20 },
      storage: { [ROUTE_KEY]: "new", "@hoorse:app-settings": JSON.stringify({ chatWidth }) },
    });
    await app.waitFor("id:launch-cover", { state: "gone" });
    await app.waitFor("id:workspace-create-submit");
    await app.waitFor("id:message-input-surface");
    const form = app.layout("id:new-workspace-form")!;
    const composer = app.layout("id:message-input-surface")!;
    const available = form.width - 32;
    const width = cap === null ? available : Math.min(cap, available);
    expect([composer.x - form.x, composer.width]).toEqual([16 + (available - width) / 2, width]);
  }
});

test("the project picker's rows are 44 tall on the phone", async () => {
  using app = await openPhone();
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("id:new-workspace-project-picker-option-srv_fixture:prj_lab");
  const row = app.layout("id:new-workspace-project-picker-option-srv_fixture:prj_lab")!;
  expect(row.height).toBeGreaterThanOrEqual(44);
  // A phone sheet's rows carry no Hide control either.
  expect(app.count("id:new-workspace-project-picker-hide-prj_lab")).toBe(0);
  expect(app.accessibility("id:new-workspace-project-picker-option-srv_fixture:prj_aurora")?.selected).toBe(true);
});

test("the wide launcher shows the selected project's MCP servers above Create", async () => {
  using app = await openNew();
  await app.waitFor("label:MCP servers, 2 of 3 on");
  const rail = app.layout("id:new-session-mcp-rail")!;
  const composer = app.layout("id:message-input-surface")!;
  expect(composer.y - rail.y - rail.height).toBe(10);
  await app.press("id:composer-mcp-pill");
  await app.waitFor("id:mcp-toggle-github");
});

test("Create with a first prompt creates the session in the project, sends it and opens the session", async () => {
  using app = await openNew();
  await app.press("id:mode-control");
  await app.press("text:Ask");
  await app.type("id:message-input", "Sketch the retry budget");
  await app.keyboard.press("enter");
  const create = await waitForCall(app, "POST", "/api/session");
  expect(JSON.stringify(create)).toContain(`${HOME}/code/aurora`);
  expect(create.body?.title).toBe(undefined);
  expect(create.body?.permissions).toEqual([{ action: "*", resource: "*", effect: "ask" }]);
  const prompt = await waitForCall(app, "POST", PROMPT);
  expect(prompt.body?.text).toBe("Sketch the retry budget");
  await app.waitFor("id:dev-session-screen");
  await app.waitFor("text:› Sketch the retry budget");
});

test("# lists the picked project's issues and pull requests, and the first prompt carries the address of the pick", async () => {
  const pull = { repo: "acme/aurora", number: 671, kind: "pr", state: "open", title: "Fix the login redirect", url: "https://github.com/acme/aurora/pull/671" };
  using app = await openWith({ "@hoorse:dev/composer-hash": JSON.stringify({ items: [pull] }) });
  await app.waitFor("id:workspace-create-submit");
  await app.type("id:message-input", "Fix #");
  const row = "id:composer-autocomplete-option-acme/aurora#671";
  await app.waitFor(row);
  // The project's folder on the host is read: the draft has no session yet.
  const search = await waitForCall(app, "POST", "/api/rpc/opencode-improved/work.search");
  expect(search.body).toEqual({ input: { folder: `${HOME}/code/aurora`, query: "" } });
  await app.press(row);
  await app.waitUntil(() => app.value("id:message-input") === "Fix #671 ");
  await app.type("id:message-input", "please");
  await app.keyboard.press("enter");
  const prompt = await waitForCall(app, "POST", PROMPT);
  expect(prompt.body?.text).toBe("Fix #671 (https://github.com/acme/aurora/pull/671) please");
  // A pick carries its address: nothing is looked up.
  expect(find(app, "POST", "/api/rpc/opencode-improved/work.resolve").length).toBe(0);
});

test("Create with an empty prompt creates the session and sends nothing", async () => {
  using app = await openNew();
  await app.type("id:new-session-title-input", "   ");
  await app.press("id:workspace-create-submit");
  expect((await waitForCall(app, "POST", "/api/session")).body?.title).toBe(undefined);
  await app.waitFor("id:dev-session-screen");
  expect(find(app, "POST", PROMPT).length).toBe(0);
});

test("the project picker: search, pick another project; Add project opens the flow and sets the chosen folder", async () => {
  const app = await openNew();
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("text:Add project");
  await app.waitFor("id:new-workspace-project-picker-option-srv_fixture:prj_lab");
  await app.type("id:new-workspace-project-picker-search", "harb");
  await app.waitFor("text:Signal Lab", { state: "gone" });
  await app.press("text:harbor-api");
  await app.waitUntil(() => app.texts().includes("harbor-api"));
  await app.type("id:message-input", "Check the API");
  await app.keyboard.press("enter");
  const create = await waitForCall(app, "POST", "/api/session");
  expect(JSON.stringify(create)).toContain(`${HOME}/code/harbor-api`);
  app.dispose();

  // Add project: the flow opens on this host's methods; the folder chosen there becomes the form's.
  using again = await openNew();
  await again.waitUntil(() => again.texts().includes("Aurora"));
  await again.keyboard.press("mod+n");
  await again.waitFor("id:new-workspace-project-picker-search");
  await again.type("id:new-workspace-project-picker-search", "no-matching-project");
  await again.waitFor("text:No projects available.");
  await again.waitFor("id:new-workspace-project-picker-add-project");
  expect(again.shows("id:new-workspace-project-picker-add-project >> text:⌘O")).toBe(true);
  await again.press("id:new-workspace-project-picker-add-project");
  await again.waitFor("id:add-project-flow");
  await again.press("id:add-project-flow-method-directory-search");
  await again.waitFor("id:add-project-flow-page-directory-search");
  await again.type("id:add-project-flow-input", "harb");
  const harbor = `id:add-project-flow-path-${encodeURIComponent(`${HOME}/code/harbor-api`)}`;
  await again.waitFor(harbor);
  await again.press(harbor);
  await again.waitFor("id:add-project-flow", { state: "gone" });
  await again.waitUntil(() => again.texts().includes("harbor-api"));
  expect(again.count("id:new-workspace-screen")).toBe(1);
  await again.type("id:message-input", "Check the API");
  await again.keyboard.press("enter");
  const created = await waitForCall(again, "POST", "/api/session");
  expect(JSON.stringify(created)).toContain(`${HOME}/code/harbor-api`);
});

test("the project picker's search takes the focus on opening (autoFocus alone)", async () => {
  using app = await openNew();
  await app.press("id:new-workspace-project-picker-trigger");
  await app.waitFor("id:new-workspace-project-picker-search");
  // No app.type: "h" lands in the search only if the field itself has the focus.
  await app.keyboard.press("h");
  await app.waitUntil(() => app.value("id:new-workspace-project-picker-search") === "h");
  expect(app.value("id:new-workspace-project-picker-search")).toBe("h");
});

test("a failed inspection of an unlisted folder shows Retry and keeps that folder selected", async () => {
  using app = await open("../add-project/dev/Entry.tsx", {
    ...WINDOW,
    storage: {
      "@hoorse:dev/add-project-route": "new",
      "@hoorse:dev/add-project-inspection": `${HOME}/notes`,
    },
  });
  await app.waitFor("id:new-workspace-screen");
  await app.waitFor("id:new-session-project-error");
  expect(app.texts()).toContain("Could not inspect this project");
  expect(app.texts()).toContain("Fixture inspection failed");
  await app.press("id:new-session-project-error >> role:button[Retry]");
  await app.waitFor("id:new-session-project-error", { state: "gone" });
  expect(app.texts()).toContain("notes");
  expect(app.enabled("id:workspace-create-submit")).toBe(true);
});

test("the optional title is trimmed; Return takes the focus to the composer", async () => {
  using app = await openNew();
  const title = "id:new-session-title-input";
  const row = app.layout("id:new-session-title-row")!;
  const field = app.layout(title)!;
  expect(field.height).toBe(28);
  expect(field.x).toBe(row.x);
  expect(app.layout("id:new-workspace-ref-picker-row")!.y - (row.y + row.height)).toBe(8);
  await app.type(title, "  Retry plan  ");
  expect(app.viewStyle(title)?.backgroundColor).toBe("#202020ff");
  await app.keyboard.press("enter");
  await app.waitFor("id:message-input-focus-hint", { state: "gone" });
  expect(find(app, "POST", "/api/session")).toEqual([]);
  await app.keyboard.press("x");
  expect(app.value("id:message-input")).toBe("x");
  expect(app.value(title)).toBe("  Retry plan  ");
  await app.press("id:workspace-create-submit");
  const create = await waitForCall(app, "POST", "/api/session");
  expect(create.body?.title).toBe("Retry plan");
  await app.waitFor("id:dev-session-screen");
  await app.waitFor("text:Retry plan");
});

test("the host picker retries offline hosts and switches the screen to another, keeping the typed prompt", async () => {
  using app = await openNew();
  await app.type("id:message-input", "Half-written prompt");
  await app.press("id:host-picker-trigger");
  await app.waitFor("id:new-workspace-host-picker-option-local");
  await app.waitFor("id:new-workspace-host-picker-option-buildbox");
  // HostStatusDot: each row's dot is named by its host's status.
  const dot = (id: string) => JSON.stringify(app.accessibility(`id:new-workspace-host-picker-option-${id}`));
  expect(dot("local")).toContain('"label":"Online"');
  await app.waitUntil(() => dot("buildbox").includes('"label":"Online"'));
  await app.press("id:new-workspace-host-picker-option-buildbox");
  await app.waitUntil(() => JSON.parse(app.storage()["@hoorse:app/last-route"] ?? "{}").hostId === "buildbox");
  await app.waitFor("id:new-workspace-screen");
  await app.waitUntil(() => app.value("id:message-input") === "Half-written prompt");
});

test("the New session draft is kept until it is created", async () => {
  const app = await openNew();
  await app.type("id:new-session-title-input", "Do not save this title");
  await app.type("id:message-input", "Draft for later");
  await app.waitUntil(() => Object.entries(app.storage()).some(([key, value]) => key.startsWith("@hoorse:draft:") && value.includes("Draft for later")));
  const storage = app.storage();
  app.dispose();
  using again = await open(ENTRY, { ...WINDOW, storage: { ...storage, "@hoorse:dev/composer-route": "new" } });
  await again.waitFor("id:message-input");
  await again.waitUntil(() => again.value("id:message-input") === "Draft for later");
  expect(again.value("id:new-session-title-input")).toBe("");
});

test("explicit draft ids restore only their own draft on the same host", async () => {
  const key = (id: string) => `@hoorse:draft:${JSON.stringify(["local", `new-workspace:${id}`])}`;
  const checkpoint = (text: string) => JSON.stringify({ state: { text, files: [] }, version: 0 });
  const storage = {
    [key("")]: checkpoint("General draft"),
    [key("draft-a")]: checkpoint("Draft A"),
    [key("draft-b")]: checkpoint("Draft B"),
  };
  using app = await open(ENTRY, { ...WINDOW, storage: { ...storage, [ROUTE_KEY]: "new:draft-b" } });
  await app.waitFor("id:message-input");
  await app.waitUntil(() => app.value("id:message-input") === "Draft B");
  await app.type("id:message-input", " updated");
  await app.waitUntil(() => app.storage()[key("draft-b")]?.includes("Draft B updated") === true);
  expect(app.storage()[key("draft-a")]).toBe(storage[key("draft-a")]);
  expect(JSON.parse(app.storage()[key("")]!).state.text).toBe("General draft");
});

test("a transcript fork opens a fresh draft with its file, Agent, model, and permissions", async () => {
  const draftKey = '@hoorse:draft:["local","new-workspace:"]';
  const generalDraft = JSON.stringify({ state: { text: "Unrelated default draft", files: [], selection: null }, version: 0 });
  using app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      [ROUTE_KEY]: "session:ses_fx_timeline",
      [draftKey]: generalDraft,
      "@hoorse:dev/composer-catalog": "extended",
      "@hoorse:dev/composer-session-actions": "true",
    },
  });
  await app.waitUntil(() => app.enabled("id:dev-fork-transcript"));
  await app.press("id:dev-fork-transcript");
  await app.waitFor("id:composer-file-attachment-pill");
  await app.waitFor("text:Chat history.txt");
  await app.waitFor("label:Select model (Claude Opus 5.5)");
  await app.waitFor("label:Select agent mode (Ask)");
  const shown = JSON.parse(app.storage()["@hoorse:dev/composer-shown-route"] ?? "{}");
  expect(shown).toMatchObject({ kind: "new", hostId: "local", folder: `${HOME}/code/harbor-api` });
  expect(shown.draftId).toMatch(/^draft_/);
  expect(app.value("id:message-input")).toBe("");
  expect(app.storage()[draftKey]).toBe(generalDraft);
  await app.press("id:workspace-create-submit");
  const create = await waitForCall(app, "POST", "/api/session");
  expect(create.body).toMatchObject({
    agent: "reviewer",
    model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" },
    permissions: [{ action: "*", resource: "*", effect: "ask" }],
  });
  const prompt = await waitForCall(app, "POST", PROMPT);
  const files = prompt.body?.files as { name: string; uri: string }[];
  expect(files.map((file) => file.name)).toEqual(["Chat history.txt"]);
  expect(files[0]?.uri.startsWith("data:text/plain;base64,")).toBe(true);
  await app.waitFor("id:dev-session-screen");
  expect(app.storage()[draftKey]).toBe(generalDraft);
});

test("a rejected Create leaves the title and prompt in the launcher and shows the error above the editor", async () => {
  using app = await openWith({ "@hoorse:dev/composer-fail-create": "session" });
  await app.type("id:new-session-title-input", "Retry plan");
  await app.type("id:message-input", "Keep the first prompt");
  await app.press("id:workspace-create-submit");
  await app.waitFor("id:new-workspace-error");
  expect(app.accessibility("id:new-workspace-error")?.role).toBe("alert");
  expect(app.texts()).toContain("Session creation failed.");
  expect(app.layout("id:new-workspace-error")!.y).toBeLessThan(app.layout("id:message-input-surface")!.y);
  expect(app.value("id:new-session-title-input")).toBe("Retry plan");
  expect(app.value("id:message-input")).toBe("Keep the first prompt");
  expect(find(app, "POST", PROMPT)).toEqual([]);
  await app.type("id:new-session-title-input", " adjusted");
  await app.waitFor("id:new-workspace-error", { state: "gone" });
  await app.press("id:workspace-create-submit");
  await app.waitFor("text:› Keep the first prompt");
  expect(find(app, "POST", "/api/session").at(-1)?.body?.title).toBe("Retry plan adjusted");
});

test("a failed first prompt can retry in the created session without creating it again", async () => {
  using app = await openWith({ "@hoorse:dev/composer-fail-create": "prompt" });
  await app.type("id:message-input", "Keep the first prompt");
  await app.press("id:workspace-create-submit");
  await app.waitFor("id:dev-session-screen");
  await app.waitFor("text:First prompt was refused.");
  expect(app.count("id:composer-send-error")).toBe(1);
  expect(app.value("id:message-input")).toBe("Keep the first prompt");
  await app.press("id:message-input-send-button");
  await app.waitFor("text:› Keep the first prompt");
  expect(find(app, "POST", "/api/session").length).toBe(1);
  const prompts = find(app, "POST", PROMPT);
  expect(prompts.length).toBe(2);
  expect(prompts[0]?.path).toBe(prompts[1]?.path);
  expect(prompts[0]?.body?.id).toBe(prompts[1]?.body?.id);
});

const PREFS_KEY = "@hoorse:new-session-preferences";
const seedPrefs = (selections: Record<string, unknown>) => JSON.stringify({ selections });
const savedPrefs = (app: App) => JSON.parse(app.storage()[PREFS_KEY] ?? "{}") as { selections?: Record<string, { agent?: string; model?: { providerID: string; id: string; variant?: string } | null }> };

test("the launcher opens on the Agent/model last chosen on this host, and Create saves the choice it created with", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      ...WINDOW.storage,
      [PREFS_KEY]: seedPrefs({ local: { agent: "plan", model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "max" } } }),
    },
  });
  await app.waitFor("id:new-workspace-screen");
  await app.press("id:workspace-create-submit");
  const create = await waitForCall(app, "POST", "/api/session");
  expect(create.body?.agent).toBe("plan");
  expect(create.body?.model).toEqual({ providerID: "anthropic", id: "claude-opus-5-5", variant: "max" });
  await app.waitFor("id:dev-session-screen");
  app.dispose();

  // No saved choice: Create saves the resolved defaults for the next launch.
  using fresh = await openNew();
  await fresh.press("id:workspace-create-submit");
  await waitForCall(fresh, "POST", "/api/session");
  await fresh.waitUntil(() => savedPrefs(fresh).selections?.local?.model?.id === "claude-sonnet-5-5");
  expect(savedPrefs(fresh).selections?.local?.agent).toBe("build");
});

test("picking a model in the launcher saves it for this host at once", async () => {
  using app = await openNew();
  await app.press("id:combined-model-selector");
  await app.waitFor("id:model-row-anthropic-claude-opus-5-5");
  await app.press("id:model-row-anthropic-claude-opus-5-5");
  await app.waitFor("id:model-picker", { state: "gone" });
  await app.waitUntil(() => savedPrefs(app).selections?.local?.model?.id === "claude-opus-5-5");
});

test("a remembered Agent the host no longer has is dropped, not sent", async () => {
  using app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      ...WINDOW.storage,
      [PREFS_KEY]: seedPrefs({ local: { agent: "removed-agent", model: { providerID: "anthropic", id: "claude-haiku-5-5" } } }),
    },
  });
  await app.waitFor("id:new-workspace-screen");
  await app.press("id:workspace-create-submit");
  const create = await waitForCall(app, "POST", "/api/session");
  expect(create.body?.agent).toBe("build");
  expect((create.body?.model as { id?: string })?.id).toBe("claude-haiku-5-5");
});

test("a Create that fails after leaving the launcher reports the error as a toast", async () => {
  using app = await openWith({ "@hoorse:dev/composer-fail-create": "session",
      "@hoorse:dev/composer-fail-create-delay": "3000" });
  await app.waitFor("id:new-workspace-screen");
  await app.press("id:workspace-create-submit");
  // The dev delay navigates away from the launcher halfway through (Entry.tsx), as a user
  // leaving while Create is pending would: the hidden form's error cannot surface inline.
  await app.waitFor("id:toast", { timeout: 10_000 });
  expect(app.texts()).toContain("Session creation failed.");
});

test("Create starts with POST /api/session after opening on an old model catalog", async () => {
  using app = await openWith({ "@hoorse:dev/composer-stale-catalog": "true" });
  await app.waitFor("label:Select model (Claude Sonnet 5.5)");
  await app.waitFor("label:MCP servers, 2 of 3 on");
  const before = calls(app);
  await app.press("id:workspace-create-submit");
  await waitForCall(app, "POST", "/api/session");
  expect(calls(app)[before.length]).toMatchObject({ method: "POST", path: "/api/session" });
  // Warming the cache isn't enough: opening the launcher must refresh the old verification.
  expect(before.filter((call) => call.path.endsWith("/catalog.model.list")).length).toBeGreaterThan(2);
});

test("a failed preferences save toasts and still creates the session", async () => {
  using app = await openWith({ "@hoorse:dev/composer-pref-write": "reject" });
  await app.waitFor("id:workspace-create-submit");
  await app.press("id:workspace-create-submit");
  await app.waitFor("text:Fixture: preferences storage is full.");
  expect(app.shows("id:toast")).toBe(true);
  await waitForCall(app, "POST", "/api/session");
  await app.waitFor("id:dev-session-screen");
});

test("Create waits for an unread Agent list and falls back when the saved Agent is gone", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: {
    ...WINDOW.storage,
    "@hoorse:dev/composer-agent-read": "delayed",
    [PREFS_KEY]: seedPrefs({ local: { agent: "removed-agent" } }),
  } });
  await app.waitFor("id:workspace-create-submit");
  await app.press("id:workspace-create-submit");
  expect((await waitForCall(app, "POST", "/api/session")).body?.agent).toBe("build");
});

test("Create leaves Agent to the host if the Agent catalog is unavailable", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: {
    ...WINDOW.storage,
    "@hoorse:dev/composer-agent-read": "offline",
    [PREFS_KEY]: seedPrefs({ local: { agent: "removed-agent" } }),
  } });
  await app.waitFor("id:workspace-create-submit");
  await app.press("id:workspace-create-submit");
  expect((await waitForCall(app, "POST", "/api/session")).body?.agent).toBe(undefined);
});

test("a typed folder-missing catalog error moves the launcher to a live project", async () => {
  using app = await openWith({ "@hoorse:dev/composer-missing-catalog-folder": "true" });
  const label = "id:new-workspace-project-picker-trigger";
  await app.waitFor(label);
  await app.waitUntil(() => app.shows(`${label} >> text:harbor-api`));
  expect(app.shows("id:new-session-project-error")).toBe(false);
  await app.type("id:message-input", "keep the prompt");
  await app.press("id:workspace-create-submit");
  const create = await waitForCall(app, "POST", "/api/session");
  expect(create.body?.location).toEqual({ directory: `${HOME}/code/harbor-api` });
  expect((await waitForCall(app, "POST", PROMPT)).body?.text).toBe("keep the prompt");
});

test("Create stops waiting for a stalled catalog after 1.5 seconds", async () => {
  using app = await open(ENTRY, {
    ...WINDOW,
    clock: {},
    storage: {
      ...WINDOW.storage,
      "@hoorse:dev/composer-agent-read": "pending",
      [PREFS_KEY]: seedPrefs({ local: { agent: "removed-agent", model: { providerID: "anthropic", id: "claude-haiku-5-5" } } }),
    },
  });
  await app.waitFor("label:MCP servers, 2 of 3 on");
  const models = /\/catalog\.model\.list$/;
  const modelReads = find(app, "POST", models).length;
  expect(modelReads).toBeGreaterThan(0);
  await app.press("id:workspace-create-submit");
  await app.clock!.runFor(1_000);
  expect(find(app, "POST", "/api/session")).toEqual([]);
  await app.clock!.runFor(500);
  const create = find(app, "POST", "/api/session")[0];
  expect(create?.body?.location).toEqual({ directory: `${HOME}/code/aurora` });
  expect(create?.body?.agent).toBe(undefined);
  expect(create?.body?.model).toBe(undefined);
  expect(find(app, "POST", models).length).toBe(modelReads);
});

test("on a phone the host picker rows are 44 pt tall; on the Mac they stay 36", async () => {
  for (const [width, height] of [[411, 923], [384, 832]] as const) {
    using app = await openPhone(width, height, 40_000);
    await app.press("id:host-picker-trigger");
    await app.waitFor("id:new-workspace-host-picker-option-local");
    for (const id of ["new-workspace-host-picker-option-local", "new-workspace-host-picker-option-buildbox"]) {
      expect(app.layout(`id:${id}`)!.height).toBeGreaterThanOrEqual(44);
    }
  }
  using mac = await open(ENTRY, { ...WINDOW, width: 1280, height: 800 });
  await mac.waitFor("id:workspace-create-submit");
  await mac.waitFor("id:host-picker-trigger");
  await mac.press("id:host-picker-trigger");
  await mac.waitFor("id:new-workspace-host-picker-option-local");
  const picker = mac.layout("id:host-picker")!;
  const local = mac.layout("id:new-workspace-host-picker-option-local")!;
  const buildbox = mac.layout("id:new-workspace-host-picker-option-buildbox")!;
  // The Mac picker keeps its pre-touch-rows geometry: 116 tall, 36 rows on a 36 pitch, flush with the popover.
  expect([picker.width, picker.height]).toEqual([198, 116]);
  expect(local.height).toBe(36);
  expect(buildbox.y - local.y).toBe(36);
  expect(local.x).toBe(picker.x);
});

// New worktree: OpenCode's worktree.create for the chosen project, then the session in the folder it returns.
test("New worktree creates a worktree for the project first, then starts the session in it", async () => {
  using app = await openNew();
  await app.waitFor("id:new-session-worktree-toggle");
  expect(app.accessibility("id:new-session-worktree-toggle")?.label).toBe("New worktree");
  expect(app.shows("id:new-session-worktree-name")).toBe(false);
  await app.press("id:new-session-worktree-toggle");
  await app.waitFor("id:new-session-worktree-name");
  // A desktop chip and its name field keep the 28 pt press floor and the 12 pt type floor.
  expect(app.layout("id:new-session-worktree-toggle")!.height).toBeGreaterThanOrEqual(28);
  expect(app.layout("id:new-session-worktree-name")!.height).toBeGreaterThanOrEqual(28);
  await app.type("id:new-session-worktree-name", "retry-budget");
  await app.type("id:message-input", "Sketch the retry budget");
  await app.keyboard.press("enter");
  const worktree = await waitForCall(app, "POST", "/api/worktree");
  expect(worktree.body).toEqual({ projectID: "prj_aurora", name: "retry-budget" });
  const create = await waitForCall(app, "POST", "/api/session");
  expect(JSON.stringify(create.body)).toContain(`${HOME}/code/aurora-worktrees/retry-budget`);
  const order = calls(app).map((call) => `${call.method} ${call.path}`);
  expect(order.indexOf("POST /api/worktree")).toBeLessThan(order.indexOf("POST /api/session"));
  expect((await waitForCall(app, "POST", PROMPT)).body?.text).toBe("Sketch the retry budget");
  await app.waitFor("id:dev-session-screen");
});

test("New worktree without a name lets OpenCode name it", async () => {
  using app = await openNew();
  await app.press("id:new-session-worktree-toggle");
  await app.waitFor("id:new-session-worktree-name");
  await app.press("id:workspace-create-submit");
  expect((await waitForCall(app, "POST", "/api/worktree")).body).toEqual({ projectID: "prj_aurora" });
  await waitForCall(app, "POST", "/api/session");
  await app.waitFor("id:dev-session-screen");
});

test("a failed worktree create shows OpenCode's error above the editor and creates no session", async () => {
  using app = await openWith({ "@hoorse:dev/composer-fail-create": "worktree" });
  await app.press("id:new-session-worktree-toggle");
  await app.type("id:message-input", "Keep the first prompt");
  await app.press("id:workspace-create-submit");
  await app.waitFor("id:new-workspace-error");
  expect(app.texts()).toContain("Project start command failed: bun install exited with 1");
  expect(find(app, "POST", "/api/session")).toEqual([]);
  expect(app.value("id:message-input")).toBe("Keep the first prompt");
  // The choice stays on for the retry, which goes through.
  await app.press("id:workspace-create-submit");
  await waitForCall(app, "POST", "/api/session");
  expect(find(app, "POST", "/api/worktree").length).toBe(2);
});

test("a daemon without the worktree route says to update Hoorse on the host", async () => {
  using app = await openWith({ "@hoorse:dev/composer-fail-create": "worktree-outdated" });
  await app.press("id:new-session-worktree-toggle");
  await app.press("id:workspace-create-submit");
  await app.waitFor("id:new-workspace-error");
  expect(app.texts()).toContain("Update Hoorse on this host to create worktrees.");
  expect(find(app, "POST", "/api/session")).toEqual([]);
});

test("New worktree on a phone is a full-width 44 pt row", async () => {
  using app = await openPhone(390, 844);
  await app.waitFor("id:new-session-worktree-toggle");
  expect(app.layout("id:new-session-worktree-toggle")!.height).toBeGreaterThanOrEqual(44);
  await app.press("id:new-session-worktree-toggle");
  await app.waitFor("id:new-session-worktree-name");
  expect(app.layout("id:new-session-worktree-name")!.height).toBeGreaterThanOrEqual(44);
});
