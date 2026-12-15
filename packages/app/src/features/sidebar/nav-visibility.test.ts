// The sidebar nav visibility preference: parsing, resolving and toggling (the restored
// `sidebarNavItems` key from Customize top-level sidebar items, dropped in 42b5cb26ab).
//   nsh test src/features/sidebar/nav-visibility.test.ts
import { expect, test } from "nsh/test";
import { DEFAULT_APPEARANCE_SETTINGS, parseAppearanceSettings, parseSidebarNavItems } from "../../ui/appearance/settings";
import { resolveVisibleSidebarNavItems, setSidebarNavItemVisible, SIDEBAR_NAV_IDS } from "./nav-visibility";

const ALL = ["new-workspace", "search", "history", "automations", "machine-snapshot"];

test("the nav ids are the sidebar's fixed order", () => {
  expect([...SIDEBAR_NAV_IDS]).toEqual(ALL);
});

test("no saved preference shows every item", () => {
  expect(resolveVisibleSidebarNavItems([])).toEqual(ALL);
  expect(parseSidebarNavItems(undefined)).toEqual([]);
  expect(parseSidebarNavItems("nope")).toEqual([]);
});

test("a saved preference (the pre-drop shape) hides its items and keeps the fixed order", () => {
  const prefs = [
    { key: "machine-snapshot", visible: true },
    { key: "history", visible: false },
    { key: "search", visible: false },
  ];
  expect(resolveVisibleSidebarNavItems(prefs)).toEqual(["new-workspace", "automations", "machine-snapshot"]);
});

test("the legacy schedules key hides Automations; the first entry for an item wins", () => {
  expect(resolveVisibleSidebarNavItems([{ key: "schedules", visible: false }])).not.toContain("automations");
  expect(
    resolveVisibleSidebarNavItems([
      { key: "search", visible: false },
      { key: "search", visible: true },
    ]),
  ).not.toContain("search");
});

test("parsing drops malformed entries and reads the rest", () => {
  expect(
    parseSidebarNavItems([
      { key: "search", visible: false },
      { key: 3, visible: false },
      { key: "history" },
      { key: "history", visible: "no" },
      "junk",
      null,
      { key: "", visible: false },
      { key: "automations", visible: true },
    ]),
  ).toEqual([
    { key: "search", visible: false },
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
  const next = setSidebarNavItemVisible([{ key: "search", visible: false }], "history", false);
  expect(next).toEqual([
    { key: "new-workspace", visible: true },
    { key: "search", visible: false },
    { key: "history", visible: false },
    { key: "automations", visible: true },
    { key: "machine-snapshot", visible: true },
  ]);
  expect(resolveVisibleSidebarNavItems(next)).toEqual(["new-workspace", "automations", "machine-snapshot"]);
  const back = setSidebarNavItemVisible(next, "search", true);
  expect(resolveVisibleSidebarNavItems(back)).toContain("search");
});
