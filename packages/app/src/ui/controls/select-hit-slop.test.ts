// A select trigger's press slop: its sm frame lifts to 44 on touch unless the caller names its own.
import { expect, test } from "nsh/test";
import { selectTriggerHitSlop } from "./select";
import { MACHINE_SELECTOR_HIT_SLOP } from "../../features/machine/screen";

test("a select trigger lifts a sm frame to 44 on touch; a caller's own slop wins; md and the pointer keep none", () => {
  expect(selectTriggerHitSlop("sm", undefined, "touch")).toEqual({ top: 6, bottom: 6 });
  expect(selectTriggerHitSlop("md", undefined, "touch")).toEqual({ top: 0, bottom: 0 });
  expect(selectTriggerHitSlop("sm", { top: 4, bottom: 6 }, "touch")).toEqual({ top: 4, bottom: 6 });
  expect(selectTriggerHitSlop("sm", undefined, "pointer")).toEqual({ top: 0, bottom: 0 });
});

test("the machine selector takes the whole 4 pt gap under the header on its top: 42 on touch", () => {
  expect(MACHINE_SELECTOR_HIT_SLOP.top + 32 + MACHINE_SELECTOR_HIT_SLOP.bottom).toBe(42);
});
