// A touch sm or xs Button lifts its vertical sides to the 44 pt floor; md is 44 already and the pointer keeps none.
// The two caps on a shared gap (Refresh and Show more) keep their neighbours' sides.
import { expect, test } from "nsh/test";
import { buttonHitSlop } from "./button";
import { REFRESH_HIT_SLOP } from "../../features/automations/screen";
import { SHOW_MORE_HIT_SLOP } from "../../features/machine/apps";

test("a touch sm or xs Button lifts its vertical sides to 44; md and the pointer keep no slop", () => {
  expect(buttonHitSlop("sm", "touch")).toEqual({ top: 6, bottom: 6 });
  expect(buttonHitSlop("xs", "touch")).toEqual({ top: 7, bottom: 7 });
  expect(buttonHitSlop("md", "touch")).toBeUndefined();
  expect(buttonHitSlop("sm", "pointer")).toBeUndefined();
  expect(buttonHitSlop("xs", "pointer")).toBeUndefined();
});

test("the capped sides keep the gap: Refresh 42 on touch (its filter above takes the other half), Show more 39 (the card above keeps its frame)", () => {
  expect(REFRESH_HIT_SLOP.top + 32 + REFRESH_HIT_SLOP.bottom).toBe(42);
  expect(SHOW_MORE_HIT_SLOP.top + 32 + SHOW_MORE_HIT_SLOP.bottom).toBe(39);
});
