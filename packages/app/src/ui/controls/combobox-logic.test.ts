import { expect, test } from "nsh/test";
import { rankComboboxOptions } from "./combobox-logic";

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
