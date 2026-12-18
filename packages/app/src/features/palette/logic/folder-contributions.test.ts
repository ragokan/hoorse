// The folder's Command Center rows: what the tab and session shortcut actions dispatch.
//   nsh test src/features/palette/logic/folder-contributions.test.ts
import { expect, test } from "nsh/test";
import type { ShortcutKey } from "./contributions";
import { buildFolderCommandCenterContributions, type FolderActionDefinition } from "./folder-contributions";

test("each tab and session shortcut row runs its own folder action", () => {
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
  for (const row of shortcuts) row.run();
  expect(dispatched).toEqual(["folder.tab.navigate.previous", "folder.tab.navigate.next", "folder.tab.close.current", "session.rename", "session.archive"].map((id) => ({ id, scope: "folder" })));
});
