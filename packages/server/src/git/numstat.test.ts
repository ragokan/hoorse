import { expect, test } from "bun:test";
import { parseNumstat } from "./numstat.js";

test("plain entries are keyed by path with their counts", () => {
  expect(parseNumstat(["3\t1\tsrc/a.ts", "0\t7\tb.ts", ""].join("\0"))).toEqual(
    new Map([
      ["src/a.ts", { additions: 3, deletions: 1, binary: false }],
      ["b.ts", { additions: 0, deletions: 7, binary: false }],
    ]),
  );
});

test("a binary file has zero counts and the binary flag", () => {
  expect(parseNumstat("-\t-\timage.png\0")).toEqual(
    new Map([["image.png", { additions: 0, deletions: 0, binary: true }]]),
  );
});

test("a rename carries its new path after the empty one", () => {
  expect(parseNumstat("2\t0\t\0old/name.ts\0new/name.ts\0")).toEqual(
    new Map([["new/name.ts", { additions: 2, deletions: 0, binary: false }]]),
  );
});

test("a path with a newline stays one entry", () => {
  expect(parseNumstat("1\t1\ta\nb.ts\0")).toEqual(
    new Map([["a\nb.ts", { additions: 1, deletions: 1, binary: false }]]),
  );
});

test("a cut-off entry is dropped and the earlier ones are kept", () => {
  expect(parseNumstat("1\t2\tkept.ts\x005\t5\tcut")).toEqual(
    new Map([["kept.ts", { additions: 1, deletions: 2, binary: false }]]),
  );
  expect(parseNumstat("")).toEqual(new Map());
});
