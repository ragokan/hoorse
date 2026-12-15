// The command center's "Copy branch name" row reads the focused folder's branch. A session whose folder no project
// lists (a worktree created outside Hoorse) still belongs to its project by id: the branch shows.
//   nsh test src/features/palette/branch.test.ts
import { expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds } from "../../core/fixtures";
import { until } from "../../core/fixtures/test-helpers";
import { buildFolderContributions } from "./sources";
import type { CommandContext } from "./context";

const OUTSIDE = "/fixture/elsewhere/aurora-feature";

test("a session in a Git project's unlisted worktree still offers Copy branch name", async () => {
  const core = createFixtureCore({ now: Date.now(), streamDelayMs: 1 });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host to sync");
  const id = fixtureIds.working;
  const session = host.session(id)!;
  // The session keeps its project (Aurora, a Git project) but its folder is in none of Aurora's folders.
  (host as unknown as { patchSession(id: string, patch: (info: typeof session) => typeof session): void }).patchSession(id, (info) => ({
    ...info,
    location: { ...info.location, directory: OUTSIDE },
  }));
  const context = {
    serverId: "local",
    sessionID: id,
    directory: OUTSIDE,
    panelDirectory: OUTSIDE,
    focusedTabKind: "session",
    focusedTabSessionID: null,
    focusedTabFilePath: null,
    focusedSessionID: id,
    projectID: undefined,
    writable: true,
    archived: false,
    routeKind: "session",
  } as CommandContext;
  const rows = () => buildFolderContributions(core, context).map((row) => row.id);
  await until(() => rows().includes("folder:copy-branch-name"), "the branch to be read");
  expect(rows()).toContain("folder:copy-branch-name");
  core.dispose();
});
