// The line that says which owners the host limits the Board to.
//   nsh test src/features/board/owners-line.test.ts
import { expect, test } from "nsh/test";
import { ownersLine } from "./owners-line";

test("no line while no owners are set", () => {
  expect(ownersLine(undefined)).toBeNull();
  expect(ownersLine([])).toBeNull();
});

test("one owner is possessive, two are joined by \"and\", more by commas", () => {
  expect(ownersLine(["northwind"])).toBe("Only northwind's repositories · set on this host");
  expect(ownersLine(["northwind", "harbor"])).toBe("Only northwind and harbor repositories · set on this host");
  expect(ownersLine(["northwind", "harbor", "aurora"])).toBe("Only northwind, harbor and aurora repositories · set on this host");
});
