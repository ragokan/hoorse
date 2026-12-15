// The stored panel state as the shell reads it (panel-state.ts `parsePanelState`): the sidebar's width, and its
// one-time moves from an earlier default to today's 304 (marker `@hoorse:app/panel-state-width`: absent 320, "1" 288).
//   nsh test src/app/layout/panel-state.test.ts
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from "../constants";
import { STORAGE_KEYS } from "../storage";
import { loadPanelState, panelState, parsePanelState } from "./panel-state";

const MARKER = "@hoorse:app/panel-state-width";
const widthOf = (sidebarWidth: unknown, marker: string | null = null) =>
  parsePanelState({ agentListOpen: true, focusModeEnabled: false, sidebarWidth }, marker).sidebarWidth;

test("the sidebar is 304 wide until the user drags it", () => {
  expect(parsePanelState(null, "2").sidebarWidth).toBe(304);
  expect(parsePanelState({ agentListOpen: true }, "2").sidebarWidth).toBe(304);
  expect(widthOf("320")).toBe(304);
  expect(widthOf(Number.NaN)).toBe(304);
});

test("a stored earlier default, which every save stored, reads as 304 once: 320 without a marker, 288 at marker 1", () => {
  expect(widthOf(320, null)).toBe(304);
  expect(widthOf(320.4, null)).toBe(304);
  expect(widthOf(288, "1")).toBe(304);
  expect(widthOf(288.2, "1")).toBe(304);
  // At the current marker both are the user's.
  expect(widthOf(320, "2")).toBe(320);
  expect(widthOf(288, "2")).toBe(288);
  // A 320 after the 320 → 288 move was dragged there.
  expect(widthOf(320, "1")).toBe(320);
});

test("every other stored width is the user's and stays, inside the sidebar's limits", () => {
  for (const width of [200, 240, 300, 304, 319, 321, 360, 600]) {
    for (const marker of [null, "1", "2"]) expect(widthOf(width, marker)).toBe(width);
  }
  expect(widthOf(318.6, "2")).toBe(319);
  expect(widthOf(150, "2")).toBe(MIN_SIDEBAR_WIDTH);
  expect(widthOf(900, "2")).toBe(MAX_SIDEBAR_WIDTH);
});

test("the other fields read as stored, beside a reset width", () => {
  expect(parsePanelState({ agentListOpen: false, focusModeEnabled: true, sidebarWidth: 288 }, "1")).toEqual({
    agentListOpen: false,
    focusModeEnabled: true,
    sidebarWidth: 304,
  });
  expect(parsePanelState({ agentListOpen: false, focusModeEnabled: true, sidebarWidth: 288 }, "2")).toEqual({
    agentListOpen: false,
    focusModeEnabled: true,
    sidebarWidth: 288,
  });
});

test("a load at marker 1 resets a stored 288 and writes marker 2", async () => {
  await Storage.clear();
  await Storage.setItem(MARKER, "1");
  await Storage.setItem(
    STORAGE_KEYS.panelState,
    JSON.stringify({ agentListOpen: false, focusModeEnabled: true, sidebarWidth: 288 }),
  );
  await loadPanelState();
  expect(panelState()).toEqual({ agentListOpen: false, focusModeEnabled: true, sidebarWidth: 304 });
  expect(await Storage.getItem(MARKER)).toBe("2");
});
