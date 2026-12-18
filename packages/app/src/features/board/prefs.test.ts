// The Board's device prefs: v2's fields default for a v1 record, and an unknown value falls back.
//   nsh test src/features/board/prefs.test.ts
import { expect, test } from "nsh/test";
import { DEFAULT_BOARD_PREFS, parseBoardPrefs } from "./prefs";

test("a missing or v1 record reads as the defaults; a saved view, from when the Board had several, is dropped", () => {
  expect(parseBoardPrefs(undefined)).toEqual(DEFAULT_BOARD_PREFS);
  expect(parseBoardPrefs({ view: "mine", mineOnly: false, startFolders: {} })).toEqual(DEFAULT_BOARD_PREFS);
  expect(DEFAULT_BOARD_PREFS).toMatchObject({ projectLayout: "board", notify: true });
});

test("v2's stored values read back, and unknown ones fall back", () => {
  const stored = { mineOnly: true, projectLayout: "table", notify: false };
  expect(parseBoardPrefs(stored)).toMatchObject(stored);
  expect(parseBoardPrefs({ projectLayout: "grid", notify: "no" })).toMatchObject({ projectLayout: "board", notify: true });
  // Not assigned extends mineOnly: a saved Mine or Team reads as before, an unknown value is Team.
  expect(parseBoardPrefs({ mineOnly: "unassigned" }).mineOnly).toBe("unassigned");
  expect(parseBoardPrefs({ mineOnly: false }).mineOnly).toBe(false);
  expect(parseBoardPrefs({ mineOnly: "others" }).mineOnly).toBe(false);
});

test("a reader host saved by an earlier Beta is not read: the Board has one reader", () => {
  expect(parseBoardPrefs({ readerHostId: "buildbox" })).toEqual(DEFAULT_BOARD_PREFS);
  expect("readerHostId" in parseBoardPrefs({ readerHostId: "buildbox", view: "project" })).toBe(false);
});
