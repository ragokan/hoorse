import { expect, test } from "bun:test";
import { COUNT_TO, HARD_KEEP, imageCut, MAX_IMAGES, TRIM_ABOVE, TRIM_TO } from "./budget";

const MB = 1024 * 1024;
const slots = (count: number, protectedFrom = count) =>
  Array.from({ length: count }, (_, index) => ({ bytes: MB, protected: index >= protectedFrom }));
const range = (end: number) => Array.from({ length: end }, (_, index) => index);

test("images up to TRIM_ABOVE all stay", () => {
  expect(TRIM_ABOVE).toBe(8 * MB);
  expect(imageCut(slots(8)).size).toBe(0);
});

test("passing TRIM_ABOVE trims the oldest back to TRIM_TO", () => {
  expect(TRIM_TO).toBe(4 * MB);
  expect([...imageCut(slots(9))]).toEqual(range(5));
});

test("later requests keep the cut until the kept images pass TRIM_ABOVE again", () => {
  for (const count of [9, 10, 11, 12, 13]) expect([...imageCut(slots(count))]).toEqual(range(5));
  expect([...imageCut(slots(14))]).toEqual(range(10));
});

test("protected images behind the cut stay in the request", () => {
  expect([...imageCut(slots(9, 3))]).toEqual([0, 1, 2]);
});

test("a hard cut keeps the newest images and the protected ones", () => {
  expect(HARD_KEEP).toBe(2);
  expect([...imageCut(slots(4), true)]).toEqual([0, 1]);
  // Index 1 is protected; the newest two stay on their own.
  expect([...imageCut(slots(5, 1), true)]).toEqual([0]);
  expect(imageCut(slots(4, 0), true).size).toBe(0);
  expect(imageCut(slots(2), true).size).toBe(0);
});

test("the image count has its own limit and cuts back to COUNT_TO", () => {
  const small = (count: number) =>
    Array.from({ length: count }, () => ({ bytes: 1000, protected: false }));
  expect(imageCut(small(MAX_IMAGES)).size).toBe(0);
  expect(imageCut(small(MAX_IMAGES + 1)).size).toBe(MAX_IMAGES + 1 - COUNT_TO);
  // The next 29 images keep the same cut.
  expect(imageCut(small(MAX_IMAGES + 29)).size).toBe(MAX_IMAGES + 1 - COUNT_TO);
});
