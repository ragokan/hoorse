import { expect, test } from "bun:test";
import { isParentQuestion } from "./question-audience.js";

test("only native questions the plugin can answer qualify for delegation", () => {
  expect(isParentQuestion({ metadata: { kind: "question" } })).toBe(true);
  expect(isParentQuestion({ metadata: { kind: "question", humanOnly: false } })).toBe(true);
  expect(isParentQuestion({ metadata: { kind: "question", humanOnly: true } })).toBe(false);
  expect(isParentQuestion({ metadata: { kind: "other" } })).toBe(false);
  expect(isParentQuestion({})).toBe(false);
  expect(isParentQuestion(undefined)).toBe(false);
  expect(isParentQuestion(null)).toBe(false);
  expect(isParentQuestion({ metadata: [] })).toBe(false);
});
