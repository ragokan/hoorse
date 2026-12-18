// The Command Center's root Actions rows (buildRootContributions), read without the overlay.
//   nsh test src/features/palette/root-rows.test.ts
import { expect, test } from "nsh/test";
import { createFixtureCore } from "../../core/fixtures";
import type { CommandContext } from "./context";
import { buildRootContributions } from "./sources";

const CONTEXT = { serverId: "", sessionID: null, directory: undefined, panelDirectory: undefined, focused: null } as unknown as CommandContext;

test("the palette's own Actions rows carry their rank, keywords, visibility, title, icon and shortcut", () => {
  const core = createFixtureCore();
  const own = buildRootContributions(core, CONTEXT)
    .filter((row) => ["add-project", "new-session", "toggle-left-sidebar"].includes(row.id))
    .map(({ run: _run, ...row }) => row);
  core.dispose();
  const row = (id: string, rank: number, keywords: string[], visibility: string, title: string, icon: object, shortcutKeys: string[][]) => ({
    id,
    group: "actions",
    groupRank: 0,
    rank,
    keywords,
    visibility,
    presentation: { kind: "action", title, sectionTitle: "Actions", icon, shortcutKeys },
  });
  expect(own).toEqual([
    row("add-project", 0, ["open", "project", "folder", "workspace", "repo"], "query", "Add project", { name: "folder-plus", strokeWidth: 2.2 }, [["mod", "o"]]),
    row("new-session", 1, ["new", "session", "agent", "folder"], "always", "New session", { name: "plus", strokeWidth: 2.4 }, [["mod", "n"]]),
    row("toggle-left-sidebar", 8, ["toggle", "sidebar", "left", "panel", "workspaces"], "query", "Toggle left sidebar", { name: "sidebar" }, [["ctrl", "b"]]),
  ]);
});
