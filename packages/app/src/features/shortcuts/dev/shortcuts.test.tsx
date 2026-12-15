// Headless tests of the keyboard shortcuts dialog: open and close (Shift+/, Escape, the close
// button), sections and keys ("?" for the help itself, "Not set" for an unbound action), search
// (labels, key spellings, the empty state), the query reset on reopen.
//   nsh test src/features/shortcuts/dev/shortcuts.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../../palette/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

async function openHelp(app: App) {
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.keyboard.press("shift+/");
  await app.waitFor("id:keyboard-shortcuts-dialog-content");
}

const rowName = (app: App, id: string) => app.accessibility(`id:shortcut-help-row-${id}`)?.name ?? "";

test("Shift+/ opens the dialog with every section and the keys that fire each action", async () => {
  const app = await open(ENTRY, WINDOW);
  await openHelp(app);
  const texts = app.texts();
  for (const title of ["Shortcuts", "General", "Folders & Sessions", "Side panel", "Layout", "Agent Input"]) {
    expect(texts).toContain(title);
  }
  expect(rowName(app, "command-center-toggle")).toContain("Toggle command center");
  expect(rowName(app, "command-center-toggle")).toContain("P");
  // The help's own row shows its display keys, not Shift+/.
  expect(rowName(app, "show-shortcuts")).toContain("?");
  expect(rowName(app, "show-shortcuts")).toContain("Keyboard shortcuts");
  expect(rowName(app, "show-shortcuts")).toContain("Available when focus is not in a text field.");
  expect(rowName(app, "toggle-settings")).toContain("Settings");
  expect(rowName(app, "new-agent")).toContain("Add project");
  // An action with no keys says so.
  expect(rowName(app, "command-center-files")).toContain("Not set");
  app.dispose();
});

test("Escape and the close button close it; Shift+/ types into the focused search", async () => {
  const app = await open(ENTRY, WINDOW);
  await openHelp(app);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:keyboard-shortcuts-dialog-content"));
  await app.keyboard.press("shift+/");
  await app.waitFor("id:keyboard-shortcuts-dialog-content");
  await app.press("id:keyboard-shortcuts-dialog-close");
  await app.waitUntil(() => !app.shows("id:keyboard-shortcuts-dialog-content"));
  await app.keyboard.press("shift+/");
  await app.waitFor("id:keyboard-shortcuts-dialog-content");
  // The search takes the focus on open (autoFocus, as the source), so "?" is typed, not a toggle.
  await app.keyboard.press("shift+/");
  await app.waitUntil(() => app.value("id:keyboard-shortcuts-search") === "?");
  expect(app.shows("id:keyboard-shortcuts-dialog-content")).toBe(true);
  app.dispose();
});

test("search filters rows by label and by key spelling; no match says No results found", async () => {
  const app = await open(ENTRY, WINDOW);
  await openHelp(app);
  await app.type("id:keyboard-shortcuts-search", "command center");
  await app.waitUntil(() => !app.shows("id:shortcut-help-row-toggle-settings"));
  expect(app.shows("id:shortcut-help-row-command-center-toggle")).toBe(true);
  expect(app.texts()).not.toContain("Agent Input");
  await app.clear("id:keyboard-shortcuts-search");
  await app.type("id:keyboard-shortcuts-search", "cmd p");
  await app.waitUntil(() => !app.shows("id:shortcut-help-row-toggle-settings"));
  expect(app.shows("id:shortcut-help-row-command-center-toggle")).toBe(true);
  await app.clear("id:keyboard-shortcuts-search");
  await app.type("id:keyboard-shortcuts-search", "zzzz");
  await app.waitFor("id:keyboard-shortcuts-empty");
  expect(app.texts()).toContain("No results found");
  expect(app.shows("id:shortcut-help-row-command-center-toggle")).toBe(false);
  app.dispose();
});

test("closing clears the search", async () => {
  const app = await open(ENTRY, WINDOW);
  await openHelp(app);
  await app.type("id:keyboard-shortcuts-search", "zzzz");
  await app.waitFor("id:keyboard-shortcuts-empty");
  await app.press("id:keyboard-shortcuts-dialog-close");
  await app.waitUntil(() => !app.shows("id:keyboard-shortcuts-dialog-content"));
  await app.keyboard.press("shift+/");
  await app.waitFor("id:keyboard-shortcuts-dialog-content");
  expect(app.value("id:keyboard-shortcuts-search")).toBe("");
  expect(app.shows("id:shortcut-help-row-command-center-toggle")).toBe(true);
  app.dispose();
});

test("on Settings, Escape closes the dialog first (the overlay owns it) and Settings only after", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-hosts");
  await app.keyboard.press("shift+/");
  await app.waitFor("id:keyboard-shortcuts-dialog-content");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:keyboard-shortcuts-dialog-content"));
  expect(app.shows("id:settings-hosts")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-hosts"));
  app.dispose();
});

test("the header search row keeps the source's sheet geometry (adaptive-modal-sheet.tsx searchRow)", async () => {
  const app = await open(ENTRY, WINDOW);
  await openHelp(app);
  // The search row and the content share the sheet's horizontal padding (spacing[6]); in the row the field
  // starts after the 16 pt Search glyph and the spacing[2] gap, and runs to the same right edge.
  const content = app.layout("id:keyboard-shortcuts-dialog-content");
  const field = app.layout("id:keyboard-shortcuts-search");
  expect(content).toBeTruthy();
  expect(field).toBeTruthy();
  expect(Math.round((field?.x ?? 0) - (content?.x ?? 0))).toBe(16 + 8);
  expect(Math.round((field?.x ?? 0) + (field?.width ?? 0))).toBe(Math.round((content?.x ?? 0) + (content?.width ?? 0)));
  // The field sits above the content (searchRow's paddingBottom spacing[3] between them and the body).
  expect((field?.y ?? 0) + (field?.height ?? 0)).toBeLessThan(content?.y ?? 0);
  app.dispose();
});
