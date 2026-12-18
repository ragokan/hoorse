// The sidebar's branch labels: a folder's current branch,
// read only for Git projects, kept fresh for five seconds, re-read when a row asks again after that or the folder
// is invalidated (vcs.branch.updated / plugin.updated / worktree.updated / worktree.resolved, or a gap in the
// event stream), or the app returns from hidden. An answer without a branch may be the VCS plugin still activating:
// it is asked again one second later, when the row next reads it (an invalidation does that at once).
import { computed, signal, untracked } from "nsh";
import { appDataActive } from "../../app/window/data-demand";
import { branchOf, worktreeOwner, type Core } from "../../core";

/** How long a known branch is kept before a row asking again re-reads it (staleTimeMs 5000). */
export const BRANCH_FRESH_MS = 5000;
/** How long an empty answer waits before the next ask may re-read it (the plugin may still be activating). */
export const BRANCH_RETRY_MS = 1000;

export interface BranchReaderDeps {
  /** The clock (a test's). */
  now?: () => number;
  /** Reads the folder's current branch ("" when it has none); rejects when the read fails. */
  read(hostId: string, directory: string): Promise<string>;
  /**
   * Whether the folder is in a Git project: the session's own project by id first (a session in a repo's
   * subdirectory still belongs to it), else the project whose folders contain the directory. Read tracked, so
   * a catalog that arrives late lets a waiting row ask.
   */
  isGit(hostId: string, directory: string, projectID: string | undefined): boolean;
  /**
   * Whether the app can show the labels (data demand), tracked: while false, `branch()` keeps its last known value
   * and starts no read; when it turns true again every folder is stale, and the rows read at once. Defaults to true.
   */
  active?: () => boolean;
}

/** The project fields the Git gate reads (the catalog's `Project`). */
export interface GitGateProject {
  id: string;
  canonical: string;
  vcs?: string;
  sandboxes: readonly string[];
  previousProjectIDs?: readonly string[];
}

/**
 * Whether a session's folder is in a Git project (`Boolean(project?.vcs)`, where the project is found by the
 * session's own project id): that project first (a session in a repo's subdirectory still
 * belongs to it), else the project whose folder is this one or whose worktree contains it.
 */
export function isGitProject(projects: readonly GitGateProject[], directory: string, projectID: string | undefined): boolean {
  const own = projectID ? projects.find((entry) => entry.id === projectID || entry.previousProjectIDs?.includes(projectID)) : undefined;
  const project = own ?? projects.find((entry) => entry.canonical === directory) ?? worktreeOwner(projects, directory);
  return Boolean(project?.vcs);
}

export interface BranchReader {
  /** A folder's branch ("" until known). Tracked: it changes when a read lands or the folder is invalidated. */
  branch(hostId: string, directory: string, projectID?: string): string;
  /**
   * Marks a host's folder (or every folder of the host) stale and wakes every row that reads a branch, so
   * the ones showing re-read now instead of at their next unrelated update.
   */
  invalidate(hostId: string, directory?: string): void;
}

const keyOf = (hostId: string, directory: string) => `${hostId}\u0000${directory}`;

const sharedReaders = new WeakMap<Core, BranchReader>();

/** The branch reader shared by the sidebar, History and the command center: one cache per Core. */
export function branchReaderFor(core: Core): BranchReader {
  const existing = sharedReaders.get(core);
  if (existing) return existing;
  const reader = createBranchReader({
    read: (hostId, directory) => {
      const store = untracked(() => core.host(hostId));
      return store ? store.git.vcs(directory).then(branchOf) : Promise.reject(new Error("The host is not available"));
    },
    isGit: (hostId, directory, projectID) => isGitProject(core.host(hostId)?.projects() ?? [], directory, projectID),
    active: () => appDataActive(),
  });
  sharedReaders.set(core, reader);
  return reader;
}

export function createBranchReader(deps: BranchReaderDeps): BranchReader {
  const now = deps.now ?? Date.now;
  const active = deps.active ?? (() => true);
  const branches = signal<Readonly<Record<string, string>>>({});
  /** Bumped by an invalidation: every branch() reads it, so the rows ask again. */
  const epoch = signal(0);
  /**
   * How many times the app has returned from hidden, which leaves every folder stale: a derived count, so the rows
   * that read it ask again when it changes, with nothing written for it.
   */
  let wasActive = untracked(active);
  const returns = computed((previous: number | undefined): number => {
    const now = active();
    const returned = now && !wasActive;
    wasActive = now;
    return (previous ?? 0) + (returned ? 1 : 0);
  });
  const askedAt = new Map<string, number>();
  /** The returns counted when a folder was last asked: a later return makes the answer stale. */
  const askedReturns = new Map<string, number>();
  /** The latest read per folder: an older one that lands after it is dropped. */
  const latest = new Map<string, number>();
  let sequence = 0;

  const read = (key: string, hostId: string, directory: string) => {
    const mine = ++sequence;
    latest.set(key, mine);
    askedAt.set(key, now());
    askedReturns.set(key, untracked(returns));
    deps.read(hostId, directory).then(
      (value) => {
        if (latest.get(key) !== mine) return;
        // The throttle runs from the answer: an empty one is asked again after BRANCH_RETRY_MS.
        askedAt.set(key, now());
        branches.update((map) => (map[key] === value ? map : { ...map, [key]: value }));
      },
      () => {
        if (latest.get(key) !== mine) return;
        // A failed read keeps what is shown (react-query keeps data on error) and is asked again after the retry wait.
        askedAt.set(key, now());
      },
    );
  };

  return {
    branch(hostId, directory, projectID) {
      epoch();
      const returned = returns();
      const key = keyOf(hostId, directory);
      const known = branches()[key] ?? "";
      if (!directory || !deps.isGit(hostId, directory, projectID)) return known;
      // Hidden: keep the last known branch and start no read; the caller invalidates on return so rows re-read at once.
      if (!untracked(active)) return known;
      const at = askedAt.get(key);
      const staleMs = known ? BRANCH_FRESH_MS : BRANCH_RETRY_MS;
      if (at === undefined || now() - at > staleMs || askedReturns.get(key) !== returned) {
        untracked(() => read(key, hostId, directory));
      }
      return known;
    },
    invalidate(hostId, directory) {
      if (directory) askedAt.delete(keyOf(hostId, directory));
      else for (const key of [...askedAt.keys()]) if (key.startsWith(`${hostId}\u0000`)) askedAt.delete(key);
      epoch.update((value) => value + 1);
    },
  };
}
