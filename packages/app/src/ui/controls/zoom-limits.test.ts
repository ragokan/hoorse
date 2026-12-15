import { expect, test } from "nsh/test";
import { atFitZoom, atMaxZoom } from "./zoom-limits";

test("atMaxZoom: the largest scale, and the 7.9999 an Android animation ends on for 8", () => {
  expect(atMaxZoom(8, 8)).toBe(true);
  expect(atMaxZoom(7.999899864196777, 8)).toBe(true);
  expect(atMaxZoom(7.99, 8)).toBe(false);
  expect(atMaxZoom(1, 8)).toBe(false);
});

test("atFitZoom: the fit, and a hair past it, but not the first zoom in step", () => {
  expect(atFitZoom(1)).toBe(true);
  expect(atFitZoom(1.0001)).toBe(true);
  expect(atFitZoom(1.25)).toBe(false);
});
