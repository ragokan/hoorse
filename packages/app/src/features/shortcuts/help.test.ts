// Unit tests of the help dialog's rows (help.ts): the shipped keys each row draws, the catalog's titles and
// order, and the search by keywords.
//   nsh test src/features/shortcuts/help.test.ts
import { expect, test } from "nsh/test";
import { buildShortcutHelpSections, filterShortcutHelpSections, type ShortcutHelpRow } from "./help";

function row(id: string): ShortcutHelpRow | undefined {
  return buildShortcutHelpSections()
    .flatMap((section) => section.rows)
    .find((entry) => entry.id === id);
}

test("rows carry the catalog's titles in its order; terminal, Changes and Side chat rows are gone", () => {
  const sections = buildShortcutHelpSections();
  expect(sections.map((section) => section.title)).toEqual(["General", "Folders & Sessions", "Side panel", "Layout", "Agent Input"]);
  expect(sections[0]!.rows.map((entry) => entry.label)).toEqual(["Toggle command center", "Search files", "Keyboard shortcuts", "Settings"]);
  expect(sections[1]!.rows.map((entry) => entry.id).slice(0, 2)).toEqual(["new-agent", "new-workspace"]);
  expect(row("new-agent")?.label).toBe("Add project");
  expect(sections[2]!.rows.map((entry) => entry.label)).toEqual(["Files", "Close panel tab", "Previous tab", "Next tab"]);
  for (const id of ["folder-terminal-new", "folder-tab-target-changes", "side-chat"]) expect(row(id)).toBeUndefined();
});

test("keys are the shipped ones: display keys for the digit family and ?, Not set for none", () => {
  expect(row("session-jump-index")?.chord).toEqual([["mod", "1-9"]]);
  expect(row("show-shortcuts")?.chord).toEqual([["?"]]);
  expect(row("show-shortcuts")?.note).toBe("Available when focus is not in a text field.");
  expect(row("command-center-toggle")?.chord).toEqual([["mod", "p"]]);
  expect(row("command-center-files")?.chord).toBeNull();
});

test("search reads a row's keywords, which Help does not show", () => {
  const hits = filterShortcutHelpSections(buildShortcutHelpSections(), "filters match").flatMap((section) => section.rows);
  expect(hits.map((entry) => entry.id)).toEqual(["history-select-all"]);
  expect(row("history-select-all")?.note).toBeUndefined();
});
