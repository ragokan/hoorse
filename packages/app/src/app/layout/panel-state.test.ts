// The stored panel state as the shell reads it (panel-state.ts `parsePanelState`): the sidebar's width and the other fields.
//   nsh test src/app/layout/panel-state.test.ts
import { expect, test } from "nsh/test";
import { MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from "../constants";
import { parsePanelState } from "./panel-state";

const widthOf = (sidebarWidth: unknown) => parsePanelState({ agentListOpen: true, focusModeEnabled: false, sidebarWidth }).sidebarWidth;

test("the sidebar is 304 wide until the user drags it", () => {
  expect(parsePanelState(null).sidebarWidth).toBe(304);
  expect(parsePanelState({ agentListOpen: true }).sidebarWidth).toBe(304);
  expect(widthOf("320")).toBe(304);
  expect(widthOf(Number.NaN)).toBe(304);
});

test("every stored width is the user's and stays, inside the sidebar's limits", () => {
  for (const width of [200, 240, 288, 300, 304, 319, 320, 321, 360, 600]) expect(widthOf(width)).toBe(width);
  expect(widthOf(318.6)).toBe(319);
  expect(widthOf(150)).toBe(MIN_SIDEBAR_WIDTH);
  expect(widthOf(900)).toBe(MAX_SIDEBAR_WIDTH);
});

test("the other fields read as stored", () => {
  expect(parsePanelState({ agentListOpen: false, focusModeEnabled: true, sidebarWidth: 288 })).toEqual({
    agentListOpen: false,
    focusModeEnabled: true,
    sidebarWidth: 288,
  });
});
