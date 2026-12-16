// The filter triggers' press slop: the 32 pt host filter and the history value filter's wrapper lift to 44 on touch.
import { expect, test } from "nsh/test";
import { hostFilterHitSlop } from "./host-filter";
import { valueFilterHitSlop } from "../../features/history/ui/filters";
import { AUTOMATIONS_FILTER_HIT_SLOP } from "../../features/automations/screen";

test("a 32 pt host filter trigger lifts its vertical sides to 44 on touch; a caller's gap cap wins; the pointer keeps none", () => {
  expect(hostFilterHitSlop(undefined, "touch")).toEqual({ top: 6, bottom: 6 });
  expect(hostFilterHitSlop({ top: 6, bottom: 4 }, "touch")).toEqual({ top: 6, bottom: 4 });
  expect(hostFilterHitSlop(undefined, "pointer")).toEqual({ top: 0, bottom: 0 });
});

test("the wrapped automations filter takes half the 8 pt gap to Refresh: 42 on touch", () => {
  expect(AUTOMATIONS_FILTER_HIT_SLOP.top + 32 + AUTOMATIONS_FILTER_HIT_SLOP.bottom).toBe(42);
});

test("a history value filter's wrapper takes its trigger's lift: 32 pt sm on a wide layout, none compact (44 already)", () => {
  expect(valueFilterHitSlop(false, "touch")).toEqual({ top: 6, bottom: 6 });
  expect(valueFilterHitSlop(true, "touch")).toEqual({ top: 0, bottom: 0 });
  expect(valueFilterHitSlop(false, "pointer")).toEqual({ top: 0, bottom: 0 });
});
