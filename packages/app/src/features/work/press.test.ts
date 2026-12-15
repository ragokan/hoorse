// The Work card's press areas and the repository seam's fallback.
//   nsh test src/features/work/press.test.ts
import { expect, test } from "nsh/test";
import { POINTER_TARGET, TOUCH_TARGET } from "../../ui/mobile/sizing";
import { openCheckout } from "./actions";
import { openRepository } from "./open-repository";
import { actionHitSlop, ACTION_HEIGHT, DISMISS_SIZE, dismissHitSlop, pressSide } from "./press";

test("the dismiss check keeps its visible size and reaches the press floor on pointer and touch", () => {
  expect(DISMISS_SIZE).toEqual({ pointer: 22, touch: 30 });
  expect(pressSide(DISMISS_SIZE.pointer, "pointer")).toBe(POINTER_TARGET);
  expect(pressSide(DISMISS_SIZE.touch, "touch")).toBe(TOUCH_TARGET);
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

const scope = { hostId: "local", folder: "/Users/demo/code/rendair", sessionId: "ses_1" };
const path = "/Users/demo/code/rendair/rendair-next-v1";
const pr = { ref: "rendair/rendair#681", number: 681, state: "open" as const, url: "https://github.com/rendair/rendair/pull/681" };

test("a repository row passes (scope, checkout path) to the seam and falls back to the PR URL on false", () => {
  const seen: unknown[] = [];
  const opened: (string | null | undefined)[] = [];
  openCheckout(scope, { path, pr }, { seam: (s, p) => (seen.push([s, p]), false), url: (url) => opened.push(url) });
  expect(seen).toEqual([[scope, path]]);
  expect(opened).toEqual([pr.url]);
  // No PR: the fallback is told so and opens nothing.
  openCheckout(scope, { path, pr: null }, { seam: () => false, url: (url) => opened.push(url) });
  expect(opened).toEqual([pr.url, undefined]);
});

test("a seam that handles the open stops the fallback; today's seam declines", () => {
  const opened: unknown[] = [];
  openCheckout(scope, { path, pr }, { seam: () => true, url: (url) => opened.push(url) });
  expect(opened).toEqual([]);
  expect(openRepository(scope, path)).toBe(false);
});
