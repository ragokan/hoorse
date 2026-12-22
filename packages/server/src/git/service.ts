// The daemon's git RPC handler: reads run concurrently, mutations for the same repository root
// are queued one after another (git index lock) so two taps cannot race each other.
import type { GitInboundRequest, GitOutboundMessage } from "@hoorse/protocol/git-messages";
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
import { findRepositoryRoot } from "./run.js";
import { readStatus } from "./status.js";
import { discoverRepos } from "./repos.js";
import { unreachableCommits } from "./worktree.js";

const queues = new Map<string, Promise<unknown>>();

async function serialized<T>(directory: string, run: () => Promise<T>): Promise<T> {
  let key = directory;
  try {
    key = (await findRepositoryRoot(directory)) ?? directory;
  } catch {
    // keep the raw folder as the queue key
  }
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  try {
    return await next;
  } finally {
    if (queues.get(key) === settled) queues.delete(key);
  }
}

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

const statusReads = sharedReads<Awaited<ReturnType<typeof readStatus>>>();
const commitReads = sharedReads<Awaited<ReturnType<typeof listCommits>>>();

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
  const requestId = message.requestId;
  switch (message.type) {
    case "git.repos.request": {
      const result = await discoverRepos(message.directory, message.refresh === true);
      return { type: "git.repos.response", payload: { requestId, ...result } };
    }
    case "git.worktree.unreachable.request": {
      const result = await unreachableCommits(message.directory);
      return { type: "git.worktree.unreachable.response", payload: { requestId, ...result } };
    }
    case "git.status.request": {
      const status = await statusReads.read(message.directory, () =>
        serialized(message.directory, () => readStatus(message.directory)),
      );
      return { type: "git.status.response", payload: { requestId, ...status } };
    }
    case "git.diff.request": {
      const result = await readFileDiff({
        directory: message.directory,
        path: message.path,
        originalPath: message.originalPath,
        staged: message.staged,
        context: message.context,
        ignoreWhitespace: message.ignoreWhitespace,
      });
      return {
        type: "git.diff.response",
        payload: { requestId, file: result.file, error: result.error },
      };
    }
    case "git.branches.request": {
      const result = await listBranches(message.directory, message.search, message.limit);
      return { type: "git.branches.response", payload: { requestId, ...result } };
    }
    case "git.commits.request": {
      const { directory, base, limit } = message;
      const result = await commitReads.read(JSON.stringify([directory, base, limit]), () =>
        listCommits(directory, base, limit),
      );
      return { type: "git.commits.response", payload: { requestId, ...result } };
    }
    case "git.commitDiff.request": {
      const result = await readCommitDiff(message.directory, message.sha);
      return { type: "git.commitDiff.response", payload: { requestId, ...result } };
    }
    case "git.stage.request": {
      const result = await serialized(message.directory, () =>
        stagePaths(message.directory, { paths: message.paths, all: message.all }),
      );
      return { type: "git.stage.response", payload: { requestId, error: result.error } };
    }
    case "git.unstage.request": {
      const result = await serialized(message.directory, () =>
        unstagePaths(message.directory, { paths: message.paths, all: message.all }),
      );
      return { type: "git.unstage.response", payload: { requestId, error: result.error } };
    }
    case "git.discard.request": {
      const result = await serialized(message.directory, () =>
        discardPaths(message.directory, message),
      );
      return { type: "git.discard.response", payload: { requestId, error: result.error } };
    }
    case "git.commit.request": {
      const result = await serialized(message.directory, () =>
        commitChanges(message.directory, { message: message.message, amend: message.amend }),
      );
      return {
        type: "git.commit.response",
        payload: { requestId, error: result.error, ...(result.sha ? { sha: result.sha } : {}) },
      };
    }
    case "git.branch.checkout.request": {
      const result = await serialized(message.directory, () =>
        checkoutBranch(message.directory, {
          branch: message.branch,
          create: message.create,
          startPoint: message.startPoint,
        }),
      );
      return {
        type: "git.branch.checkout.response",
        payload: {
          requestId,
          error: result.error,
          ...(result.branch ? { branch: result.branch } : {}),
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
        },
      };
    }
    case "git.stash.request": {
      const result = await serialized(message.directory, () =>
        stashAction(message.directory, message),
      );
      return { type: "git.stash.response", payload: { requestId, ...result } };
    }
    case "git.sync.request": {
      const result = await syncAction(message.directory, message, (run) =>
        serialized(message.directory, run),
      );
      return {
        type: "git.sync.response",
        payload: {
          requestId,
          ok: result.ok,
          error: result.error,
          ...(result.summary ? { summary: result.summary } : {}),
        },
      };
    }
    default:
      return message satisfies never;
  }
}
