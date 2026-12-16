// The composer pill's totals for a folder that holds repositories (or is a subfolder of one):
// discovery (`git.repos`) names the repositories and how many files each has changed; `git.status`
// gives a repository's uncommitted line counts. The pill sums those. It never reads commits: the
// native single-folder VCS read cannot see repositories below the folder and counts only the
// subfolder it is asked about, so the pill uses this when discovery says the folder is not exactly
// one repository root; commits ahead of the base are read only while the Changes tab is open.
//
// The cost is bounded because the pill is live in every visible folder, and a folder like ~/coding
// holds dozens of repositories:
// - one reader per visible folder, started when the folder is visible and stopped when it is not
//   (a fresh read on return);
// - `git.repos` runs on start, on branch/plugin events, on a reconnect and every five minutes,
//   never on a file write;
// - file writes are coalesced (`PILL_REFRESH`) into one sweep of `git.status` reads: the repositories
//   known to be dirty first, then a rotating slice of the clean ones, at most `PILL_READS_PER_SWEEP`
//   reads a sweep, `PILL_READ_CONCURRENCY` at a time, over at most `PILL_REPO_CAP` repositories.
import type { HostStore } from "../../../core";
import type { GitRepo } from "@hoorse/protocol/git";
import { createCoalescer, type CoalesceTiming } from "./coalesce";
import { uncommittedTotals } from "./files";
import { sumBranchTotals } from "./repos";

/** File writes wait this long for quiet, and at most this long in a stream. */
const PILL_REFRESH: CoalesceTiming = { delayMs: 2_000, maxWaitMs: 10_000 };
/** Repositories the pill counts per folder; the rest of a larger folder is left out. */
const PILL_REPO_CAP = 32;
/** `git.status` reads in one sweep. */
const PILL_READS_PER_SWEEP = 16;
/** Of those, the clean repositories checked for new changes per sweep (the dirty ones are always read). */
const PILL_CLEAN_PER_SWEEP = 6;
const PILL_READ_CONCURRENCY = 4;
/** The discovery cache's lifetime in the daemon: a new or removed repository shows by then. */
export const PILL_RESCAN_MS = 5 * 60_000;

/** True when discovery found more than one repository, or one whose root is not the folder itself. */
export function needsRepoSum(repos: readonly { root: string }[], directory: string): boolean {
  if (repos.length > 1) return true;
  if (repos.length === 0) return false;
  const trimmed = directory.replace(/\/+$/, "");
  return repos[0]!.root.replace(/\/+$/, "") !== trimmed;
}

/**
 * The repositories one sweep reads: every dirty one first (up to the sweep's cap), then clean ones
 * from a rotating cursor, so each clean repository is checked within a few sweeps.
 */
export function pickStatusReads(
  roots: readonly string[],
  dirty: ReadonlySet<string>,
  cursor: number,
): { reads: string[]; cursor: number } {
  const dirtyRoots = roots.filter((root) => dirty.has(root)).slice(0, PILL_READS_PER_SWEEP);
  const clean = roots.filter((root) => !dirty.has(root));
  const room = Math.min(PILL_CLEAN_PER_SWEEP, PILL_READS_PER_SWEEP - dirtyRoots.length, clean.length);
  const start = clean.length > 0 ? cursor % clean.length : 0;
  const picked: string[] = [];
  for (let step = 0; step < room; step += 1) picked.push(clean[(start + step) % clean.length]!);
  return { reads: [...dirtyRoots, ...picked], cursor: clean.length > 0 ? (start + room) % clean.length : 0 };
}

/** What a reader found for its folder. */
export interface PillRead {
  /** The pill sums repositories (false: the folder is one repository root; the native totals apply). */
  summed: boolean;
  /** Sum of the repositories' uncommitted lines. */
  stat: { additions: number; deletions: number } | null;
  /** Roots with at least one uncommitted changed line (where a press of the pill lands). */
  changedRoots: string[];
}

export interface PillReader {
  /** A file write happened: refresh the statuses after the burst settles. */
  poke(): void;
  /** The branch, a plugin or the connection moved: discover the repositories again. */
  rescan(): void;
  /** The folder is not visible any more: no read starts or reports after this. */
  stop(): void;
}

/** Starts reading one folder's pill totals; `report` receives each finished read. */
export function startPillReader(
  host: HostStore,
  directory: string,
  report: (read: PillRead) => void,
  timing: CoalesceTiming = PILL_REFRESH,
): PillReader {
  let stopped = false;
  let busy = false;
  let wanted: "sweep" | "full" | null = null;
  let roots: string[] = [];
  let summed = false;
  let cursor = 0;
  const dirty = new Set<string>();
  const totals = new Map<string, { additions: number; deletions: number }>();

  async function discover(): Promise<void> {
    const discovered = await host.git.repos(directory).catch(() => ({ repos: [] as GitRepo[] }));
    const repos = (discovered.repos ?? []).slice(0, PILL_REPO_CAP);
    roots = repos.map((repo) => repo.root);
    summed = needsRepoSum(repos, directory);
    dirty.clear();
    totals.clear();
    for (const repo of repos) {
      if (repo.changed > 0) dirty.add(repo.root);
      // A clean repository's total is zero until a sweep finds otherwise.
      else totals.set(repo.root, { additions: 0, deletions: 0 });
    }
  }

  async function readStatus(root: string): Promise<void> {
    const status = await host.git.status(root);
    if (!status.isRepo) {
      dirty.delete(root);
      totals.set(root, { additions: 0, deletions: 0 });
      return;
    }
    const files = status.files ?? [];
    const counted = uncommittedTotals(files);
    if (files.length > 0) dirty.add(root);
    else dirty.delete(root);
    totals.set(root, { additions: counted.additions, deletions: counted.deletions });
  }

  async function sweep(): Promise<void> {
    if (!summed) return;
    const picked = pickStatusReads(roots, dirty, cursor);
    cursor = picked.cursor;
    const queue = [...picked.reads];
    const worker = async () => {
      for (let root = queue.shift(); root !== undefined && !stopped; root = queue.shift()) {
        await readStatus(root).catch(() => {});
      }
    };
    await Promise.all(Array.from({ length: Math.min(PILL_READ_CONCURRENCY, queue.length) }, worker));
  }

  function result(): PillRead {
    if (!summed) return { summed: false, stat: null, changedRoots: [] };
    const sum = sumBranchTotals([...totals.values()]);
    return {
      summed: true,
      stat: sum.additions > 0 || sum.deletions > 0 ? sum : null,
      changedRoots: [...totals.entries()].filter(([, total]) => total.additions > 0 || total.deletions > 0).map(([root]) => root),
    };
  }

  // One read at a time; a request that arrives during one runs after it (and merges with others).
  async function drain(): Promise<void> {
    busy = true;
    try {
      while (wanted && !stopped) {
        const kind = wanted;
        wanted = null;
        try {
          if (kind === "full") await discover();
          await sweep();
          if (!stopped) report(result());
        } catch (error) {
          console.error("pill read failed", error);
        }
      }
    } finally {
      busy = false;
    }
  }
  const request = (kind: "sweep" | "full") => {
    if (stopped) return;
    wanted = wanted === "full" || kind === "full" ? "full" : "sweep";
    if (!busy) void drain();
  };

  const writes = createCoalescer(() => request("sweep"), timing);
  const rescans = createCoalescer(() => request("full"), timing);
  request("full");
  return {
    poke: () => {
      if (!stopped) writes.poke();
    },
    rescan: () => {
      if (!stopped) rescans.poke();
    },
    stop: () => {
      stopped = true;
      writes.cancel();
      rescans.cancel();
    },
  };
}
