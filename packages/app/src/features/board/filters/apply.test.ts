// What a Board read sends of the filter.
//   nsh test src/features/board/filters/apply.test.ts
import { expect, test } from "nsh/test";
import { trimFilter } from "./apply";

test("a read sends only the parts of the filter that ask for something", () => {
  expect(trimFilter({})).toEqual({});
  expect(trimFilter({ text: "  ", labels: [], assignees: [] })).toEqual({});
  expect(trimFilter({ text: " billing ", labels: [], assignees: ["@none"] })).toEqual({ text: "billing", assignees: ["@none"] });
  expect(trimFilter({ labels: ["bug"] })).toEqual({ labels: ["bug"] });
});
