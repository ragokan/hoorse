// The session list Back opens from a chat is the root of Back (Default's d779d7600c, stores/panel-store/state.test.ts,
// "panel-store root session list"): its next press leaves the app, while a list the user opened is an overlay.
import { expect, test } from "nsh/test";
import {
  dismissMobileAgentList,
  isRootAgentList,
  isRootAgentListOpen,
  mobilePanel,
  openRootAgentList,
  reconcileMobilePanel,
  showMobileAgent,
  showMobileAgentList,
} from "./mobile-panels";

test("the list Back opened is the root; a list the user opened is not", () => {
  showMobileAgent();
  showMobileAgentList();
  expect(mobilePanel().target).toBe("agent-list");
  expect(isRootAgentListOpen()).toBe(false);

  dismissMobileAgentList();
  openRootAgentList();
  expect(mobilePanel().target).toBe("agent-list");
  expect(isRootAgentListOpen()).toBe(true);
});

const endings: [string, () => void][] = [
  ["closing it", () => dismissMobileAgentList()],
  ["navigating away", () => showMobileAgent()],
  ["a layout that drops the overlay", () => reconcileMobilePanel("dock")],
];
for (const [name, change] of endings) {
  test(`the root list stops being the root after ${name}`, () => {
    showMobileAgent();
    openRootAgentList();
    expect(isRootAgentListOpen()).toBe(true);
    change();
    expect(isRootAgentListOpen()).toBe(false);
    showMobileAgentList();
    expect(isRootAgentListOpen()).toBe(false);
  });
}

test("a list the user opened stays an overlay when Back opens the root list over it", () => {
  showMobileAgent();
  showMobileAgentList();
  openRootAgentList();
  expect(isRootAgentListOpen()).toBe(false);

  dismissMobileAgentList();
  openRootAgentList();
  openRootAgentList();
  expect(isRootAgentListOpen()).toBe(true);
});

test("a reveal that opens the list that is already open keeps it the root", () => {
  showMobileAgent();
  openRootAgentList();
  const before = mobilePanel();
  showMobileAgentList();
  expect(mobilePanel()).toBe(before);
  expect(isRootAgentListOpen()).toBe(true);
});

test("isRootAgentList: the open list at the revision Back opened it", () => {
  expect(isRootAgentList({ target: "agent-list", revision: 5 }, 5)).toBe(true);
  expect(isRootAgentList({ target: "agent-list", revision: 6 }, 5)).toBe(false);
  expect(isRootAgentList({ target: "agent", revision: 5 }, 5)).toBe(false);
  expect(isRootAgentList({ target: "agent-list", revision: 5 }, null)).toBe(false);
});
