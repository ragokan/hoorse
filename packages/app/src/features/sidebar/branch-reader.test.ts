// The sidebar's branch labels (historyBranchQuery): the Git gate by project id, event invalidation that re-reads at
// once, the retry wait after an empty or failed answer, and reads that land out of order.
//   nsh test src/features/sidebar/branch-reader.test.ts
import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import type { Core } from "../../core";
import { BRANCH_FRESH_MS, BRANCH_RETRY_MS, branchReaderFor, createBranchReader, isGitProject, type GitGateProject } from "./branch-reader";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A reader over scripted reads: `answers` are taken in order, each a value, an Error or a pending promise. */
function setup(answers: Array<string | Error | Promise<string>>, git = true, active: () => boolean = () => true) {
  let clock = 1_000_000;
  const reads: string[] = [];
  const reader = createBranchReader({
    now: () => clock,
    read: (hostId, directory) => {
      reads.push(`${hostId}:${directory}`);
      const next = answers.shift();
      if (next === undefined) return Promise.resolve("main");
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next);
    },
    isGit: () => git,
    active,
  });
  return { reader, reads, advance: (ms: number) => void (clock += ms) };
}

test("reads a Git folder's branch once and keeps it for five seconds", async () => {
  const { reader, reads, advance } = setup(["main"]);
  expect(reader.branch("local", "/work/app")).toBe("");
  await flush();
  expect(reader.branch("local", "/work/app")).toBe("main");
  advance(BRANCH_FRESH_MS - 1);
  reader.branch("local", "/work/app");
  expect(reads).toHaveLength(1);
  advance(2);
  reader.branch("local", "/work/app");
  expect(reads).toHaveLength(2);
});

test("a folder outside a Git project is never read", async () => {
  const { reader, reads } = setup(["main"], false);
  expect(reader.branch("local", "/work/notes")).toBe("");
  await flush();
  expect(reads).toEqual([]);
});

const project = (extra: Partial<GitGateProject>): GitGateProject => ({ id: "prj_a", canonical: "/work/app", vcs: "git", sandboxes: ["/work/app"], ...extra });

test("the sidebar, History and the palette share one read per folder per Core", async () => {
  const projects = [project({})];
  let reads = 0;
  const host = {
    id: "local",
    projects: () => projects,
    git: {
      vcs: () => {
        reads++;
        return Promise.resolve({ data: { branch: { current: "main" } } });
      },
    },
  };
  const core = { host: (id: string) => (id === "local" ? host : undefined) } as unknown as Core;
  const reader = branchReaderFor(core);
  expect(branchReaderFor(core)).toBe(reader);
  // Three callers ask for the same folder: the sidebar (no project id), History (its project id) and the palette.
  expect(reader.branch("local", "/work/app")).toBe("");
  expect(reader.branch("local", "/work/app", "prj_a")).toBe("");
  expect(reader.branch("local", "/work/app")).toBe("");
  expect(reads).toBe(1);
  await flush();
  expect(reader.branch("local", "/work/app")).toBe("main");
  expect(reader.branch("local", "/work/app", "prj_a")).toBe("main");
  expect(reads).toBe(1);
});

test("the Git gate follows the session's project id, so a repo subdirectory keeps its branch", () => {
  const projects = [project({}), project({ id: "prj_notes", canonical: "/work/notes", vcs: undefined, sandboxes: ["/work/notes"] })];
  // The session's folder is inside the repo, not the project's canonical folder or a listed sandbox exactly.
  expect(isGitProject(projects, "/work/app/packages/web", "prj_a")).toBe(true);
  // A folded duplicate's old id still names the project.
  expect(isGitProject([project({ id: "prj_new", previousProjectIDs: ["prj_old"] })], "/elsewhere/app", "prj_old")).toBe(true);
  // A project without VCS is not Git, by id or by folder.
  expect(isGitProject(projects, "/work/notes", "prj_notes")).toBe(false);
  expect(isGitProject(projects, "/work/notes", undefined)).toBe(false);
  // Without an id the folder decides: the project's own folder, or a worktree that contains it.
  expect(isGitProject(projects, "/work/app", undefined)).toBe(true);
  expect(isGitProject([project({ sandboxes: ["/work/app", "/work/app-wt"] })], "/work/app-wt/src", undefined)).toBe(true);
  expect(isGitProject(projects, "/somewhere/else", "prj_unknown")).toBe(false);
  expect(isGitProject([], "/work/app", "prj_a")).toBe(false);
});

test("an invalidation re-reads the branch a row shows at once, with no other update", async () => {
  const { reader, reads } = setup(["main", "feature/x"]);
  const shown: string[] = [];
  effect(() => void shown.push(reader.branch("local", "/work/app")));
  await flush();
  expect(shown.at(-1)).toBe("main");
  expect(reads).toHaveLength(1);
  // vcs.branch.updated: nothing else touches the row, yet it reads the new branch.
  reader.invalidate("local", "/work/app");
  await flush();
  expect(reads).toHaveLength(2);
  expect(shown.at(-1)).toBe("feature/x");
});

test("an invalidation without a folder wakes every folder of that host and no other host", async () => {
  const { reader, reads } = setup([]);
  effect(() => void reader.branch("local", "/work/a"));
  effect(() => void reader.branch("local", "/work/b"));
  effect(() => void reader.branch("remote", "/work/a"));
  await flush();
  expect(reads).toHaveLength(3);
  reader.invalidate("local");
  await flush();
  expect(reads.slice(3).sort()).toEqual(["local:/work/a", "local:/work/b"]);
});

test("an empty answer waits a second before the next ask re-reads, and an invalidation skips the wait", async () => {
  const { reader, reads, advance } = setup(["", "", "main"]);
  reader.branch("local", "/work/app");
  await flush();
  expect(reads).toHaveLength(1);
  // The plugin may still be activating: asking again inside the wait does not re-read.
  advance(BRANCH_RETRY_MS - 1);
  reader.branch("local", "/work/app");
  reader.branch("local", "/work/app");
  expect(reads).toHaveLength(1);
  advance(2);
  reader.branch("local", "/work/app");
  expect(reads).toHaveLength(2);
  await flush();
  // plugin.updated: the VCS plugin is up; the next ask reads at once.
  reader.invalidate("local", "/work/app");
  expect(reader.branch("local", "/work/app")).toBe("");
  expect(reads).toHaveLength(3);
  await flush();
  expect(reader.branch("local", "/work/app")).toBe("main");
});

test("a failed read keeps the branch shown and is asked again after the wait, not on every ask", async () => {
  const { reader, reads, advance } = setup(["main", new Error("offline"), "feature"]);
  reader.branch("local", "/work/app");
  await flush();
  advance(BRANCH_FRESH_MS + 1);
  expect(reader.branch("local", "/work/app")).toBe("main");
  await flush();
  expect(reads).toHaveLength(2);
  // The failure did not blank the label, and asking right away does not read again.
  expect(reader.branch("local", "/work/app")).toBe("main");
  expect(reads).toHaveLength(2);
  advance(BRANCH_FRESH_MS + 1);
  reader.branch("local", "/work/app");
  expect(reads).toHaveLength(3);
  await flush();
  expect(reader.branch("local", "/work/app")).toBe("feature");
});

test("hidden: a stale branch is not read, an event marks it stale without a read, and the return reads once", async () => {
  const active = signal(true);
  const { reader, reads, advance } = setup(["main", "feature"], true, active);
  const shown: string[] = [];
  effect(() => void shown.push(reader.branch("local", "/work/app")));
  await flush();
  expect(shown.at(-1)).toBe("main");
  expect(reads).toHaveLength(1);
  active.set(false);
  advance(BRANCH_FRESH_MS + 1);
  // A row asking again while hidden gets the last known branch and starts no read.
  expect(reader.branch("local", "/work/app")).toBe("main");
  expect(reads).toHaveLength(1);
  // vcs.branch.updated while hidden marks the folder stale and wakes the row: still no read.
  reader.invalidate("local", "/work/app");
  await flush();
  expect(reads).toHaveLength(1);
  expect(shown.at(-1)).toBe("main");
  // Back on screen the row re-reads once, at once, with no call to the reader.
  active.set(true);
  await flush();
  expect(reads).toHaveLength(2);
  expect(shown.at(-1)).toBe("feature");
  // Visible again, the five-second freshness holds.
  reader.branch("local", "/work/app");
  expect(reads).toHaveLength(2);
});

test("a return from hidden within the freshness wait still reads again, once", async () => {
  const active = signal(true);
  const { reader, reads } = setup(["main", "feature"], true, active);
  const shown: string[] = [];
  effect(() => void shown.push(reader.branch("local", "/work/app")));
  await flush();
  expect(reads).toHaveLength(1);
  active.set(false);
  await flush();
  expect(reads).toHaveLength(1);
  // Fresh by the clock (no time passed), yet the app was away: every folder is stale on return.
  active.set(true);
  await flush();
  expect(reads).toHaveLength(2);
  expect(shown.at(-1)).toBe("feature");
  // A second return reads again, once.
  active.set(false);
  active.set(true);
  active.set(true);
  await flush();
  expect(reads).toHaveLength(3);
});

test("a read that lands after a newer one is dropped", async () => {
  const slow = deferred<string>();
  const { reader, reads } = setup([slow.promise, "new"]);
  const shown: string[] = [];
  effect(() => void shown.push(reader.branch("local", "/work/app")));
  expect(reads).toHaveLength(1);
  // The branch changes while the first read is still out: the second read answers first.
  reader.invalidate("local", "/work/app");
  await flush();
  expect(reads).toHaveLength(2);
  expect(shown.at(-1)).toBe("new");
  slow.resolve("old");
  await flush();
  expect(shown.at(-1)).toBe("new");
  expect(reader.branch("local", "/work/app")).toBe("new");
});
