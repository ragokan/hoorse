// The sidebar nav visibility preference: parsing, resolving and toggling (the restored
// `sidebarNavItems` key from Customize top-level sidebar items, dropped in 42b5cb26ab).
//   nsh test src/features/sidebar/nav-visibility.test.ts
import { expect, test } from "nsh/test";
import { DEFAULT_APPEARANCE_SETTINGS, parseAppearanceSettings, parseSidebarNavItems } from "../../ui/appearance/settings";
import { resolveVisibleSidebarNavItems, setSidebarNavItemVisible } from "./nav-visibility";

const ALL = ["new-workspace", "history", "automations", "machine-snapshot", "board"];
/** What shows with nothing saved: every item but Automations, which is off until the user turns it on. */
const DEFAULT = ALL.filter((id) => id !== "automations");

test("no saved preference shows every item but Automations; turning it on shows it", () => {
  expect(resolveVisibleSidebarNavItems([])).toEqual(DEFAULT);
  expect(resolveVisibleSidebarNavItems(setSidebarNavItemVisible([], "automations", true))).toEqual(ALL);
  expect(parseSidebarNavItems(undefined)).toEqual([]);
  expect(parseSidebarNavItems("nope")).toEqual([]);
});

test("a saved preference (the pre-drop shape) hides its items and keeps the fixed order", () => {
  const prefs = [
    { key: "machine-snapshot", visible: true },
    { key: "history", visible: false },
  ];
  expect(resolveVisibleSidebarNavItems(prefs)).toEqual(["new-workspace", "machine-snapshot", "board"]);
});

test("a saved entry for the removed Search row is ignored", () => {
  expect(resolveVisibleSidebarNavItems([{ key: "search", visible: false }])).toEqual(DEFAULT);
  expect(setSidebarNavItemVisible([{ key: "search", visible: false }], "history", false)).toEqual([
    { key: "new-workspace", visible: true },
    { key: "history", visible: false },
    { key: "automations", visible: false },
    { key: "machine-snapshot", visible: true },
    { key: "board", visible: true },
  ]);
});

test("the first entry for an item wins; the old schedules key is ignored", () => {
  expect(resolveVisibleSidebarNavItems([{ key: "schedules", visible: true }])).not.toContain("automations");
  expect(
    resolveVisibleSidebarNavItems([
      { key: "history", visible: false },
      { key: "history", visible: true },
    ]),
  ).not.toContain("history");
});

test("Board comes last, shows for a preference saved before it existed, and hides like the others", () => {
  // A list saved before Board names the four older items only: Board shows.
  const old = [
    { key: "new-workspace", visible: true },
    { key: "history", visible: false },
    { key: "automations", visible: true },
    { key: "machine-snapshot", visible: true },
  ];
  expect(resolveVisibleSidebarNavItems(old)).toEqual(["new-workspace", "automations", "machine-snapshot", "board"]);
  const hidden = setSidebarNavItemVisible(old, "board", false);
  expect(hidden.at(-1)).toEqual({ key: "board", visible: false });
  expect(resolveVisibleSidebarNavItems(hidden)).not.toContain("board");
  expect(resolveVisibleSidebarNavItems(setSidebarNavItemVisible(hidden, "board", true)).at(-1)).toBe("board");
});

test("parsing drops malformed entries and reads the rest", () => {
  expect(
    parseSidebarNavItems([
      { key: "machine-snapshot", visible: false },
      { key: 3, visible: false },
      { key: "history" },
      { key: "history", visible: "no" },
      "junk",
      null,
      { key: "", visible: false },
      { key: "automations", visible: true },
    ]),
  ).toEqual([
    { key: "machine-snapshot", visible: false },
    { key: "automations", visible: true },
  ]);
});

test("parseAppearanceSettings carries sidebarNavItems from the stored blob (a saved preference still applies)", () => {
  const parsed = parseAppearanceSettings(
    { theme: "dark", sidebarNavItems: [{ key: "history", visible: false }] },
    DEFAULT_APPEARANCE_SETTINGS.pointer,
  );
  expect(parsed.sidebarNavItems).toEqual([{ key: "history", visible: false }]);
  const fresh = parseAppearanceSettings({}, DEFAULT_APPEARANCE_SETTINGS.pointer);
  expect(fresh.sidebarNavItems).toEqual([]);
});

test("toggling one item writes every item in the fixed order, the others as they were", () => {
  const next = setSidebarNavItemVisible([{ key: "machine-snapshot", visible: false }], "history", false);
  expect(next).toEqual([
    { key: "new-workspace", visible: true },
    { key: "history", visible: false },
    { key: "automations", visible: false },
    { key: "machine-snapshot", visible: false },
    { key: "board", visible: true },
  ]);
  expect(resolveVisibleSidebarNavItems(next)).toEqual(["new-workspace", "board"]);
  const back = setSidebarNavItemVisible(next, "machine-snapshot", true);
  expect(resolveVisibleSidebarNavItems(back)).toContain("machine-snapshot");
});
