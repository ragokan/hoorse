// The folder's Command Center rows: the tab and session shortcut actions' ids, ranks, keywords, shortcuts and what
// they dispatch.
//   nsh test src/features/palette/logic/folder-contributions.test.ts
import { expect, test } from "nsh/test";
import type { ShortcutKey } from "./contributions";
import { buildFolderCommandCenterContributions, type FolderActionDefinition } from "./folder-contributions";

test("the tab and session shortcut rows: ranks, keywords, the action's shortcut and its own action", () => {
  const dispatched: FolderActionDefinition[] = [];
  const rows = buildFolderCommandCenterContributions({
    sessionActive: true,
    shortcutKeys: (id) => [[id]] as unknown as ShortcutKey[][],
    icon: () => undefined,
    capabilities: {},
    activeTabKind: "files",
    currentBranch: null,
    dispatch: (action) => void dispatched.push(action),
    copyPath: () => {},
    copyBranchName: () => {},
  });
  const ids = ["tab:previous", "tab:next", "tab:close-current", "session:rename", "session:archive"];
  const shortcuts = rows.filter((row) => ids.includes(row.id));
  expect(shortcuts.map((row) => [row.id, row.rank, row.keywords, row.visibility, row.presentation.kind === "action" && row.presentation.shortcutKeys])).toEqual([
    ["tab:previous", 30, ["tab", "previous", "switch", "navigate"], "query", [["folder.tab.navigate.previous"]]],
    ["tab:next", 31, ["tab", "next", "switch", "navigate"], "query", [["folder.tab.navigate.next"]]],
    ["tab:close-current", 32, ["tab", "close", "current", "panel"], "query", [["folder.tab.close.current"]]],
    ["session:rename", 21, ["rename", "title", "name", "label"], "query", [["session.rename"]]],
    ["session:archive", 20, ["archive", "hide", "session"], "query", [["session.archive"]]],
  ]);
  for (const row of shortcuts) row.run();
  expect(dispatched).toEqual(["folder.tab.navigate.previous", "folder.tab.navigate.next", "folder.tab.close.current", "session.rename", "session.archive"].map((id) => ({ id, scope: "folder" })));
});
