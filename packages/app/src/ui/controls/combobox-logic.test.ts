import { expect, test } from "nsh/test";
import { initialComboboxIndex, nextComboboxIndex, rankComboboxOptions } from "./combobox-logic";

const BRANCHES = ["main", "feature/retry-jitter", "fix/main-crash", "release/1.2"].map((name) => ({ value: name, label: name }));

test("an empty query keeps every option in order", () => {
  expect(rankComboboxOptions(BRANCHES, "  ").map((o) => o.value)).toEqual(BRANCHES.map((o) => o.value));
});

test("a query keeps matches, best first, ignoring case", () => {
  const ranked = rankComboboxOptions(BRANCHES, "MAIN").map((o) => o.value);
  expect(ranked[0]).toBe("main");
  expect(ranked).toContain("fix/main-crash");
  expect(ranked).not.toContain("release/1.2");
});

test("the description and searchText match a tier lower", () => {
  const options = [
    { value: "a", label: "Alpha", description: "gamma" },
    { value: "g", label: "Gamma" },
    { value: "h", label: "Hidden", searchText: "gamma" },
  ];
  expect(rankComboboxOptions(options, "gamma").map((o) => o.value)[0]).toBe("g");
  expect(rankComboboxOptions(options, "gamma").map((o) => o.value)).toContain("h");
});

test("arrow keys wrap; from none, down is the first and up the last", () => {
  expect(nextComboboxIndex(-1, 3, "down")).toBe(0);
  expect(nextComboboxIndex(-1, 3, "up")).toBe(2);
  expect(nextComboboxIndex(2, 3, "down")).toBe(0);
  expect(nextComboboxIndex(0, 3, "up")).toBe(2);
  expect(nextComboboxIndex(0, 0, "down")).toBe(-1);
});

test("the highlight starts on the chosen row unless searching", () => {
  expect(initialComboboxIndex(BRANCHES, "", "release/1.2")).toBe(3);
  expect(initialComboboxIndex(BRANCHES, "re", "release/1.2")).toBe(0);
  expect(initialComboboxIndex(BRANCHES, "", "gone")).toBe(0);
  expect(initialComboboxIndex([], "", "main")).toBe(-1);
});

test("with highlightFirst off, nothing starts highlighted unless the chosen row is listed", () => {
  expect(initialComboboxIndex(BRANCHES, "", null, false)).toBe(-1);
  expect(initialComboboxIndex(BRANCHES, "re", null, false)).toBe(-1);
  expect(initialComboboxIndex(BRANCHES, "", "release/1.2", false)).toBe(3);
});