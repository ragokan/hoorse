import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

const count = "number.integer >= 0 & number.safe";
const nonEmpty = "string >= 1";
const nonEmptyArray = type(nonEmpty).array();

/** Porcelain v2 status letters: "." is unchanged and "?" is untracked. */
export const GitPorcelainLetter = type(
  "'.' | 'M' | 'T' | 'A' | 'D' | 'R' | 'C' | 'U' | '?' | '!' | ' '",
);
export type GitPorcelainLetter = typeof GitPorcelainLetter.infer;

export const GitFileStatus = type({
  path: nonEmpty,
  "originalPath?": nonEmpty,
  index: GitPorcelainLetter,
  worktree: GitPorcelainLetter,
  untracked: "boolean",
  staged: "boolean",
  additions: count,
  deletions: count,
  stagedAdditions: count,
  stagedDeletions: count,
  "binary?": "boolean",
});
export type GitFileStatus = typeof GitFileStatus.infer;

export const GitFileChangeKind = type(
  "'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'unmerged' | 'untracked'",
);
export type GitFileChangeKind = typeof GitFileChangeKind.infer;

/** One file's bounded patch (512 KiB / 4000 lines); over that, `tooLarge` is true and `patch` is empty. */
export const GitFileDiff = type({
  path: nonEmpty,
  "originalPath?": nonEmpty,
  status: GitFileChangeKind,
  "patch?": "string",
  additions: count,
  deletions: count,
  "binary?": "boolean",
  "tooLarge?": "boolean",
});
export type GitFileDiff = typeof GitFileDiff.infer;

export const GitBranch = type({
  name: nonEmpty,
  current: "boolean",
  "upstream?": "string | null",
  "ahead?": count,
  "behind?": count,
  "subject?": "string",
  "committedAt?": "string",
});
export type GitBranch = typeof GitBranch.infer;

export const GitCommit = type({
  sha: nonEmpty,
  shortSha: nonEmpty,
  subject: "string",
  authorName: "string",
  authorDate: "string",
  isOnRemote: "boolean",
  "files?": GitFileDiff.array(),
});
export type GitCommit = typeof GitCommit.infer;

const gitOperation = type("'merge' | 'rebase' | 'cherry-pick' | 'revert'");

export const GitStatusRequest = type({
  type: "'git.status.request'",
  requestId: "string",
  directory: nonEmpty,
});
export type GitStatusRequest = typeof GitStatusRequest.infer;
export const GitStatusResponse = type({
  type: "'git.status.response'",
  payload: {
    requestId: "string",
    isRepo: "boolean",
    "branch?": "string | null",
    "detached?": "boolean",
    "unborn?": "boolean",
    // The commit checked out; absent from older daemons and before the first commit.
    "head?": "string",
    "upstream?": "string | null",
    "ahead?": count,
    "behind?": count,
    "operation?": gitOperation.or("null"),
    "files?": GitFileStatus.array(),
    // More files changed than are listed. Older daemons send an error instead.
    "truncated?": "boolean",
    "error?": "string | null",
  },
});
export type GitStatusResponse = typeof GitStatusResponse.infer;

export const GitDiffRequest = type({
  type: "'git.diff.request'",
  requestId: "string",
  directory: nonEmpty,
  path: nonEmpty,
  "originalPath?": nonEmpty,
  staged: "boolean",
  "context?": "0 <= number.integer <= 100",
  "ignoreWhitespace?": "boolean",
});
export type GitDiffRequest = typeof GitDiffRequest.infer;
export const GitDiffResponse = type({
  type: "'git.diff.response'",
  payload: {
    requestId: "string",
    "file?": GitFileDiff.or("null"),
    "error?": "string | null",
  },
});
export type GitDiffResponse = typeof GitDiffResponse.infer;

export const GitBranchesRequest = type({
  type: "'git.branches.request'",
  requestId: "string",
  directory: nonEmpty,
  "search?": "string",
  "limit?": "1 <= number.integer <= 500",
});
export type GitBranchesRequest = typeof GitBranchesRequest.infer;
export const GitBranchesResponse = type({
  type: "'git.branches.response'",
  payload: {
    requestId: "string",
    "current?": "string | null",
    "branches?": GitBranch.array(),
    "error?": "string | null",
  },
});
export type GitBranchesResponse = typeof GitBranchesResponse.infer;

export const GitCommitsRequest = type({
  type: "'git.commits.request'",
  requestId: "string",
  directory: nonEmpty,
  "base?": nonEmpty,
  "limit?": "1 <= number.integer <= 200",
});
export type GitCommitsRequest = typeof GitCommitsRequest.infer;
export const GitCommitsResponse = type({
  type: "'git.commits.response'",
  payload: {
    requestId: "string",
    "baseRef?": "string | null",
    "commits?": GitCommit.array(),
    // Lines HEAD changed since it left the base, each once. Older daemons send none.
    "total?": { additions: "number", deletions: "number" },
    "error?": "string | null",
  },
});
export type GitCommitsResponse = typeof GitCommitsResponse.infer;

export const GitCommitDiffRequest = type({
  type: "'git.commitDiff.request'",
  requestId: "string",
  directory: nonEmpty,
  sha: nonEmpty,
});
export type GitCommitDiffRequest = typeof GitCommitDiffRequest.infer;
export const GitCommitDiffResponse = type({
  type: "'git.commitDiff.response'",
  payload: {
    requestId: "string",
    "files?": GitFileDiff.array(),
    "truncated?": "boolean",
    "error?": "string | null",
  },
});
export type GitCommitDiffResponse = typeof GitCommitDiffResponse.infer;

/** A repository the daemon's `git.repos` found: the containing repo or one nested inside the folder. */
export const GitRepo = type({
  /** Absolute repository root (symlinks resolved). */
  root: nonEmpty,
  /** Relative to the requested folder; "." for the folder's own (containing) repository. */
  rel: "string",
  name: nonEmpty,
  "branch?": "string | null",
  "detached?": "boolean",
  /** Uncommitted files (tracked changes and untracked files). */
  changed: count,
  /** A submodule of an enclosing repository found in the same scan. */
  "submodule?": "boolean",
  /** The repository contains the requested folder (the folder is its root or a subfolder). */
  "containing?": "boolean",
});
export type GitRepo = typeof GitRepo.infer;

export const GitReposRequest = type({
  type: "'git.repos.request'",
  requestId: "string",
  directory: nonEmpty,
  "refresh?": "boolean",
});
export type GitReposRequest = typeof GitReposRequest.infer;
export const GitReposResponse = type({
  type: "'git.repos.response'",
  payload: {
    requestId: "string",
    "repos?": GitRepo.array(),
    "truncated?": "boolean",
    "error?": "string | null",
  },
});
export type GitReposResponse = typeof GitReposResponse.infer;

/** What removing a worktree would lose: the commits of its HEAD that no branch, tag or remote holds. */
export const GitWorktreeUnreachableRequest = type({
  type: "'git.worktree.unreachable.request'",
  requestId: "string",
  directory: nonEmpty,
});
export type GitWorktreeUnreachableRequest = typeof GitWorktreeUnreachableRequest.infer;
export const GitWorktreeUnreachableResponse = type({
  type: "'git.worktree.unreachable.response'",
  payload: {
    requestId: "string",
    "error?": "string | null",
    "count?": count,
    /** With a count above 0: a branch name the repository does not have, to keep them under. */
    "branch?": "string",
  },
});
export type GitWorktreeUnreachableResponse = typeof GitWorktreeUnreachableResponse.infer;

export const GitStageRequest = type({
  type: "'git.stage.request'",
  requestId: "string",
  directory: nonEmpty,
  "paths?": nonEmptyArray,
  "all?": "boolean",
});
export type GitStageRequest = typeof GitStageRequest.infer;
export const GitStageResponse = type({
  type: "'git.stage.response'",
  payload: { requestId: "string", "error?": "string | null" },
});
export type GitStageResponse = typeof GitStageResponse.infer;

export const GitUnstageRequest = type({
  type: "'git.unstage.request'",
  requestId: "string",
  directory: nonEmpty,
  "paths?": nonEmptyArray,
  "all?": "boolean",
});
export type GitUnstageRequest = typeof GitUnstageRequest.infer;
export const GitUnstageResponse = type({
  type: "'git.unstage.response'",
  payload: { requestId: "string", "error?": "string | null" },
});
export type GitUnstageResponse = typeof GitUnstageResponse.infer;

export const GitDiscardRequest = type({
  type: "'git.discard.request'",
  requestId: "string",
  directory: nonEmpty,
  paths: nonEmptyArray,
  /** The app confirmed that untracked and new files among the paths are removed from disk. */
  "untracked?": "boolean",
  /** The file was picked under Staged: it goes back to HEAD. Without it staged edits are kept. */
  "staged?": "boolean",
});
export type GitDiscardRequest = typeof GitDiscardRequest.infer;
export const GitDiscardResponse = type({
  type: "'git.discard.response'",
  payload: { requestId: "string", "error?": "string | null" },
});
export type GitDiscardResponse = typeof GitDiscardResponse.infer;

export const GitCommitRequest = type({
  type: "'git.commit.request'",
  requestId: "string",
  directory: nonEmpty,
  message: "string",
  "amend?": "boolean",
});
export type GitCommitRequest = typeof GitCommitRequest.infer;
export const GitCommitResponse = type({
  type: "'git.commit.response'",
  payload: {
    requestId: "string",
    "error?": "string | null",
    "sha?": "string",
  },
});
export type GitCommitResponse = typeof GitCommitResponse.infer;

export const GitBranchCheckoutRequest = type({
  type: "'git.branch.checkout.request'",
  requestId: "string",
  directory: nonEmpty,
  branch: nonEmpty,
  "create?": "boolean",
  "startPoint?": nonEmpty,
});
export type GitBranchCheckoutRequest = typeof GitBranchCheckoutRequest.infer;
export const GitBranchCheckoutResponse = type({
  type: "'git.branch.checkout.response'",
  payload: {
    requestId: "string",
    "error?": "string | null",
    "branch?": "string",
    "reason?": "'dirty' | 'invalid' | 'not_found' | null",
  },
});
export type GitBranchCheckoutResponse = typeof GitBranchCheckoutResponse.infer;

/** How "Stash & switch" names its stash, followed by the branch it switched to. */
export const SWITCH_STASH_PREFIX = "hoorse: switch to ";

export const GitStashRequest = type({
  type: "'git.stash.request'",
  requestId: "string",
  directory: nonEmpty,
  /** `find` reads the newest "Stash & switch" stash made on the current branch. */
  action: "'push' | 'pop' | 'find'",
  "message?": "string",
  /** The entry `pop` takes, as `find` returned it; without it the newest. */
  "entry?": "string",
});
export type GitStashRequest = typeof GitStashRequest.infer;
export const GitStashResponse = type({
  type: "'git.stash.response'",
  payload: { requestId: "string", "error?": "string | null", "entry?": "string | null" },
});
export type GitStashResponse = typeof GitStashResponse.infer;

export const GitSyncRequest = type({
  type: "'git.sync.request'",
  requestId: "string",
  directory: nonEmpty,
  action: "'fetch' | 'pull' | 'push'",
});
export type GitSyncRequest = typeof GitSyncRequest.infer;
export const GitSyncResponse = type({
  type: "'git.sync.response'",
  payload: {
    requestId: "string",
    "ok?": "boolean",
    "error?": "string | null",
    "summary?": "string",
  },
});
export type GitSyncResponse = typeof GitSyncResponse.infer;

/** Reply payloads without the correlation id, as the client methods and the app see them. */
export type GitStatusPayload = Omit<GitStatusResponse["payload"], "requestId">;
export type GitDiffPayload = Omit<GitDiffResponse["payload"], "requestId">;
export type GitBranchesPayload = Omit<GitBranchesResponse["payload"], "requestId">;
export type GitCommitsPayload = Omit<GitCommitsResponse["payload"], "requestId">;
export type GitCommitDiffPayload = Omit<GitCommitDiffResponse["payload"], "requestId">;
export interface GitMutationPayload {
  error: string | null;
}
export type GitCommitPayload = Omit<GitCommitResponse["payload"], "requestId">;
export type GitStashPayload = Omit<GitStashResponse["payload"], "requestId">;
export type GitBranchCheckoutPayload = Omit<GitBranchCheckoutResponse["payload"], "requestId">;
export type GitSyncPayload = Omit<GitSyncResponse["payload"], "requestId">;
export type GitReposPayload = Omit<GitReposResponse["payload"], "requestId">;
export type GitWorktreeUnreachablePayload = Omit<
  GitWorktreeUnreachableResponse["payload"],
  "requestId"
>;

/** Every git request and response, for the messages unions and dispatch. */
export const GitInboundSchemas = [
  GitReposRequest,
  GitStatusRequest,
  GitDiffRequest,
  GitBranchesRequest,
  GitCommitsRequest,
  GitCommitDiffRequest,
  GitStageRequest,
  GitUnstageRequest,
  GitDiscardRequest,
  GitCommitRequest,
  GitBranchCheckoutRequest,
  GitStashRequest,
  GitSyncRequest,
  GitWorktreeUnreachableRequest,
] as const;

export const GitOutboundSchemas = [
  GitReposResponse,
  GitStatusResponse,
  GitDiffResponse,
  GitBranchesResponse,
  GitCommitsResponse,
  GitCommitDiffResponse,
  GitStageResponse,
  GitUnstageResponse,
  GitDiscardResponse,
  GitCommitResponse,
  GitBranchCheckoutResponse,
  GitStashResponse,
  GitSyncResponse,
  GitWorktreeUnreachableResponse,
] as const;
