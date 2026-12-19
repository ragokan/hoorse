// The Work card's press areas and what a Repository row opens.
//   nsh test src/features/work/press.test.ts
import { expect, test } from "nsh/test";
import { GIT_TAB_ID, sidePanel } from "../../app";
import { POINTER_TARGET, TOUCH_TARGET } from "../../ui/mobile/sizing";
import { gitSelection } from "../git/state";
import { openCheckout } from "./actions";
import { actionHitSlop, ACTION_HEIGHT, DISMISS_SIZE, dismissHitSlop } from "./press";

test("the dismiss check keeps its visible size and reaches the press floor on pointer and touch", () => {
  expect(DISMISS_SIZE).toEqual({ pointer: 22, touch: 30 });
  expect(dismissHitSlop("pointer")).toEqual({ top: 3, bottom: 3, left: 3, right: 3 });
  expect(dismissHitSlop("touch")).toEqual({ top: 7, bottom: 7, left: 7, right: 7 });
});

test("the text actions reach the floor vertically", () => {
  for (const [sizing, floor] of [["pointer", POINTER_TARGET], ["touch", TOUCH_TARGET]] as const) {
    const slop = actionHitSlop(sizing);
    expect(ACTION_HEIGHT + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(floor);
    expect(slop.left).toBeUndefined();
  }
});

test("a Repository row focuses the fixed Git tab on the checkout", () => {
  const scope = { hostId: "local", folder: "/Users/demo/code/rendair", sessionId: "ses_checkout" };
  const path = "/Users/demo/code/rendair/rendair-next-v1";
  expect(sidePanel(scope).tabs).toEqual([]);
  openCheckout(scope, { path });
  expect(sidePanel(scope).tabs).toEqual([]);
  expect(sidePanel(scope).activeTabId).toBe(GIT_TAB_ID);
  expect(gitSelection(scope)?.repoRoot).toBe(path);
});
