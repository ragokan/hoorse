// The Board's device prefs: v2's fields default for a v1 record, and an unknown value falls back.
//   nsh test src/features/board/prefs.test.ts
import { expect, test } from "nsh/test";
import { DEFAULT_BOARD_PREFS, parseBoardPrefs } from "./prefs";

test("a missing or v1 record reads as the defaults", () => {
  expect(parseBoardPrefs(undefined)).toEqual(DEFAULT_BOARD_PREFS);
  expect(parseBoardPrefs({ view: "mine", mineOnly: false, startFolders: {} })).toEqual(DEFAULT_BOARD_PREFS);
  expect(DEFAULT_BOARD_PREFS).toMatchObject({ projectLayout: "board", showUnlinked: false, pullsFilter: "everyone", notify: true, sidebarSection: true });
});

test("v2's stored values read back, and unknown ones fall back", () => {
  const stored = { view: "pulls", projectLayout: "table", showUnlinked: true, pullsFilter: "requested", notify: false, sidebarSection: false };
  expect(parseBoardPrefs(stored)).toMatchObject(stored);
  expect(parseBoardPrefs({ view: "sessions" }).view).toBe("sessions");
  expect(parseBoardPrefs({ view: "calendar", projectLayout: "grid", pullsFilter: "all", notify: "no", sidebarSection: 0 })).toMatchObject({
    view: "mine",
    projectLayout: "board",
    pullsFilter: "everyone",
    notify: true,
    sidebarSection: true,
  });
});
