// Headless tests of the settings frame and the Appearance, About and Shortcuts pages, on the Mac and on
// the phone and iPad layouts (the compact stack, the wide split view).
//   nsh test src/features/settings/dev/settings.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { isDeviceOptionRejection } from "../../../testing/device-options";
import { dropdownTriggerHitSlop, resolveIconButtonHitSlop, settingsFieldHitSlop } from "../../../ui";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const at = (page: string, hostId?: string) => ({
  ...WINDOW,
  storage: { "@hoorse:dev/settings-route": JSON.stringify(hostId ? { kind: "settings", page, hostId } : { kind: "settings", page }) },
});
const settings = (app: { storage(): Record<string, string> }) => JSON.parse(app.storage()["@hoorse:app-settings"] ?? "{}");

test("the frame: sidebar groups, Back, the detail title and the device pages", async () => {
  // Saved General and sidebar display settings are seeded too: retired, they change nothing on load.
  const base = at("appearance");
  const savedDevice = JSON.stringify({ sendShortcut: "mod-enter", sendBehavior: "queue", autoExpandReasoning: true, chatDisplay: "collapseTurns", chatOutlineEnabled: false, sidebarWorkspaceTrailing: "diff" });
  using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app/device-settings": savedDevice } });
  await app.waitFor("id:settings-screen");
  const texts = app.texts();
  for (const label of ["Back", "This device", "Saved hosts", "Appearance", "Shortcuts", "Notifications", "Logs", "About", "Host"]) {
    expect(texts).toContain(label);
  }
  for (const label of ["Projects", "Models", "MCP servers", "Devices"]) expect(texts).toContain(label);
  // General, the host's Overview (merged into Saved hosts) and Subscriptions (removed) are not pages any more.
  expect(app.count("id:settings-section-general")).toBe(0);
  expect(app.count("id:settings-host-section-host")).toBe(0);
  expect(app.count("id:settings-host-section-subscriptions")).toBe(0);
  expect(app.count("id:settings-host-section-agents")).toBe(0);
  // Settings › Sidebar is gone.
  expect(app.count("id:settings-section-sidebar")).toBe(0);
  expect(app.accessibility("id:settings-section-appearance")?.selected).toBe(true);
  expect(app.layout("id:settings-sidebar")?.width).toBe(320);
  expect((app.layout("id:settings-detail-pane")?.width ?? 0) >= 400).toBe(true);
  // The Host switcher reads as a dropdown: it carries the standard trailing chevron.
  expect(app.shows("id:settings-host-picker-chevron")).toBe(true);
  // The version moved to About.
  expect(app.texts()).not.toContain("App version");
  await app.press("id:settings-section-about");
  await app.waitFor("id:settings-about-app-version");
  expect(app.texts()).toContain("CONNECTED HOSTS");
});

test("host pages scope to the picker's host; the picker switches host and adds hosts", async () => {
  using app = await open(ENTRY, at("hosts"));
  await app.waitFor("id:settings-host-picker");
  await app.press("id:settings-host-section-models");
  // Models has no page yet (core lacks the provider APIs): the detail shows its title over an empty body.
  await app.waitUntil(() => app.texts().filter((t) => t === "Models").length === 2);
  expect(app.accessibility("id:settings-host-section-models")?.selected).toBe(true);
  expect(app.count("id:settings-section-general")).toBe(0);
  await app.press("id:settings-host-picker");
  await app.waitFor("id:settings-host-picker-item-buildbox");
  expect(app.texts()).toContain("Add host");
  await app.press("id:settings-host-picker-item-buildbox");
  await app.waitUntil(() => app.texts().includes("Build box"));
  // Still Models, now for the other host.
  expect(app.accessibility("id:settings-host-section-models")?.selected).toBe(true);
  await app.press("id:settings-host-picker");
  // Add host opens Direct connection at once: no method dialog (Remote SSH is gone).
  await app.press("id:settings-add-host");
  await app.waitFor("id:direct-host-submit");
  expect(app.count("id:add-host-method-direct")).toBe(0);
});

test("an unknown host shows Host not found", async () => {
  using app = await open(ENTRY, at("models", "nope"));
  await app.waitFor("id:settings-host-not-found");
  const card = app.layout("id:settings-host-not-found")!;
  const message = app.layout("text:Host not found")!;
  expect(card.height - message.height).toBe(34); // 16 pt padding and a 1 pt border on both sides
  expect(app.texts()).not.toContain("This host is not saved on this device.");
});

test("Back leaves settings", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.press("id:settings-back-to-workspace");
  await app.waitUntil(() => !app.shows("id:settings-screen"));
});

test("the Settings search button keeps its 20 pt frame on the Mac and takes 4 pt of slop to 28", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:settings-search");
  const search = app.layout("id:settings-search")!;
  expect([search.width, search.height]).toEqual([20, 20]);
  // IconButton's own default: a small pointer frame takes 4 a side; touch (44) takes none.
  expect(resolveIconButtonHitSlop("pointer", "small")).toBe(4);
  expect(resolveIconButtonHitSlop("touch", "small")).toBeUndefined();
});

test("the Settings search icon uses the toolbar's 300 ms tooltip delay", async () => {
  using app = await open(ENTRY, { ...at("hosts"), clock: {} });
  await app.waitFor("id:settings-search");
  await app.hover("id:settings-search");
  await app.clock!.runFor(250);
  expect(app.shows("text:Search")).toBe(false);
  await app.clock!.runFor(100);
  expect(app.shows("text:Search")).toBe(true);
});

test("Appearance: the theme menu lists the presets with separators and switches theme; the retired pickers are gone", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-theme-trigger");
  await app.waitFor("id:appearance-preview");
  // The Layout and Highlight pickers are gone; the font dropdowns, the size fields and the preview stay.
  expect(app.shows("id:appearance-ui-font-trigger")).toBe(true);
  expect(app.shows("id:appearance-code-font-trigger")).toBe(true);
  expect(app.shows("id:appearance-content-width")).toBe(false);
  expect(app.shows("id:appearance-syntax-trigger")).toBe(false);
  expect(app.texts()).toContain("Readable content and code preview");
  expect(app.texts()).not.toContain("Content width");
  expect(app.texts()).not.toContain("Highlight theme");
  expect(app.accessibility("id:appearance-theme-trigger")?.label).toBe("Theme: Monokai Pro Darker");
  await app.press("id:appearance-theme-trigger");
  await app.waitFor("id:appearance-theme-option-dark");
  for (const label of ["Dark", "Monokai Pro", "Monokai Pro Dark", "Monokai Pro Darker", "Monokai Pro Even Darker", "Monokai Pro Darkest"]) {
    expect(app.texts()).toContain(label);
  }
  for (const label of ["Monokai Pro Machine", "Monokai Pro Octagon", "Monokai Pro Ristretto", "Monokai Pro Spectrum"]) {
    expect(app.texts()).not.toContain(label);
  }
  // Every theme, Dark included, shows the same mark: its page disc with a centred accent dot.
  for (const name of ["dark", "monokaiPro", "monokaiProDark", "monokaiDarker", "monokaiEvenDarker", "monokaiDarkest"]) {
    expect(app.shows(`id:theme-swatch-${name}`)).toBe(true);
    expect(app.shows(`id:theme-swatch-dot-${name}`)).toBe(true);
  }
  // The dot is each theme's bright accent, so Dark's green reads on its dark disc (Monokai stays yellow).
  expect(app.viewStyle("id:theme-swatch-dot-dark")?.backgroundColor).toBe("#7ccba0ff");
  expect(app.viewStyle("id:theme-swatch-dot-monokaiPro")?.backgroundColor).toBe("#ffd866ff");
  expect(app.viewStyle("id:theme-swatch-dot-monokaiProDark")?.backgroundColor).toBe("#ffd866ff");
  expect(app.shows("id:appearance-theme-option-obsidian")).toBe(false);
  expect(app.texts()).not.toContain("Obsidian");
  await app.press("id:appearance-theme-option-monokaiPro");
  await app.waitUntil(() => app.accessibility("id:appearance-theme-trigger")?.label === "Theme: Monokai Pro");
  await app.waitUntil(() => settings(app).theme === "monokaiPro");
});

test("Appearance: the Interface and Code font dropdowns sit above the sizes, on Default on a fresh install", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-ui-font-trigger");
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Default (SF Pro)");
  expect(app.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: Default (SF Mono)");
  const top = (id: string) => app.layout(`id:${id}`)?.y ?? 0;
  expect(top("appearance-ui-font-row") < top("appearance-code-font-row")).toBe(true);
  expect(top("appearance-code-font-row") < top("appearance-ui-size-row")).toBe(true);
  await app.press("id:appearance-ui-font-trigger");
  await app.waitFor("id:appearance-ui-font-option-inter");
  expect(app.shows("id:appearance-ui-font-option-default")).toBe(true);
  expect(app.shows("id:appearance-ui-font-option-geist")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:appearance-ui-font-option-inter", { state: "gone" });
  await app.press("id:appearance-code-font-trigger");
  await app.waitFor("id:appearance-code-font-option-geist-mono");
  expect(app.shows("id:appearance-code-font-option-default")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:appearance-code-font-option-geist-mono", { state: "gone" });
  expect(settings(app)).toEqual({});
});

test("Appearance: the Chat width menu sits under the size rows, saves per device and survives a reload", async () => {
  const base = at("appearance");
  const app = await open(ENTRY, base);
  await app.waitFor("id:appearance-chat-width-trigger");
  expect(app.accessibility("id:appearance-chat-width-trigger")?.label).toBe("Chat width: Standard");
  const top = (id: string) => app.layout(`id:${id}`)?.y ?? 0;
  expect(top("appearance-content-size-row") < top("appearance-chat-width-row")).toBe(true);
  await app.press("id:appearance-chat-width-trigger");
  await app.waitFor("id:appearance-chat-width-option-wider");
  for (const label of ["Standard", "Wide", "Wider", "Full window"]) expect(app.texts()).toContain(label);
  await app.press("id:appearance-chat-width-option-wider");
  await app.waitUntil(() => settings(app).chatWidth === "wider");
  expect(app.accessibility("id:appearance-chat-width-trigger")?.label).toBe("Chat width: Wider");
  const stored = app.storage()["@hoorse:app-settings"];
  app.dispose();

  using again = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": stored } });
  await again.waitFor("id:appearance-chat-width-trigger");
  expect(again.accessibility("id:appearance-chat-width-trigger")?.label).toBe("Chat width: Wider");
});

const workWidthField = "id:appearance-work-width";

test("Appearance: the Work column width is one percent field under Chat width, 0 by default, saved per device as typed and kept on reload", async () => {
  const base = at("appearance");
  const app = await open(ENTRY, base);
  await app.waitFor(workWidthField);
  expect(app.value(workWidthField)).toBe("0");
  expect(app.shows("text:Work column width")).toBe(true);
  expect(app.shows("text:Extra width over Standard's 240 pt, −17 to 100; 0 is Standard")).toBe(true);
  // One row: no menu, no second Custom row.
  expect(app.count("id:appearance-work-width-trigger")).toBe(0);
  expect(app.count("id:appearance-work-custom-row")).toBe(0);
  const y = (id: string) => app.layout(id)?.y ?? 0;
  expect(y("id:appearance-chat-width-row")).toBeLessThan(y("id:appearance-work-width-row"));
  expect(y("id:appearance-work-width-row")).toBeLessThan(y("id:appearance-sidebar-nav"));
  // Typing saves at once, with no Return: the column follows the number.
  await app.clear(workWidthField);
  await app.type(workWidthField, "60");
  await app.waitUntil(() => settings(app).workWidth === 60);
  expect(app.value(workWidthField)).toBe("60");
  // A number below zero narrows the column.
  await app.clear(workWidthField);
  await app.type(workWidthField, "-10");
  await app.waitUntil(() => settings(app).workWidth === -10);
  expect(app.value(workWidthField)).toBe("-10");
  // 0 is Standard.
  await app.clear(workWidthField);
  await app.type(workWidthField, "0");
  await app.waitUntil(() => settings(app).workWidth === 0);
  // Past the range clamps, and Return shows the saved number.
  await app.clear(workWidthField);
  await app.type(workWidthField, "150");
  await app.submit(workWidthField);
  await app.waitUntil(() => app.value(workWidthField) === "100");
  await app.waitUntil(() => settings(app).workWidth === 100);
  await app.clear(workWidthField);
  await app.type(workWidthField, "-50");
  await app.submit(workWidthField);
  await app.waitUntil(() => app.value(workWidthField) === "-17");
  await app.waitUntil(() => settings(app).workWidth === -17);
  // Letters are dropped.
  await app.clear(workWidthField);
  await app.type(workWidthField, "2x5");
  expect(app.value(workWidthField)).toBe("25");
  await app.waitUntil(() => settings(app).workWidth === 25);
  // An empty field keeps the saved number.
  await app.clear(workWidthField);
  await app.submit(workWidthField);
  await app.waitUntil(() => app.value(workWidthField) === "25");
  expect(settings(app).workWidth).toBe(25);
  // The chat width is its own key: it stays at its default.
  expect(settings(app).chatWidth).toBe("standard");
  await app.clear(workWidthField);
  await app.type(workWidthField, "60");
  await app.submit(workWidthField);
  await app.waitUntil(() => settings(app).workWidth === 60);
  const stored = app.storage()["@hoorse:app-settings"];
  app.dispose();

  using again = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": stored } });
  await again.waitFor(workWidthField);
  expect(again.value(workWidthField)).toBe("60");
});

test("Appearance: a width saved by an earlier build shows as the percent it drew, and a typed number replaces it", async () => {
  const base = at("appearance");
  for (const [saved, shown] of [["standard", "0"], ["narrow", "-17"], ["plus10", "10"], ["plus25", "25"], ["plus40", "40"], ["wide", "40"], ["custom60", "60"], [60, "60"], [-17, "-17"]] as const) {
    using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ workWidth: saved, chatWidth: "wider" }) } });
    await app.waitFor(workWidthField);
    expect(app.value(workWidthField)).toBe(shown);
    expect(app.accessibility("id:appearance-chat-width-trigger")?.label).toBe("Chat width: Wider");
  }
  using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ workWidth: "wide", chatWidth: "wider" }) } });
  await app.waitFor(workWidthField);
  await app.clear(workWidthField);
  await app.type(workWidthField, "12");
  await app.waitUntil(() => settings(app).workWidth === 12);
  expect(settings(app).chatWidth).toBe("wider");
});

test("Appearance: a Work column width unreadable or out of range in storage reads as 0", async () => {
  const base = at("appearance");
  for (const saved of ["huge", "custom150", "custom-4", "custom6.5", "custom", 101, -18, 12.5, null, "60"]) {
    using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ workWidth: saved }) } });
    await app.waitFor(workWidthField);
    expect(app.value(workWidthField)).toBe("0");
  }
});

test("iPad: the Work column width field is the touch settings field, reaching 44 pt through its press slop", async () => {
  const slop = settingsFieldHitSlop("touch")!;
  for (const size of [IPAD, IPAD_LANDSCAPE]) {
    using app = await launch(size, { kind: "settings", page: "appearance" }, { ...NO_FONTS, "@hoorse:app-settings": JSON.stringify({ workWidth: 60 }) });
    await app.waitFor(workWidthField);
    expect(app.value(workWidthField)).toBe("60");
    const field = app.layout(workWidthField)!;
    expect(field.height + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(44);
  }
});

test("phone: the Work column width row is hidden on the compact layout", async () => {
  for (const size of [PHONE, SPLIT_VIEW]) {
    using app = await launch(size, { kind: "settings", page: "appearance" }, { ...NO_FONTS, "@hoorse:app-settings": JSON.stringify({ workWidth: 60 }) });
    await app.waitFor("id:settings-appearance");
    expect(app.count("id:appearance-work-width-row")).toBe(0);
    expect(app.texts()).not.toContain("Work column width");
  }
});

test("Appearance: the Sidebar toggles follow a saved sidebarNavItems preference and persist theirs", async () => {
  const base = at("appearance");
  const seeded = JSON.stringify({ sidebarNavItems: [{ key: "automations", visible: false }] });
  const app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": seeded } });
  await app.waitFor("id:sidebar-nav-toggle-history");
  expect(app.shows("id:appearance-sidebar-nav")).toBe(true);
  // The saved preference applies: Automations starts off, the rest on.
  expect(app.accessibility("id:sidebar-nav-toggle-automations")?.checked).toBe("false");
  expect(app.accessibility("id:sidebar-nav-toggle-history")?.checked).toBe("true");
  expect(app.accessibility("id:sidebar-nav-toggle-new-workspace")?.checked).toBe("true");
  // Hiding History saves every item's visibility under the restored key.
  await app.press("id:sidebar-nav-toggle-history");
  await app.waitUntil(() =>
    (settings(app).sidebarNavItems as { key: string; visible: boolean }[] | undefined)?.some(
      (item) => item.key === "history" && item.visible === false,
    ) === true,
  );
  expect(app.accessibility("id:sidebar-nav-toggle-history")?.checked).toBe("false");
  expect(settings(app).sidebarNavItems).toEqual([
    { key: "new-workspace", visible: true },
    { key: "history", visible: false },
    { key: "automations", visible: false },
    { key: "machine-snapshot", visible: true },
    { key: "board", visible: true },
  ]);
  // Showing Automations again only flips Automations.
  await app.press("id:sidebar-nav-toggle-automations");
  await app.waitUntil(() => app.accessibility("id:sidebar-nav-toggle-automations")?.checked === "true");
  const stored = app.storage()["@hoorse:app-settings"];
  app.dispose();

  using again = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": stored } });
  await again.waitFor("id:sidebar-nav-toggle-history");
  expect(again.accessibility("id:sidebar-nav-toggle-history")?.checked).toBe("false");
  expect(again.accessibility("id:sidebar-nav-toggle-automations")?.checked).toBe("true");
});

test("Appearance: Font weight sits under the sizes with 0 chosen, saves its step, applies live and survives a reload", async () => {
  const base = at("appearance");
  const app = await open(ENTRY, base);
  await app.waitFor("id:appearance-weight");
  const top = (id: string) => app.layout(`id:${id}`)?.y ?? 0;
  expect(top("appearance-work-size-row") < top("appearance-weight-row")).toBe(true);
  expect(app.texts()).toContain("Font weight");
  for (const id of ["minus100", "minus50", "zero", "plus50", "plus100"]) expect(app.count(`id:appearance-weight-${id}`)).toBe(1);
  for (const id of ["minus150", "plus150"]) expect(app.count(`id:appearance-weight-${id}`)).toBe(0);
  expect(settings(app).textWeightOffset).toBeUndefined();
  const label = () => app.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight;
  expect(label()).toBe(400);
  await app.press("id:appearance-weight-plus50");
  await app.waitUntil(() => settings(app).textWeightOffset === 50);
  await app.waitUntil(() => label() === 450);
  await app.press("id:appearance-weight-plus100");
  await app.waitUntil(() => settings(app).textWeightOffset === 100);
  await app.waitUntil(() => label() === 500);
  await app.press("id:appearance-weight-minus50");
  await app.waitUntil(() => settings(app).textWeightOffset === -50);
  await app.waitUntil(() => label() === 350);
  await app.press("id:appearance-weight-minus100");
  await app.waitUntil(() => settings(app).textWeightOffset === -100);
  await app.waitUntil(() => label() === 300);
  await app.press("id:appearance-weight-minus50");
  await app.waitUntil(() => settings(app).textWeightOffset === -50);
  await app.waitUntil(() => label() === 350);
  const stored = app.storage()["@hoorse:app-settings"];
  app.dispose();

  using again = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": stored } });
  await again.waitFor("id:appearance-weight");
  expect(JSON.parse(stored!).textWeightOffset).toBe(-50);
  expect(again.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight).toBe(350);
  await again.press("id:appearance-weight-zero");
  await again.waitUntil(() => settings(again).textWeightOffset === 0);
  expect(again.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight).toBe(400);
});

test("Appearance: a saved Font weight off a step rounds to one, and junk reads as 0", async () => {
  const base = at("appearance");
  const open1 = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ textWeightOffset: 30 }) } });
  await open1.waitFor("id:appearance-weight");
  expect(open1.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight).toBe(450);
  open1.dispose();
  using open2 = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ textWeightOffset: "heavy" }) } });
  await open2.waitFor("id:appearance-weight");
  expect(open2.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight).toBe(400);
});

test("Appearance: the retired fontWeightOffset key is ignored, left untouched, and other saved settings stay", async () => {
  const base = at("appearance");
  const saved = JSON.stringify({ fontWeightOffset: -100, uiBaseFontSize: 16, theme: "monokaiDarker" });
  using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": saved } });
  await app.waitFor("id:appearance-weight");
  expect(settings(app).fontWeightOffset).toBe(-100);
  expect(settings(app)).toMatchObject({ uiBaseFontSize: 16, theme: "monokaiDarker" });
  expect(app.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight).toBe(400);
  await app.press("id:appearance-weight-plus50");
  await app.waitUntil(() => settings(app).textWeightOffset === 50);
  await app.waitUntil(() => app.storage()["@hoorse:app-settings"]?.includes('"textWeightOffset":50') === true);
  const stored = JSON.parse(app.storage()["@hoorse:app-settings"]!);
  expect(stored.fontWeightOffset).toBe(-100);
  expect(stored).toMatchObject({ uiBaseFontSize: 16, theme: "monokaiDarker", textWeightOffset: 50 });
});

test("Appearance: an unknown saved chat width reads as Standard", async () => {
  const base = at("appearance");
  using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ chatWidth: "enormous" }) } });
  await app.waitFor("id:appearance-chat-width-trigger");
  expect(app.accessibility("id:appearance-chat-width-trigger")?.label).toBe("Chat width: Standard");
});

test("Appearance: choosing Geist, Inter and Geist Mono sets each bundled family, and the choice survives a reload", async () => {
  const base = at("appearance");
  const app = await open(ENTRY, base);
  await app.waitFor("id:appearance-preview-diff");
  const preview = () => app.spanStyle("text:Readable content and code preview").fontFamily;
  expect(app.texts()).toContain("fonts:none");
  expect(preview()).not.toBe("Geist");
  await app.press("id:appearance-ui-font-trigger");
  await app.waitFor("id:appearance-ui-font-option-geist");
  await app.press("id:appearance-ui-font-option-geist");
  await app.waitUntil(() => settings(app).uiFont === "geist");
  await app.waitUntil(() => app.texts().includes("fonts:geist=Geist"));
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Geist");
  expect(preview()).toBe("Geist");
  await app.press("id:appearance-ui-font-trigger");
  await app.waitFor("id:appearance-ui-font-option-inter");
  await app.press("id:appearance-ui-font-option-inter");
  await app.waitUntil(() => settings(app).uiFont === "inter");
  await app.waitUntil(() => app.texts().includes("fonts:geist=Geist,inter=Inter Variable"));
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Inter");
  expect(preview()).toBe("Inter Variable");
  await app.press("id:appearance-code-font-trigger");
  await app.waitFor("id:appearance-code-font-option-geist-mono");
  await app.press("id:appearance-code-font-option-geist-mono");
  await app.waitUntil(() => settings(app).codeFont === "geist-mono");
  await app.waitUntil(() => app.texts().includes("fonts:geist=Geist,geist-mono=Geist Mono,inter=Inter Variable"));
  expect(app.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: Geist Mono");
  expect(app.spanStyle("id:appearance-preview-diff >> text:const >> nth=0").fontFamily).toBe("Geist Mono");
  const stored = app.storage()["@hoorse:app-settings"];
  app.dispose();

  using again = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": stored } });
  await again.waitFor("id:appearance-ui-font-trigger");
  expect(again.texts()).toContain("fonts:geist-mono=Geist Mono,inter=Inter Variable");
  expect(again.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Inter");
  expect(again.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: Geist Mono");
  expect(again.spanStyle("text:Readable content and code preview").fontFamily).toBe("Inter Variable");
});

test("Appearance: picking Inter in Settings registers Inter Variable and applies it", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-ui-font-trigger");
  expect(app.texts()).toContain("fonts:none");
  await app.press("id:appearance-ui-font-trigger");
  await app.waitFor("id:appearance-ui-font-option-inter");
  await app.press("id:appearance-ui-font-option-inter");
  await app.waitUntil(() => app.texts().includes("fonts:inter=Inter Variable"));
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Inter");
  expect(app.spanStyle("text:Readable content and code preview").fontFamily).toBe("Inter Variable");
});

test("Appearance: an unknown saved font id reads as Default, and the other settings load as saved", async () => {
  const base = at("appearance");
  const stored = { uiFont: "comic-sans", codeFont: "geist-mono-x", codeFontSize: 13 };
  using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify(stored) } });
  await app.waitFor("id:appearance-ui-font-trigger");
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Default (SF Pro)");
  expect(app.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: Default (SF Mono)");
  expect(app.value("id:appearance-code-size")).toBe("13");
});

test("Appearance: the font rows and every bundled font are offered even when no font is installed here", async () => {
  const base = at("appearance");
  using app = await open(ENTRY, { ...base, storage: { ...base.storage, ...NO_FONTS } });
  await app.waitFor("id:appearance-ui-font-trigger");
  expect(app.count("id:appearance-ui-font-row")).toBe(1);
  expect(app.count("id:appearance-code-font-row")).toBe(1);
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Default (SF Pro)");
  expect(app.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: Default (SF Mono)");
  await app.press("id:appearance-ui-font-trigger");
  await app.waitFor("id:appearance-ui-font-option-inter");
  for (const id of ["default", "geist", "inter"]) expect(app.shows(`id:appearance-ui-font-option-${id}`)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:appearance-ui-font-option-inter", { state: "gone" });
  await app.press("id:appearance-code-font-trigger");
  await app.waitFor("id:appearance-code-font-option-geist-mono");
  for (const id of ["default", "geist-mono"]) expect(app.shows(`id:appearance-code-font-option-${id}`)).toBe(true);
});

test("Appearance: sizes commit on Return, clamped; junk goes back", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-ui-size");
  expect(app.value("id:appearance-ui-size")).toBe("15");
  await app.clear("id:appearance-ui-size");
  await app.type("id:appearance-ui-size", "40");
  await app.submit("id:appearance-ui-size");
  await app.waitUntil(() => app.value("id:appearance-ui-size") === "21");
  await app.waitUntil(() => settings(app).uiBaseFontSize === 21);
  // Half points are kept; a finer number rounds to the nearest half.
  await app.clear("id:appearance-ui-size");
  await app.type("id:appearance-ui-size", "12.5");
  await app.submit("id:appearance-ui-size");
  await app.waitUntil(() => settings(app).uiBaseFontSize === 12.5);
  await app.clear("id:appearance-ui-size");
  await app.type("id:appearance-ui-size", "12.3");
  await app.submit("id:appearance-ui-size");
  await app.waitUntil(() => app.value("id:appearance-ui-size") === "12.5");
  await app.clear("id:appearance-code-size");
  await app.type("id:appearance-code-size", "1x4");
  expect(app.value("id:appearance-code-size")).toBe("14");
  await app.submit("id:appearance-code-size");
  await app.waitUntil(() => settings(app).codeFontSize === 14);
  await app.clear("id:appearance-content-size");
  await app.submit("id:appearance-content-size");
  expect(app.value("id:appearance-content-size")).toBe("15.5");
});

test("Appearance: the Work card size follows the Code size row, 16 on the Mac, clamped to 12 to 21 and saved", async () => {
  const app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-work-size");
  expect(app.shows("text:Work card size")).toBe(true);
  expect(app.shows("text:Used for the Work card: needs, links and repositories")).toBe(true);
  // It sits right after Code size, before Font weight.
  const y = (id: string) => app.layout(id)?.y ?? 0;
  expect(y("id:appearance-work-size-row")).toBeGreaterThan(y("id:appearance-code-size-row"));
  expect(y("id:appearance-work-size-row")).toBeLessThan(y("id:appearance-weight-row"));
  expect(app.value("id:appearance-work-size")).toBe("16");
  await app.clear("id:appearance-work-size");
  await app.type("id:appearance-work-size", "30");
  await app.submit("id:appearance-work-size");
  await app.waitUntil(() => app.value("id:appearance-work-size") === "21");
  await app.waitUntil(() => settings(app).workFontSize === 21);
  await app.clear("id:appearance-work-size");
  await app.type("id:appearance-work-size", "8");
  await app.submit("id:appearance-work-size");
  await app.waitUntil(() => settings(app).workFontSize === 12);
  // The other sizes did not move.
  expect(app.value("id:appearance-ui-size")).toBe("15");
  expect(app.value("id:appearance-code-size")).toBe("15");
  app.dispose();
  // The phone's default is 15.
  using phone = await open(ENTRY, { ...at("appearance"), platform: "android" });
  await phone.waitFor("id:appearance-work-size");
  expect(phone.value("id:appearance-work-size")).toBe("15");
});

test("Appearance: a comma decimal separator enters half sizes in the size fields", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-preview-diff");
  await app.clear("id:appearance-code-size");
  await app.type("id:appearance-code-size", "12,5");
  expect(app.value("id:appearance-code-size")).toBe("12.5");
  // The live preview follows the typed half size.
  expect(app.spanStyle("id:appearance-preview-diff >> text:const >> nth=0").fontSize).toBe(12.5);
  await app.submit("id:appearance-code-size");
  await app.waitUntil(() => settings(app).codeFontSize === 12.5);
  expect(app.value("id:appearance-code-size")).toBe("12.5");
  // Dot input still works.
  await app.clear("id:appearance-ui-size");
  await app.type("id:appearance-ui-size", "13.5");
  await app.submit("id:appearance-ui-size");
  await app.waitUntil(() => app.value("id:appearance-ui-size") === "13.5");
  expect(settings(app).uiBaseFontSize).toBe(13.5);
});

test("Appearance: retired stored values are cleared on load and a removed theme falls back to Monokai Pro Darker", async () => {
  const cases = [
    { stored: { theme: "obsidian", contentWidth: "full", uiFontFamily: "Menlo", monoFontFamily: "Menlo", syntaxTheme: "github", uiBaseFontSize: 18 }, kept: { uiBaseFontSize: 18 } },
    { stored: { theme: "monokaiMachine", codeFontSize: 13 }, kept: { codeFontSize: 13 } },
  ];
  for (const { stored, kept } of cases) {
    const base = at("appearance");
    using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify(stored) } });
    await app.waitFor("id:appearance-theme-trigger");
    await app.waitUntil(() => !("theme" in settings(app)) && !("contentWidth" in settings(app)));
    expect(settings(app)).toEqual(kept);
    expect(app.accessibility("id:appearance-theme-trigger")?.label).toBe("Theme: Monokai Pro Darker");
  }
});

test("Appearance: corrupt stored JSON falls back to defaults and is rewritten; unknown values with the current marker fall back", async () => {
  const base = at("appearance");
  const repairedObject = (raw: string | undefined) => {
    try {
      const parsed: unknown = JSON.parse(raw ?? "null");
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
    } catch {
      return false;
    }
  };
  for (const corrupt of ['{"theme":', ""]) {
    using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": corrupt } });
    await app.waitFor("id:appearance-theme-trigger");
    await app.waitUntil(() => app.storage()["@hoorse:type-scale"] === "4");
    expect(app.accessibility("id:appearance-theme-trigger")?.label).toBe("Theme: Monokai Pro Darker");
    expect(app.value("id:appearance-ui-size")).toBe("15");
    // The corrupt value (broken JSON or the empty string) is replaced with a non-null, non-array JSON object.
    await app.waitUntil(() => repairedObject(app.storage()["@hoorse:app-settings"]));
    expect(repairedObject(app.storage()["@hoorse:app-settings"])).toBe(true);
  }
  // The current marker ("4") keeps every saved size; unknown and out-of-range values fall back or clamp on their own.
  let app = await open(ENTRY, {
    ...base,
    storage: {
      ...base.storage,
      "@hoorse:type-scale": "4",
      "@hoorse:app-settings": JSON.stringify({
        theme: "not-a-theme",
        uiFont: 42,
        codeFont: "unknown",
        uiBaseFontSize: "junk",
        contentFontSize: 999,
        codeFontSize: -5,
        chatWidth: "huge",
        workWidth: "huge",
      }),
    },
  });
  await app.waitFor("id:appearance-theme-trigger");
  expect(app.accessibility("id:appearance-theme-trigger")?.label).toBe("Theme: Monokai Pro Darker");
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: Default (SF Pro)");
  expect(app.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: Default (SF Mono)");
  expect(app.accessibility("id:appearance-chat-width-trigger")?.label).toBe("Chat width: Standard");
  expect(app.value(workWidthField)).toBe("0");
  expect(app.value("id:appearance-ui-size")).toBe("15");
  expect(app.value("id:appearance-content-size")).toBe("21");
  expect(app.value("id:appearance-code-size")).toBe("9");
  // An unknown theme id (not a known retired one) is kept in the stored object; only its parsed value falls back.
  expect(JSON.parse(app.storage()["@hoorse:app-settings"] ?? "{}").theme).toBe("not-a-theme");
  app.dispose();
});

test("Appearance: a blob from a newer type-scale marker survives a load unchanged, marker included", async () => {
  const base = at("appearance");
  const stored = {
    theme: "obsidian",
    contentWidth: "full",
    uiBaseFontSize: 15,
    contentFontSize: 16,
    codeFontSize: 15,
    futureKey: "kept",
  };
  const raw = JSON.stringify(stored);
  using app = await open(ENTRY, {
    ...base,
    storage: { ...base.storage, "@hoorse:type-scale": "5", "@hoorse:app-settings": raw },
  });
  await app.waitFor("id:appearance-theme-trigger");
  // It reads what it knows (the retired theme falls back), but runs no destructive migration or rewrite on a downgrade.
  expect(app.accessibility("id:appearance-theme-trigger")?.label).toBe("Theme: Monokai Pro Darker");
  expect(app.value("id:appearance-ui-size")).toBe("15");
  expect(app.value("id:appearance-content-size")).toBe("16");
  expect(app.value("id:appearance-code-size")).toBe("15");
  expect(app.storage()["@hoorse:type-scale"]).toBe("5");
  expect(app.storage()["@hoorse:app-settings"]).toBe(raw);
});

test("Appearance: sizes saved at the old defaults follow the new defaults once; any other size stays", async () => {
  const marker = "@hoorse:type-scale";
  const theme = "monokaiPro";
  const sizes = (ui: number, content: number, code: number) => ({ uiBaseFontSize: ui, contentFontSize: content, codeFontSize: code });
  // Each: the stored settings, the stored marker, the platform, the settings kept (unchecked when null), the sizes shown.
  const rows: [Record<string, unknown>, string | null, "macos" | "android", Record<string, unknown> | null, string[]][] = [
    // Beta 7's 15 / 16 / 15 (no marker) are what the old Settings saved for a size nobody chose: dropped, so the sizes follow the new defaults.
    [{ theme, ...sizes(15, 16, 15) }, null, "macos", { theme }, ["15", "15.5", "15"]],
    // A size that is not an old default is kept (only the equal one goes).
    [sizes(15, 17, 12), null, "macos", { contentFontSize: 17, codeFontSize: 12 }, ["15", "17", "12"]],
    // Beta 8's saved defaults (marker "2": 13.5 / 13.5 / 12 on the Mac) are what a beta 8 Settings change saved for sizes nobody chose:
    // dropped too, so the raised defaults reach a beta 8 user who changed a theme or a font.
    [{ theme, ...sizes(13.5, 13.5, 12) }, "2", "macos", { theme }, ["15", "15.5", "15"]],
    // Only the beta 8 defaults equal to the stored values go; a size the user picked stays.
    [sizes(13.5, 17, 12), "2", "macos", { contentFontSize: 17 }, ["15", "17", "15"]],
    // Sizes chosen after beta 8's migration are the user's and stay, and the marker moves to 4.
    [sizes(15, 14, 13), "2", "macos", sizes(15, 14, 13), ["15", "14", "13"]],
    // Earlier Mac defaults (marker "3": 14.5 / 15 / 13.5) follow the raised 15 / 15.5 / 15 once; a size the user picked stays.
    [{ theme, ...sizes(14.5, 15, 13.5) }, "3", "macos", { theme }, ["15", "15.5", "15"]],
    [sizes(14.5, 16, 12), "3", "macos", { contentFontSize: 16, codeFontSize: 12 }, ["15", "16", "12"]],
    // Once at the current marker, a stored earlier default is the user's.
    [sizes(14.5, 15, 13.5), "4", "macos", sizes(14.5, 15, 13.5), ["14.5", "15", "13.5"]],
    // On a touch screen beta 7's defaults and beta 8's (15 / 15 / 11.5) go straight to 15 / 15.5 / 13; other sizes stay.
    [{ contentFontSize: 16, codeFontSize: 15 }, null, "android", null, ["15", "15.5", "13"]],
    [sizes(15, 15, 11.5), "2", "android", null, ["15", "15.5", "13"]],
    [sizes(16, 16, 13), "2", "android", sizes(16, 16, 13), ["16", "16", "13"]],
  ];
  for (const [stored, from, platform, kept, shown] of rows) {
    const base = at("appearance");
    using app = await open(ENTRY, {
      ...base,
      ...(platform === "macos" ? {} : { platform, safeArea: { top: 24, bottom: 24 } }),
      storage: { ...base.storage, ...(from ? { [marker]: from } : {}), "@hoorse:app-settings": JSON.stringify(stored) },
    });
    await app.waitFor("id:appearance-theme-trigger");
    if (from !== "4") await app.waitUntil(() => app.storage()[marker] === "4");
    if (kept) expect(settings(app)).toEqual(kept);
    expect([app.value("id:appearance-ui-size"), app.value("id:appearance-content-size"), app.value("id:appearance-code-size")]).toEqual(shown);
  }
});

test("Appearance: a stored live theme and sizes survive the clear", async () => {
  const base = at("appearance");
  using app = await open(ENTRY, { ...base, storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ theme: "monokaiPro", codeFontSize: 13 }) } });
  await app.waitFor("id:appearance-theme-trigger");
  expect(app.accessibility("id:appearance-theme-trigger")?.label).toBe("Theme: Monokai Pro");
  expect(settings(app)).toEqual({ theme: "monokaiPro", codeFontSize: 13 });
});

test("Appearance: the preview is a diff in NSH's built-in code colors, drawn at the code size", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-preview-diff");
  expect(app.spanStyle("id:appearance-preview-diff >> text:const >> nth=0").fontSize).toBe(15);
  await app.clear("id:appearance-code-size");
  await app.type("id:appearance-code-size", "14");
  await app.submit("id:appearance-code-size");
  await app.waitUntil(() => app.spanStyle("id:appearance-preview-diff >> text:const >> nth=0").fontSize === 14);
});

test("Shortcuts: the shortcuts dialog's rows by section with the keys that fire them now", async () => {
  using app = await open(ENTRY, at("shortcuts"));
  await app.waitFor("id:settings-shortcuts");
  const texts = app.texts();
  for (const section of ["GENERAL", "FOLDERS & SESSIONS", "SIDE PANEL", "LAYOUT", "AGENT INPUT"]) expect(texts).toContain(section);
  const keys = (selector: string) => app.accessibility(`id:shortcut-keys-${selector}`)?.name;
  // Rows carry the shortcut help ids.
  expect(keys("command-center-toggle")).toBe("⌘P");
  expect(keys("command-center-files")).toBe("Not set");
  expect(keys("session-jump-index")).toBe("⌘1-9");
  expect(keys("session-mark-done")).toBe("⇧⌘D");
  // Terminals are gone: no New terminal row.
  expect(app.texts()).not.toContain("New terminal");
});

test("the Host group's picker: each host with the connection in use, the active one checked, then Add host", async () => {
  using app = await open(ENTRY, at("models", "local"));
  await app.waitFor("id:settings-host-picker");
  await app.press("id:settings-host-picker");
  await app.waitFor("id:settings-host-picker-item-local");
  // HostPicker `showActiveConnection`: studio reads its address (its daemon's hostname), Build box its address.
  expect(app.texts().slice(-5)).toEqual(["studio", "127.0.0.1:3737", "Build box", "buildbox.local:3737", "Add host"]);
  expect(app.accessibility("id:settings-host-picker-item-local")?.selected).toBe(true);
  expect(app.accessibility("id:settings-host-picker-item-buildbox")?.selected).toBe(false);
  // No search with a handful of hosts; Add host is a row of its own (no separator in the list).
  expect(app.shows("id:settings-add-host")).toBe(true);
  expect(app.layout("id:settings-host-picker-menu")!.width).toBeGreaterThanOrEqual(238);
});

const PHONE = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { ...IPAD, width: 1194, height: 834 };
const SPLIT_VIEW = { ...IPAD, width: 375 };
const ROOT = { kind: "settings", page: "" };

const FONTS_KEY = "@hoorse:dev/settings-fonts";
/** The probe reports no listed font installed; the bundled fonts are still offered. */
const NO_FONTS = { [FONTS_KEY]: "[]" };

/** Opens headless at `size`; on a device (`--target`) the app fills the screen instead. */
async function launch(size: Record<string, unknown>, route: object, extra: Record<string, string> = {}): Promise<App> {
  const storage = { "@hoorse:dev/settings-route": JSON.stringify(route), ...extra };
  let app: App;
  try {
    app = await open(ENTRY, { ...size, storage });
  } catch (error) {
    if (!isDeviceOptionRejection(error)) throw error;
    app = await open(ENTRY, { platform: size.platform as "ios" | "android", storage });
  }
  // The launch cover takes the touches until the first screen is drawn.
  await app.waitFor("id:launch-cover", { state: "gone" });
  return app;
}

const height = (app: App, id: string) => app.layout(`id:${id}`)?.height ?? 0;

test("phone: the root is the list of islands; a page pushes over it and Back returns", async () => {
  using app = await launch(PHONE, ROOT, NO_FONTS);
  await app.waitFor("id:settings-compact-body");
  expect(app.count("id:settings-detail-pane")).toBe(0);
  for (const label of ["Settings", "This device", "Saved hosts", "Appearance", "Logs", "About", "Host"]) {
    expect(app.texts()).toContain(label);
  }
  // iOS and Android detect no hardware keyboard, and Notifications is the desktop app's.
  expect(app.count("id:settings-section-shortcuts")).toBe(0);
  expect(app.count("id:settings-section-notifications")).toBe(0);
  // 52 pt tiles across the width, 16 pt in from the screen's edges.
  expect(height(app, "settings-section-hosts")).toBe(52);
  const tile = app.layout("id:settings-section-hosts");
  expect(tile?.x).toBe(16);
  expect(tile?.width).toBe(PHONE.width - 32);

  await app.press("id:settings-section-appearance");
  await app.waitFor("id:settings-appearance");
  expect(app.count("id:settings-section-general")).toBe(0);
  // Android ships the bundled fonts: the font rows show with the Default label "System".
  expect(app.count("id:appearance-ui-font-row")).toBe(1);
  expect(app.count("id:appearance-code-font-row")).toBe(1);
  expect(app.accessibility("id:appearance-ui-font-trigger")?.label).toBe("Interface font: System");
  expect(app.accessibility("id:appearance-code-font-trigger")?.label).toBe("Code font: System");
  expect(app.shows("id:appearance-ui-size-row")).toBe(true);
  expect(app.shows("id:appearance-weight-row")).toBe(true);
  expect(app.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight).toBe(400);
  await app.press("id:appearance-weight-plus50");
  await app.waitUntil(() => app.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight === 450);
  await app.press("id:appearance-weight-zero");
  await app.waitUntil(() => app.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight === 400);
  // The chat column is the whole phone width: the wide-layout Chat width row is hidden on compact.
  expect(app.count("id:appearance-chat-width-row")).toBe(0);
  expect(app.texts()).not.toContain("Chat width");
  await app.press("id:header-back-button");
  await app.waitFor("id:settings-section-hosts");
  expect(app.count("id:settings-appearance")).toBe(0);
  expect(app.count("id:settings-section-general")).toBe(0);
});

test("phone: Saved hosts › a host pushes; Back goes to Saved hosts, then the list", async () => {
  using app = await launch(PHONE, ROOT);
  await app.waitFor("id:settings-section-hosts");
  await app.press("id:settings-section-hosts");
  await app.waitFor("id:settings-hosts-row-local");
  // No local daemon on a phone; Add host is a full-width button under the list.
  expect(app.count("id:local-daemon-section")).toBe(0);
  expect(app.texts()).not.toContain("Local daemon");
  const add = app.layout("id:settings-hosts-add");
  expect((add?.y ?? 0) > (app.layout("id:settings-hosts-list")?.y ?? 0)).toBe(true);
  expect((add?.width ?? 0) > PHONE.width / 2).toBe(true);
  await app.press("id:settings-hosts-row-local");
  await app.waitFor("id:host-routes");
  await app.press("id:header-back-button");
  await app.waitFor("id:settings-hosts-row-local");
  expect(app.count("id:host-routes")).toBe(0);
  await app.press("id:header-back-button");
  await app.waitFor("id:settings-section-hosts");
});

test("phone: removing a host from its page returns to Saved hosts without it, and Back then goes to the list", async () => {
  using app = await launch(PHONE, ROOT, { "@hoorse:dev/settings-core": "registry" });
  await app.waitFor("id:settings-section-hosts");
  await app.press("id:settings-section-hosts");
  await app.waitFor("text:Build box");
  await app.press("text:Build box");
  await app.waitFor("id:host-page-remove-host-button");
  await app.press("id:host-page-remove-host-button");
  await app.waitFor("id:remove-host-confirm-modal");
  await app.press("id:remove-host-confirm");
  // The removed host's page leaves the stack: Saved hosts shows, without the host.
  await app.waitFor("id:settings-hosts-list");
  await app.waitUntil(() => app.count("text:Build box") === 0);
  expect(app.count("id:settings-hosts-row-local")).toBe(1);
  expect(app.count("id:host-routes")).toBe(0);
  // One Back reaches the list: no page of the removed host is left under Saved hosts.
  await app.press("id:header-back-button");
  await app.waitFor("id:settings-section-hosts");
  expect(app.count("id:settings-hosts-list")).toBe(0);
  expect(app.count("id:host-page-remove-host-button")).toBe(0);
});

test("iPad: the split view with 44 pt touch rows, in both orientations", async () => {
  for (const size of [IPAD, IPAD_LANDSCAPE]) {
    using app = await launch(size, { kind: "settings", page: "appearance" }, NO_FONTS);
    await app.waitFor("id:settings-detail-pane");
    expect(app.layout("id:settings-sidebar")?.width).toBe(320);
    expect(app.accessibility("id:settings-section-appearance")?.selected).toBe(true);
    expect(height(app, "settings-section-hosts")).toBe(44);
    // The sidebar's Back row sits below the status bar, as the detail's header does.
    expect((app.layout("id:settings-back-to-workspace")?.y ?? 0) >= IPAD.safeArea.top).toBe(true);
    expect(app.count("id:settings-section-shortcuts")).toBe(0);
    // No bundled fonts on the iPad either: no font choice to show.
    expect(app.count("id:appearance-ui-font-row")).toBe(0);
    expect(app.count("id:appearance-code-font-row")).toBe(0);
    // Wide layouts (the Mac, the iPad at 834 / 1194) show the Chat width row.
    expect(app.shows("id:appearance-chat-width-trigger")).toBe(true);
  }
});

test("iPad: a bare /settings is Saved hosts from 600 pt up", async () => {
  using app = await launch(IPAD_LANDSCAPE, ROOT);
  await app.waitFor("id:settings-section-hosts");
  expect(app.accessibility("id:settings-section-hosts")?.selected).toBe(true);
});

test("phone: General is gone: its address opens Saved hosts, with no send or chat pickers", async () => {
  using app = await launch(PHONE, { kind: "settings", page: "general" });
  await app.waitFor("id:settings-hosts-row-local");
  expect(app.count("id:settings-send-shortcut")).toBe(0);
  expect(app.count("id:settings-default-send")).toBe(0);
  expect(app.count("id:settings-chat-display")).toBe(0);
});

test("iPad Split View below 600 pt is the compact stack", async () => {
  const app = await launch(SPLIT_VIEW, ROOT);
  await app.waitFor("id:settings-compact-body");
  expect(app.count("id:settings-detail-pane")).toBe(0);
  expect(height(app, "settings-section-hosts")).toBe(52);
  await app.press("id:settings-section-about");
  await app.waitFor("id:settings-about-app-version");
  app.dispose();

  using compact = await launch(SPLIT_VIEW, { kind: "settings", page: "appearance" }, NO_FONTS);
  await compact.waitFor("id:settings-appearance");
  expect(compact.count("id:appearance-chat-width-row")).toBe(0);
});


test("phone: Appearance's Theme trigger keeps its 32 pt frame and reaches 44 with 6 pt of vertical slop", async () => {
  for (const size of [{ ...PHONE, width: 411, height: 923 }, { ...PHONE, width: 384, height: 832 }]) {
    using app = await launch(size, { kind: "settings", page: "appearance" });
    await app.waitFor("id:appearance-theme-trigger");
    const trigger = app.layout("id:appearance-theme-trigger")!;
    expect(trigger.height).toBe(32);
    const slop = dropdownTriggerHitSlop("sm", "touch");
    expect(slop).toEqual({ top: 6, bottom: 6 });
    expect(trigger.height + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(44);
  }
  expect(dropdownTriggerHitSlop("xs", "touch")).toEqual({ top: 7, bottom: 7 });
  expect(dropdownTriggerHitSlop("md", "touch")).toEqual({ top: 0, bottom: 0 });
  using mac = await open(ENTRY, { ...at("appearance"), width: 1280, height: 800 });
  await mac.waitFor("id:appearance-theme-trigger");
  expect(mac.layout("id:appearance-theme-trigger")!.height).toBe(32);
  expect(dropdownTriggerHitSlop("sm", "pointer")).toEqual({ top: 0, bottom: 0 });
});

test("phone: Appearance's size inputs reach 44 through the settings field's press slop", async () => {
  expect(settingsFieldHitSlop("touch")).toEqual({ top: 14, bottom: 14 });
  expect(settingsFieldHitSlop("pointer")).toBeUndefined();
  for (const size of [{ ...PHONE, width: 411, height: 923 }, { ...PHONE, width: 384, height: 832 }]) {
    using app = await launch(size, { kind: "settings", page: "appearance" });
    await app.waitFor("id:appearance-ui-size");
    const slop = settingsFieldHitSlop("touch")!;
    for (const id of ["appearance-ui-size", "appearance-content-size", "appearance-code-size"]) {
      const input = app.layout("id:" + id)!;
      expect(input.height + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(44);
    }
  }
});


test("the Mac's host picker menu keeps its 36 pt rows on a 36 pitch, 116 tall, flush with the menu", async () => {
  using app = await open(ENTRY, { ...at("hosts"), width: 1280, height: 800 });
  await app.waitFor("id:settings-host-picker");
  await app.press("id:settings-host-picker");
  await app.waitFor("id:settings-host-picker-item-local");
  const menu = app.layout("id:settings-host-picker-menu")!;
  const local = app.layout("id:settings-host-picker-item-local")!;
  const buildbox = app.layout("id:settings-host-picker-item-buildbox")!;
  expect([menu.width, menu.height]).toEqual([291, 116]);
  expect(local.height).toBe(36);
  expect(buildbox.y - local.y).toBe(36);
  expect(local.x).toBe(menu.x);
});


test("weights: appearance labels and hints are 400, section labels are 500", async () => {
  using app = await open(ENTRY, at("appearance"));
  await app.waitFor("id:appearance-theme-row");
  expect(app.spanStyle("id:appearance-theme-row >> text:Theme").fontWeight).toBe(400);
  expect(app.spanStyle("text:Used for navigation, controls, and labels").fontWeight).toBe(400);
  expect(app.spanStyle("text:THEME").fontWeight).toBe(500);
});
