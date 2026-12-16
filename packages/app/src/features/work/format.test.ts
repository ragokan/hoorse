// Pure tests of the Work card's display helpers.
//   nsh test src/features/work/format.test.ts
import { expect, test } from "nsh/test";
import { watchLabel } from "./format";

test("an unwatched link has no Watching value", () => {
  expect(watchLabel(undefined)).toBeNull();
  expect(watchLabel([])).toBeNull();
});

test("the watch set reads in WATCH_EVENTS order, lower case, with comment as comments", () => {
  expect(watchLabel(["checks", "review", "merge"])).toBe("checks, review, merge");
  expect(watchLabel(["merge", "review", "checks"])).toBe("checks, review, merge");
  expect(watchLabel(["close", "comment"])).toBe("comments, close");
  expect(watchLabel(["close", "merge", "comment", "review", "checks"])).toBe("checks, review, comments, merge, close");
});
