import { expect, test } from "bun:test";
import {
  directoryContains,
  findProjectByID,
  foldWorktreeProjects,
  linkedWorktree,
  worktreeOwner,
  type ListWorktrees,
  type WorktreeProject,
  type WorktreeRow,
} from "./project-worktrees";

function project(id: string, canonical: string, vcs?: string): WorktreeProject {
  return { id, canonical, vcs, sandboxes: [] };
}

function reader(rows: Record<string, readonly WorktreeRow[] | Error>): ListWorktrees {
  return async (projectID) => {
    const result = rows[projectID];
    if (result instanceof Error) throw result;
    return result ?? [];
  };
}

const source = project("source", "/code/app", "git");
const linked = (directory: string): WorktreeRow => ({ directory, strategy: "git" });

test("a directory-keyed project inside a recorded worktree folds into its source", async () => {
  const wt = "/data/opencode/worktree/abc/fat-frog";
  const projects = [
    source,
    project("stray", wt),
    project("nested", `${wt}/packages/app`),
    project("notes", "/home/me/notes"),
  ];
  const folded = await foldWorktreeProjects(projects, reader({ source: [linked(wt)] }));
  expect(folded.map((entry) => entry.id)).toEqual(["source", "notes"]);
  expect(folded[0]?.sandboxes).toEqual([wt]);
  expect(folded[1]?.sandboxes).toEqual([]);
});

test("a repository project is never folded, even at a recorded worktree folder", async () => {
  const wt = "/code/app-feature";
  const other = project("other", wt, "git");
  const folded = await foldWorktreeProjects(
    [source, other],
    reader({ source: [linked(wt)], other: [] }),
  );
  expect(folded.map((entry) => entry.id)).toEqual(["source", "other"]);
});

test("does not fold global or redirect settings for a distinct worktree family", async () => {
  const worktree = "/wt/recorded";
  const historical = project("historical", worktree);
  const alias = project("alias", worktree);
  const global = project("global", worktree);
  const listed = [source, historical, alias, global];
  const select = (rows: readonly WorktreeProject[]) => rows[0]!;
  const standalone = await foldWorktreeProjects(listed, reader({}), undefined, select);
  expect(standalone.map((entry) => entry.id)).toEqual([source.id, historical.id, global.id]);
  expect(findProjectByID(standalone, alias.id)?.canonical).toBe(worktree);
  const folded = await foldWorktreeProjects(
    listed,
    reader({ source: [linked(worktree)] }),
    undefined,
    select,
  );
  expect(folded.map((entry) => entry.id)).toEqual([source.id, global.id]);
  expect(worktreeOwner(folded, worktree)?.id).toBe(source.id);
  expect(findProjectByID(folded, alias.id)).toBeUndefined();
});

test("checkout roots and the owner's own folder are not linked worktrees", async () => {
  const projects = [source, project("clone", "/elsewhere/clone"), project("self", "/code/app/x")];
  const folded = await foldWorktreeProjects(
    projects,
    reader({
      source: [
        { directory: "/code/app" },
        { directory: "/elsewhere/clone" },
        { directory: "/code/app", strategy: "git" },
      ],
    }),
  );
  expect(folded.map((entry) => entry.id)).toEqual(["source", "clone", "self"]);
  expect(folded[0]?.sandboxes).toEqual([]);
});

test("a sibling folder with the same name prefix is not inside the worktree", async () => {
  expect(directoryContains("/wt/a", "/wt/a")).toBe(true);
  expect(directoryContains("/wt/a/", "/wt/a/b")).toBe(true);
  expect(directoryContains("C:\\wt\\a", "C:\\wt\\a\\b")).toBe(true);
  expect(directoryContains("/wt/a", "/wt/ab")).toBe(false);
});

test("an owner whose worktrees cannot be read keeps its folders listed", async () => {
  const projects = [source, project("stray", "/wt/a")];
  const folded = await foldWorktreeProjects(projects, reader({ source: new Error("boom") }));
  expect(folded.map((entry) => entry.id)).toEqual(["source", "stray"]);
});

test("a cancelled read ends the projection", async () => {
  const controller = new AbortController();
  const listWorktrees: ListWorktrees = async () => {
    controller.abort();
    throw new Error("aborted");
  };
  await expect(foldWorktreeProjects([source], listWorktrees, controller.signal)).rejects.toThrow(
    "aborted",
  );
});

test("only folders that absorbed a project become the owner's sandboxes", async () => {
  const folded = await foldWorktreeProjects(
    [source, project("stray", "/wt/a/pkg")],
    reader({ source: [linked("/wt/a"), linked("/wt/unused")] }),
  );
  expect(folded.map((entry) => [entry.id, entry.sandboxes])).toEqual([["source", ["/wt/a"]]]);
  const untouched = await foldWorktreeProjects([source], reader({ source: [linked("/wt/a")] }));
  expect(untouched[0]?.sandboxes).toEqual([]);
});

test("a folder two projects recorded has no single source and stays listed", async () => {
  const other = project("other", "/code/other", "git");
  const projects = [source, other, project("shared", "/wt/shared"), project("only", "/wt/only")];
  const folded = await foldWorktreeProjects(
    projects,
    reader({ source: [linked("/wt/shared"), linked("/wt/only")], other: [linked("/wt/shared")] }),
  );
  expect(folded.map((entry) => entry.id)).toEqual(["source", "other", "shared"]);
});

test("a session folder resolves to the most specific recorded worktree", async () => {
  const outer = { ...project("outer", "/code/outer", "git"), sandboxes: ["/wt/a"] };
  const inner = { ...project("inner", "/code/inner", "git"), sandboxes: ["/wt/a/b"] };
  expect(worktreeOwner([outer, inner], "/wt/a/b/pkg/x")?.id).toBe("inner");
  expect(worktreeOwner([outer, inner], "/wt/a/pkg")?.id).toBe("outer");
  expect(worktreeOwner([outer, inner], "/wt/ab")).toBeUndefined();
});

// OpenCode 2.6.3/2.6.4: a worktree made by worktree.create keeps the repository's project (its `sandboxes` stay
// empty) and shows only in worktree.list. Remove worktree finds it there.
test("every linked worktree OpenCode lists is the owner's, with no directory-keyed project needed", async () => {
  const folded = await foldWorktreeProjects(
    [source],
    reader({
      source: [
        linked("/data/wt/abc/brave-otter"),
        { directory: "/elsewhere/clone" },
        { directory: "/code/app", strategy: "git" },
      ],
    }),
  );
  expect(folded[0]?.sandboxes).toEqual([]);
  expect(folded[0]?.worktrees).toEqual(["/data/wt/abc/brave-otter"]);
  expect(linkedWorktree(folded, "/data/wt/abc/brave-otter")).toEqual({
    projectID: "source",
    directory: "/data/wt/abc/brave-otter",
  });
  expect(linkedWorktree(folded, "/data/wt/abc/brave-otter/packages/app")).toEqual({
    projectID: "source",
    directory: "/data/wt/abc/brave-otter",
  });
  // The repository's own folder, a checkout root without a strategy and a sibling are no linked worktree.
  expect(linkedWorktree(folded, "/code/app")).toBeUndefined();
  expect(linkedWorktree(folded, "/elsewhere/clone")).toBeUndefined();
  expect(linkedWorktree(folded, "/data/wt/abc/brave-otter-2")).toBeUndefined();
});

test("a folded directory-keyed worktree is a linked worktree of its source too", async () => {
  const wt = "/data/wt/abc/fat-frog";
  const folded = await foldWorktreeProjects(
    [source, project("stray", wt)],
    reader({ source: [linked(wt)] }),
  );
  expect(linkedWorktree(folded, `${wt}/src`)).toEqual({ projectID: "source", directory: wt });
});
