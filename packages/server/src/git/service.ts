// The daemon's git RPC handler: reads run concurrently, mutations for the same repository root
// are queued one after another (git index lock) so two taps cannot race each other.
import type { GitInboundRequest, GitOutboundMessage } from "@hoorse/protocol/git-messages";
import type { GitCommitsPayload, GitStatusPayload } from "@hoorse/protocol/git";
import { readFileDiff, readCommitDiff } from "./diff.js";
import { listBranches, listCommits } from "./history.js";
import {
  checkoutBranch,
  commitChanges,
  discardPaths,
  stagePaths,
  stashAction,
  syncAction,
  unstagePaths,
} from "./mutations.js";
import { resolveRepository } from "./run.js";
import { readStatus } from "./status.js";
import { discoverRepos } from "./repos.js";
import { unreachableCommits } from "./worktree.js";

const queues = new Map<string, Promise<unknown>>();

async function serialized<T>(root: string, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(root) ?? Promise.resolve()).then(run, run);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(root, settled);
  try {
    return await next;
  } finally {
    if (queues.get(root) === settled) queues.delete(root);
  }
}

/** Runs `run` on the folder's repository, or answers with `refused` and why there is none. */
async function inRepository<T, F extends object>(
  directory: string,
  refused: F,
  run: (root: string) => Promise<T>,
): Promise<T | (F & { error: string })> {
  const found = await resolveRepository(directory);
  return "error" in found ? { ...refused, error: found.error } : run(found.root);
}

/** `inRepository` for a change: one at a time in each repository. */
const change = <T, F extends object>(
  directory: string,
  refused: F,
  run: (root: string) => Promise<T>,
) => inRepository(directory, refused, (root) => serialized(root, () => run(root)));

/**
 * The reads running now, by what they ask. The Git tab's surfaces ask for the same status and history
 * in one moment, and one run of git answers them all.
 */
function sharedReads<T>() {
  const running = new Map<string, { result: Promise<T>; asked: number }>();
  return {
    read(key: string, run: () => Promise<T>): Promise<T> {
      const found = running.get(key);
      // An older one may have missed the change that made this one be asked for.
      if (found && Date.now() - found.asked < 200) return found.result;
      const entry = { result: run(), asked: Date.now() };
      running.set(key, entry);
      const finished = () => {
        if (running.get(key) === entry) running.delete(key);
      };
      void entry.result.then(finished, finished);
      return entry.result;
    },
    forget: () => running.clear(),
  };
}

const statusReads = sharedReads<GitStatusPayload>();
const commitReads = sharedReads<GitCommitsPayload>();

const READS = new Set<GitInboundRequest["type"]>([
  "git.repos.request",
  "git.worktree.unreachable.request",
  "git.status.request",
  "git.diff.request",
  "git.branches.request",
  "git.commits.request",
  "git.commitDiff.request",
]);

export async function handleGitRequest(message: GitInboundRequest): Promise<GitOutboundMessage> {
  if (READS.has(message.type)) return answer(message);
  // A change: no read asked for from here on takes the answer of one from before it.
  const forget = () => {
    statusReads.forget();
    commitReads.forget();
  };
  forget();
  try {
    return await answer(message);
  } finally {
    forget();
  }
}

async function answer(message: GitInboundRequest): Promise<GitOutboundMessage> {
  const { requestId, directory } = message;
  switch (message.type) {
    case "git.repos.request": {
      const result = await discoverRepos(directory, message.refresh === true);
      return { type: "git.repos.response", payload: { requestId, ...result } };
    }
    case "git.worktree.unreachable.request": {
      const result = await inRepository(directory, {}, unreachableCommits);
      return { type: "git.worktree.unreachable.response", payload: { requestId, ...result } };
    }
    case "git.status.request": {
      const status = await statusReads.read(directory, async () => {
        const read = await change(directory, {}, readStatus);
        return { isRepo: read.error !== "Not a Git repository.", ...read };
      });
      return { type: "git.status.response", payload: { requestId, ...status } };
    }
    case "git.diff.request": {
      const result = await inRepository(directory, { file: null }, (root) =>
        readFileDiff(root, message),
      );
      return { type: "git.diff.response", payload: { requestId, ...result } };
    }
    case "git.branches.request": {
      const result = await inRepository(directory, { current: null, branches: [] }, (root) =>
        listBranches(root, message.search, message.limit),
      );
      return { type: "git.branches.response", payload: { requestId, ...result } };
    }
    case "git.commits.request": {
      const { base, limit } = message;
      const result = await commitReads.read(JSON.stringify([directory, base, limit]), () =>
        inRepository(directory, { baseRef: null, commits: [] }, (root) =>
          listCommits(root, base, limit),
        ),
      );
      return { type: "git.commits.response", payload: { requestId, ...result } };
    }
    case "git.commitDiff.request": {
      const result = await inRepository(directory, { files: [], truncated: false }, (root) =>
        readCommitDiff(root, message.sha),
      );
      return { type: "git.commitDiff.response", payload: { requestId, ...result } };
    }
    case "git.stage.request": {
      const result = await change(directory, {}, (root) => stagePaths(root, message));
      return { type: "git.stage.response", payload: { requestId, ...result } };
    }
    case "git.unstage.request": {
      const result = await change(directory, {}, (root) => unstagePaths(root, message));
      return { type: "git.unstage.response", payload: { requestId, ...result } };
    }
    case "git.discard.request": {
      const result = await change(directory, {}, (root) => discardPaths(root, message));
      return { type: "git.discard.response", payload: { requestId, ...result } };
    }
    case "git.commit.request": {
      const result = await change(directory, {}, (root) => commitChanges(root, message));
      return { type: "git.commit.response", payload: { requestId, ...result } };
    }
    case "git.branch.checkout.request": {
      const result = await change(directory, { reason: "invalid" as const }, (root) =>
        checkoutBranch(root, message),
      );
      return { type: "git.branch.checkout.response", payload: { requestId, ...result } };
    }
    case "git.stash.request": {
      const result = await change(directory, {}, (root) => stashAction(root, message));
      return { type: "git.stash.response", payload: { requestId, ...result } };
    }
    case "git.sync.request": {
      const result = await inRepository(directory, { ok: false }, (root) =>
        syncAction(root, message, (run) => serialized(root, run)),
      );
      return { type: "git.sync.response", payload: { requestId, ...result } };
    }
    default:
      return message satisfies never;
  }
}
