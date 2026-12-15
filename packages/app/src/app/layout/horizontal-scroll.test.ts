// The horizontal scrollers' registry the drawer's open swipe reads (contexts/horizontal-scroll-context.tsx,
// gestures.ts `failWhileScrolled`):
//   nsh test src/app/layout/horizontal-scroll.test.ts
import { expect, test } from "nsh/test";
import { horizontalScrolledRight, registerHorizontalScrollOffset, unregisterHorizontalScrollOffset } from "./mobile-panels";

test("any scroller scrolled right past 1 pt holds the open swipe until it scrolls back or leaves", () => {
  expect(horizontalScrolledRight()).toBe(false);
  registerHorizontalScrollOffset("diff-a", 0);
  registerHorizontalScrollOffset("diff-b", 1);
  expect(horizontalScrolledRight()).toBe(false);
  registerHorizontalScrollOffset("diff-b", 40);
  expect(horizontalScrolledRight()).toBe(true);
  registerHorizontalScrollOffset("diff-a", 12);
  unregisterHorizontalScrollOffset("diff-b");
  expect(horizontalScrolledRight()).toBe(true);
  registerHorizontalScrollOffset("diff-a", 0);
  expect(horizontalScrolledRight()).toBe(false);
  unregisterHorizontalScrollOffset("diff-a");
  unregisterHorizontalScrollOffset("missing");
  expect(horizontalScrolledRight()).toBe(false);
});
