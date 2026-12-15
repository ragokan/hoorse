// The saved History filters read back: the expected values in "saved history filters" are what an earlier version read
// from the same saved state. The Archive and Status filters are retired (History lists only archived sessions, with no
// status), so a saved `archive` or `status` key is dropped like the retired `background` one.
//   nsh test src/features/history/logic/filters.test.ts
import { expect, test } from "nsh/test";
import { DEFAULT_HISTORY_FILTERS, readSavedFilters } from "./filters";

const all = { ...DEFAULT_HISTORY_FILTERS };
const saved = (state: unknown) => JSON.stringify({ state, version: 0 });

const cases: [string, unknown, typeof all, Record<string, unknown>?][] = [
  [
    "every preference",
    { subagents: "show", age: "90", ageDays: 20, folder: "f" },
    { subagents: "show", age: "90", ageDays: 20, folder: "all" },
  ],
  ["a custom age", { age: "custom", ageDays: 5 }, { ...all, age: "custom", ageDays: 5 }],
  ["the largest custom age", { ageDays: 3650 }, { ...all, ageDays: 3650 }],
  ["a custom age below one day", { age: "custom", ageDays: 0 }, { ...all, age: "custom" }],
  ["a custom age past the largest", { ageDays: 3651 }, all],
  ["a fractional custom age", { ageDays: 1.5 }, all],
  ["a custom age saved as text", { ageDays: "5" }, all],
  ["values that are none of the options", { age: "soon", subagents: null }, all],
  ["the retired background key", { background: "x", status: "failed" }, all, {}],
  ["the retired archive key", { archive: "archived", status: "failed" }, all, {}],
  ["the retired archive key with every value", { archive: "unarchived" }, all, {}],
  ["a key a newer build saved", { extra: { a: 1 }, archive: "archived" }, all, { extra: { a: 1 } }],
  ["a saved folder, which is session state", { folder: "x", status: "failed" }, all, {}],
  ["a saved status with a live preference", { status: "failed", subagents: "show" }, { ...all, subagents: "show" }, { subagents: "show" }],
  ["a state that is an array", ["a"], all, {}],
  ["a state that is text", "text", all, {}],
  ["a state that is null", null, all, {}],
];

for (const [name, state, expected, kept] of cases) {
  test(`reads ${name}`, () => {
    const read = readSavedFilters(saved(state));
    expect(read.filters).toEqual(expected);
    if (kept) expect(read.kept).toEqual(kept);
  });
}

test("reads the bare state an earlier port saved, and nothing from text that is not JSON", () => {
  expect(readSavedFilters(JSON.stringify({ subagents: "show" })).filters).toEqual({ ...all, subagents: "show" });
  expect(readSavedFilters("{")).toEqual({ filters: all, kept: {} });
  expect(readSavedFilters(null)).toEqual({ filters: all, kept: {} });
});

