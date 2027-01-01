// Throwaway entry: the fixture app with the Changes tab and Track C's commit box, branch button,
// sync actions, history and commit diff registered through the contract slots, for the Git
// feature's tests and screenshots. The fixture host's repositories are seeded below and can be
// changed from a test through host messages: git.nested (parent folder with two nested repos + a
// submodule), git.link (connection status), git.open-changes (open the tab, optionally for one
// repo root), git.open-repository (openRepository), git.edit (mutate a repository's working files
// and emit filesystem.changed), git.repo (merge fields into one repository and emit), git.fail (a
// daemon error field on repos/status/diff, or a stage refusal), git.truncated (git.repos truncated flag), git.no-track-c
// (remove Track C's slots and dialogs to see the fallback), git.stats (write the fake's read logs to
// Storage).
import { host, mount, platform, Storage } from "nsh";
import { createFixtureCore, fixtureLink, fixtureTransport, FOLDERS, fakeVcsFile } from "../../../core/fixtures";
import { HoorseApp } from "../../../app";
import { registerFilesFeature } from "../../files";
import { registerPanelFeature } from "../../panel";
import { registerSessionFeature } from "../../session";
import { registerGitFeature } from "../register";
import { openChangesTab, openRepository } from "../contracts";
import { uninstallGitComponents } from "../register-c";

const core = createFixtureCore();
const transport = fixtureTransport(core);
// The idle session's folder is a repository with two changed files (the fixture default).
registerFilesFeature();
registerPanelFeature();
registerGitFeature();
registerSessionFeature(core);

// With `@hoorse:git-dev/hold-diff` set, OpenCode's diff answers from the tree as it was asked and
// arrives only after `git.release-diff` (a slow read of a large repository).
let releaseDiff = () => {};
const diffHeld = Storage.getItem("@hoorse:git-dev/hold-diff").then((hold) =>
  hold ? new Promise<void>((resolve) => (releaseDiff = resolve)) : undefined,
);
const call = transport.call.bind(transport);
transport.call = async (input, options) => {
  const answer = call(input, options);
  if (input.path === "/api/vcs/diff") await diffHeld;
  return answer;
};
host.on("git.release-diff", () => releaseDiff());

// From `git.hold-file-diffs` until `git.release-file-diffs`, the diff of a file (the Git tab's) waits.
let releaseFileDiffs = () => {};
host.on("git.hold-file-diffs", () => {
  const git = transport.git;
  const diff = git.diff.bind(git);
  const held = new Promise<void>((resolve) => (releaseFileDiffs = resolve));
  git.diff = ((input: Parameters<typeof diff>[0]) => held.then(() => diff(input))) as unknown as typeof diff;
});
host.on("git.release-file-diffs", () => releaseFileDiffs());

host.on<{ status: "online" | "offline" | "connecting" }>("git.link", (data) => {
  fixtureLink(core).setStatus(data.status);
});

// Make the session folder hold two nested repos (alpha with changes + a commit ahead, beta with one
// change) and a clean submodule gamma: the folder itself is not a repository.
host.on("git.nested", () => {
  // A parent folder with repositories is not a git work tree: no native VCS provider, no branch.
  const alpha = transport.git.repo(FOLDERS.aurora + "/alpha");
  alpha.working = [
    fakeVcsFile("a.txt", "modified", "@@ -1,1 +1,2 @@\n one\n+two"),
    fakeVcsFile("new.txt", "added", "@@ -0,0 +1,2 @@\n+n1\n+n2"),
  ];
  alpha.committed = [fakeVcsFile("a.txt", "modified", "@@ -1,1 +1,2 @@\n one\n+two")];
  // One commit ahead of main, changing a.txt by +1 line (the "commits ahead" part of the pill).
  alpha.commits = [
    {
      sha: "a1b2c3d",
      shortSha: "a1b2c3d",
      subject: "Add two to a.txt",
      authorName: "Fixture Author",
      authorDate: "2026-12-15T10:00:00.000Z",
      isOnRemote: false,
      files: [fakeVcsFile("a.txt", "modified", "@@ -1,1 +1,2 @@\n one\n+two")],
    },
  ];
  alpha.ahead = 1;
  alpha.upstream = "origin/main";
  transport.git.nestedRepo(FOLDERS.aurora, "alpha");
  const beta = transport.git.nestedRepo(FOLDERS.aurora, "beta");
  beta.working = [fakeVcsFile("b.txt", "modified", "@@ -1,1 +1,2 @@\n b\n+b2")];
  beta.branch = { current: "feature", default: "main" };
  const gamma = transport.git.nestedRepo(FOLDERS.aurora, "gamma", { submodule: true });
  gamma.working = [];
  gamma.committed = [];
  transport.emit("plugin.updated", {}, { location: { directory: FOLDERS.aurora } });
  transport.emit("filesystem.changed", {}, { location: { directory: FOLDERS.aurora } });
});

// A folder of many repositories (like ~/coding): `count` checkouts, `dirty` of them with one modified
// file, `ahead` commits ahead of main in each. The folder itself is not a repository.
host.on<{ count: number; dirty?: number; ahead?: number }>("git.many", (data) => {
  transport.git.repo(FOLDERS.aurora).provider = undefined;
  transport.git.manyRepos(FOLDERS.aurora, data.count, { dirty: data.dirty ?? 0, ahead: data.ahead ?? 0 });
  transport.emit("plugin.updated", {}, { location: { directory: FOLDERS.aurora } });
});

// `count` file writes in the session folder (each emits filesystem.changed, as OpenCode does).
host.on<{ count?: number }>("git.write", (data) => {
  for (let index = 0; index < (data.count ?? 1); index += 1) {
    transport.emit("filesystem.changed", {}, { location: { directory: FOLDERS.aurora } });
  }
});

// An agent's write to the session folder's repository. OpenCode 2.6 sends no event for one.
// A released 0.1.5 daemon: its commits answer carries no `total`.
host.on("git.old-daemon", () => {
  const commits = transport.git.commits.bind(transport.git);
  transport.git.commits = (directory) => {
    const { total: _, ...answer } = commits(directory);
    return answer;
  };
});
host.on<{ file: string }>("git.agent-wrote", (data) => {
  const repo = transport.git.repo(FOLDERS.aurora);
  repo.working = [...repo.working, fakeVcsFile(data.file, "added", "@@ -0,0 +1,1 @@\n+x")];
});

// Any other native event, as OpenCode sends it: a session event names its folder or only its session.
host.on<{ type: string; directory?: string; sessionID?: string }>("git.event", (data) => {
  const location = data.directory ? { location: { directory: data.directory } } : {};
  transport.emit(data.type, data.sessionID ? { sessionID: data.sessionID } : {}, location);
});

// A branch moved in the session folder (plugin / vcs events make the pill discover again).
host.on("git.branch-moved", () => {
  transport.emit("vcs.branch.updated", {}, { location: { directory: FOLDERS.aurora } });
});

// Work done outside the app, in a terminal or an editor: it sends no event.
host.on<{ commit?: string[]; amend?: string }>("git.outside", (data) => {
  if (data.commit) {
    transport.git.stage(FOLDERS.aurora, { paths: data.commit });
    transport.git.commit(FOLDERS.aurora, { message: "From a terminal" });
  }
  if (data.amend) {
    const repo = transport.git.repo(FOLDERS.aurora);
    const [last, ...earlier] = repo.commits ?? [];
    repo.commits = [{ ...last!, sha: "amended", shortSha: "amended", subject: data.amend }, ...earlier];
  }
});

// From `git.hold-status` until `git.release-status`, a status read waits.
let releaseStatus = () => {};
host.on("git.hold-status", () => {
  const client = transport.gitClient();
  const held = new Promise<void>((resolve) => (releaseStatus = resolve));
  transport.gitClient = () => ({ ...client, getGitStatus: (directory) => held.then(() => client.getGitStatus(directory)) });
});
host.on("git.release-status", () => releaseStatus());

// The reads the app made so far: counts per RPC (diffs too) and the replies' JSON bytes (Storage key
// @hoorse:git-dev/reads), then `git.reads-reset` starts a new window.
let readSeq = 0;
host.on("git.reads", () => {
  readSeq += 1;
  const counts: Record<string, number> = { repos: 0, status: 0, commits: 0 };
  const bytes: Record<string, number> = { repos: 0, status: 0, commits: 0 };
  for (const read of transport.git.readLog) {
    counts[read.rpc] = (counts[read.rpc] ?? 0) + 1;
    bytes[read.rpc] = (bytes[read.rpc] ?? 0) + read.bytes;
  }
  counts.diff = transport.git.diffCalls.length;
  void Storage.setItem("@hoorse:git-dev/reads", JSON.stringify({ seq: readSeq, counts, bytes })).catch(() => {});
});
host.on("git.reads-reset", () => {
  transport.git.readLog.length = 0;
  transport.git.diffCalls.length = 0;
});

host.on<{ repoRoot?: string; folder?: string } | null>("git.open-changes", (payload) => {
  const data = payload ?? {};
  openChangesTab({ scope: { hostId: "local", folder: data.folder ?? FOLDERS.aurora, sessionId: "ses_fx_idle" }, ...(data.repoRoot ? { repoRoot: data.repoRoot } : {}) });
});

host.on<{ repoRoot: string }>("git.open-repository", (data) => {
  openRepository({ hostId: "local", folder: FOLDERS.aurora, sessionId: "ses_fx_idle" }, data.repoRoot);
});

// A folder outside any repository: its fixture repository stops being a git repository.
host.on<{ directory: string }>("git.no-repo", (data) => {
  transport.git.repo(data.directory).provider = undefined;
  transport.emit("vcs.branch.updated", {}, { location: { directory: data.directory } });
});

host.on<{ directory: string }>("git.emit", (data) => {
  transport.emit("filesystem.changed", {}, { location: { directory: data.directory } });
});

// A test edits a repository after it is open: replaces its working files and emits filesystem.changed
// at its root and at the session folder (as the daemon's watcher would).
host.on<{
  directory: string;
  files: { file: string; status: "added" | "deleted" | "modified"; patch: string; binary?: boolean; tooLarge?: boolean }[];
  staged?: string[];
  untracked?: string[];
  commit?: { file: string; status: "added" | "deleted" | "modified"; patch: string }[];
  commits?: { sha: string; shortSha: string; subject: string; authorName: string; authorDate: string; isOnRemote: boolean; files: { file: string; status: "added" | "deleted" | "modified"; patch: string; binary?: boolean; tooLarge?: boolean }[] }[];
  ahead?: number;
  branch?: { current?: string; default?: string };
  upstream?: string | null;
}>("git.edit", (data) => {
  const repo = transport.git.repo(data.directory);
  if (data.files) {
    repo.working = data.files.map((file) => ({ ...fakeVcsFile(file.file, file.status, file.patch), ...(file.binary ? { binary: true } : {}), ...(file.tooLarge ? { tooLarge: true } : {}) }));
    repo.untracked = undefined;
    repo.staged = undefined;
  }
  if (data.staged) repo.staged = data.staged;
  if (data.untracked) repo.untracked = data.untracked;
  if (data.commits) repo.commits = data.commits.map((commit) => ({ ...commit, files: commit.files.map((file) => ({ ...fakeVcsFile(file.file, file.status, file.patch), ...(file.binary ? { binary: true } : {}), ...(file.tooLarge ? { tooLarge: true } : {}) })) }));
  if (data.commit !== undefined) repo.committed = data.commit.map((file) => fakeVcsFile(file.file, file.status, file.patch));
  if (data.ahead !== undefined) repo.ahead = data.ahead;
  if (data.branch) repo.branch = data.branch;
  if (data.upstream !== undefined) repo.upstream = data.upstream;
  transport.emit("filesystem.changed", {}, { location: { directory: data.directory } });
  transport.emit("filesystem.changed", {}, { location: { directory: FOLDERS.aurora } });
});

// Merge fields into one repository (branches, upstream, ahead, behind, ...) and notify readers.
// `src/dispatch/backoff.ts` staged as a rename of delay.ts. The diff answers as the daemon does: asked
// without the old path, git sees a new file. The unstaged paths land in Storage (@hoorse:git-dev/unstaged).
host.on("git.renamed", () => {
  const renamed = "src/dispatch/backoff.ts";
  const from = "src/dispatch/delay.ts";
  const git = transport.git;
  const status = git.status.bind(git);
  git.status = (directory) => {
    const reply = status(directory);
    const files = reply.files?.map((file) => (file.path === renamed && file.staged ? { ...file, index: "R" as const, originalPath: from } : file));
    return { ...reply, files };
  };
  const diff = git.diff.bind(git);
  git.diff = (input) => {
    const reply = diff(input);
    if (input.path !== renamed || !input.staged || !reply.file) return reply;
    const lines = ["export function backoff(attempt: number): number {", "  const base = Math.min(30_000, 2 ** attempt * 100);", "  return Math.round(Math.random() * base);", "}"];
    const patch =
      input.originalPath === from
        ? `@@ -1,3 +1,4 @@\n ${lines[0]}\n-  return Math.min(30_000, 2 ** attempt * 100);\n+${lines[1]}\n+${lines[2]}\n ${lines[3]}`
        : `@@ -0,0 +1,4 @@\n${lines.map((line) => `+${line}`).join("\n")}`;
    return { ...reply, file: { ...reply.file, patch } };
  };
  const unstage = git.unstage.bind(git);
  git.unstage = (directory, input) => {
    void Storage.setItem("@hoorse:git-dev/unstaged", JSON.stringify(input.paths ?? []));
    return unstage(directory, input);
  };
  git.repo(FOLDERS.aurora).staged = [renamed];
  transport.emit("filesystem.changed", {}, { location: { directory: FOLDERS.aurora } });
});

// `count` untracked files of which the status says more exist, as the daemon answers over its limit
// (`truncated`), or as an older daemon did (`error`).
host.on<{ count: number; answer: { truncated?: boolean; error?: string } }>("git.many-files", (data) => {
  const repo = transport.git.repo(FOLDERS.aurora);
  const patch = "@@ -0,0 +1,1 @@\n+x";
  repo.working = Array.from({ length: data.count }, (_, i) => fakeVcsFile(`node_modules/left-pad/dist/module-${String(i).padStart(5, "0")}.js`, "added", patch));
  const status = transport.git.status.bind(transport.git);
  transport.git.status = (directory) => ({ ...status(directory), ...data.answer });
  transport.emit("filesystem.changed", {}, { location: { directory: FOLDERS.aurora } });
});

host.on<{ directory: string; patch: Record<string, unknown> }>("git.repo", (data) => {
  Object.assign(transport.git.repo(data.directory), data.patch);
  transport.emit("filesystem.changed", {}, { location: { directory: data.directory } });
  transport.emit("filesystem.changed", {}, { location: { directory: FOLDERS.aurora } });
});

host.on<{ key: "repos" | "status" | "diff" | "stage"; message: string | null }>("git.fail", (data) => {
  if (data.message === null) transport.git.failures.delete(data.key);
  else transport.git.failures.set(data.key, data.message);
});

host.on<{ value: boolean }>("git.truncated", (data) => {
  transport.git.reposTruncated = data.value;
});

host.on("git.stats", () => {
  void Storage.setItem("@hoorse:git-dev/stats", JSON.stringify({ repos: transport.git.reposCalls, diff: transport.git.diffCalls })).catch(() => {});
});

host.on("git.no-track-c", () => {
  uninstallGitComponents();
});

// The screens test names its output folder after the running platform ("web", "android", "ios", "macos").
void Storage.setItem("harness.platform", platform.os).catch(() => {});

mount(() => <HoorseApp core={core} />);
