// The pill's visible reads; Core owns Git activation and totals.
import { computed, effect, resource, untracked, View } from "nsh";
import { appDataActive, pollWhileAppDataActive, usePageShown } from "../../../app";
import type { FolderDiffStat, HostStore } from "../../../core";
import { controlSizing, cx, UiText } from "../../../ui";
import type { GitRepo } from "@hoorse/protocol/git";
import { needsRepoSum, sumReposBranchTotals } from "../../git/logic/pill";
import { PILL_CLASS, PILL_HIT_SLOP, PILL_HOVER_CLASS } from "./bar";

// OpenCode 2.4 sends no event when a file in the working tree changes, so a visible pill looks
// every two seconds, and at once on `filesystem.changed`. It looks with `vcs.status`: each
// uncommitted file's counts without patches, about 90 bytes a file. The totals come from
// `vcs.diff`, whose answer carries every changed line: a few hundred KB for a large change, which a
// phone downloaded every two seconds (10 MB a minute). The diff is read again only when the status
// changes, an event or a reconnect says the branch may have moved, or the backstop below runs.
// Summing the status instead would drop the branch's commits: a worktree whose work is committed
// has an empty status.
const STATUS_PROBE_MS = 2_000;
// A pull, reset or rebase of a tree whose status stays the same moves the branch totals without
// an event, and no OpenCode 2.4 route shows a commit SHA to watch. Opening the chat again reads
// them too.
const DIFF_BACKSTOP_MS = 5 * 60_000;

/** The branch totals are read only while the composer's connected folder is visible. */
export function useVisibleFolderDiffStat(input: {
  host: () => HostStore | undefined;
  directory: () => string;
}): { stat: () => FolderDiffStat | null; pickRepoRoot: () => string | undefined } {
  const pageShown = usePageShown();
  const active = () => appDataActive() && pageShown();
  const host = computed(input.host);
  const directory = computed(input.directory);
  const location = computed(() => {
    const current = host();
    const folder = directory();
    if (current?.connected() && folder) return { host: current, directory: folder };
  });
  const activeLocation = () => active() ? location() : undefined;
  const vcs = resource(activeLocation, async (target, { signal }) => ({
    target,
    info: await target.host.git.activatedInfo(target.directory, signal),
  }));
  const git = computed(() => {
    const current = vcs();
    if (current?.info.provider === "git" && current.target === location()) return current.target;
  });
  const diff = resource(() => active() ? git() : undefined, async (target, { signal }) => ({
    target,
    stat: await target.host.git.diffStat(target.directory, signal),
  }));
  // The composer pill is about a folder, and a session's folder is often not a repository: it may hold
  // several repositories (nested checkouts, submodules) or be a subfolder of one. OpenCode's native
  // single-folder totals see neither (blank for a parent folder, under-counted for a subfolder), so
  // discovery decides: when the folder is not exactly one repository's root the pill sums the
  // repositories' own branch totals (uncommitted changes + commits ahead of base). Discovery runs for
  // every connected visible folder, git provider or not: a folder of checkouts has no provider.
  const discoveryLocation = computed(() => {
    const current = location();
    return current?.host.connected() ? current : undefined;
  });
  const repoStat = resource(() => active() ? discoveryLocation() : undefined, async (target) => {
    const discovered = await target.host.git.repos(target.directory).catch(() => ({ repos: [] as GitRepo[] }));
    const repos = discovered.repos ?? [];
    if (!needsRepoSum(repos, target.directory)) return { target, summed: false as const, stat: null, repos, changedRoots: [] as string[] };
    const summed = await sumReposBranchTotals(target.host, repos);
    const stat = summed && (summed.additions > 0 || summed.deletions > 0) ? { additions: summed.additions, deletions: summed.deletions } : null;
    return { target, summed: true as const, stat, repos, changedRoots: summed?.changedRoots ?? [] };
  });
  const repoChangedRoots = (): string[] => {
    const current = repoStat();
    const here = location();
    if (!current || !here || current.target.directory !== here.directory || current.target.host !== here.host) return [];
    return current.changedRoots;
  };
  /** Where the pill's press lands: when exactly one repository has a branch total (uncommitted
   * changes or commits ahead), that repository; otherwise undefined (the Changes tab's own initial
   * choice or its repo switcher). */
  const pickRepoRoot = (): string | undefined => {
    const roots = repoChangedRoots();
    return roots.length === 1 ? roots[0] : undefined;
  };
  // folderStatusProbe: the working tree's status, kept per folder to compare with the next look.
  const status = resource(() => active() ? git() : undefined, async (target, { signal }) => ({
    target,
    status: await target.host.git.statusProbe(target.directory, signal),
  }));

  // invalidateQueries' default (cancelRefetch) restarts a read in flight only once the query has data to
  // keep; until then the first read runs to its end. A folder an agent keeps writing in would otherwise
  // abort every first read with its next filesystem.changed, and the pill would never show.
  const invalidateVcs = () => {
    if (vcs.loading() && vcs()?.target !== location()) return;
    vcs.refetch();
  };
  const invalidateDiff = () => {
    if (diff.loading() && diff()?.target !== git()) return;
    diff.refetch();
  };
  const invalidateStatus = () => {
    if (status.loading() && status()?.target !== git()) return;
    status.refetch();
  };
  const invalidateRepoStat = () => {
    // The resource's source is the connected folder, not the git provider: keep a read for another
    // folder in flight, refetch the current folder (its first read included).
    const here = location();
    const current = repoStat();
    if (repoStat.loading() && current && here && current.target.directory === here.directory && current.target.host === here.host) return;
    repoStat.refetch();
  };

  // A status unlike the folder's last one reads the totals again; the first look only records it.
  let probed: { target: unknown; status: string } | undefined;
  effect(() => {
    const current = status();
    if (!current) return;
    const previous = probed;
    probed = current;
    if (previous?.target === current.target && previous.status !== current.status) untracked(invalidateDiff);
  });
  effect(() => {
    const target = activeLocation();
    if (!target) return;
    const { host, directory } = target;
    const release = host.lease({ folders: [directory] });
    const unsubscribe = host.events.subscribe((frame) => {
      // KEEP_IN_FLIGHT: a gap in the stream never restarts a read in flight.
      if (frame.type !== "event") {
        if (!vcs.loading()) vcs.refetch();
        if (!diff.loading()) diff.refetch();
        if (!repoStat.loading()) repoStat.refetch();
        return;
      }
      const eventDirectory = frame.event.location?.directory;
      if (eventDirectory && eventDirectory !== directory) return;
      const type = frame.event.type;
      // An ignored file changes nothing the totals count: the status says whether it did.
      if (type === "filesystem.changed") {
        untracked(invalidateStatus);
        untracked(invalidateRepoStat);
      } else if (type === "plugin.updated" || type === "vcs.branch.updated" || type === "rpc.opencode-improved.worktree.changed") {
        untracked(invalidateVcs);
        untracked(invalidateDiff);
        untracked(invalidateRepoStat);
      }
    });
    return () => {
      unsubscribe();
      release();
    };
  });
  pollWhileAppDataActive(() => {
    if (!status.loading()) status.refetch();
  }, STATUS_PROBE_MS, { when: () => active() && !!git(), immediate: false });
  pollWhileAppDataActive(() => {
    if (!diff.loading()) diff.refetch();
  }, DIFF_BACKSTOP_MS, { when: () => active() && !!git(), immediate: false });
  pollWhileAppDataActive(() => {
    if (!repoStat.loading()) repoStat.refetch();
  }, DIFF_BACKSTOP_MS, { when: () => active() && !!discoveryLocation(), immediate: false });

  const stat = (): FolderDiffStat | null => {
    const summed = repoStat();
    const here = location();
    if (summed?.summed && here && summed.target.directory === here.directory && summed.target.host === here.host) {
      const value = summed.stat;
      return value && (value.additions > 0 || value.deletions > 0) ? value : null;
    }
    // The native single-folder totals stay for a folder that is exactly one repository's root.
    const current = diff();
    if (!current || current.target !== git()) return null;
    return current.stat.additions > 0 || current.stat.deletions > 0 ? current.stat : null;
  };
  return { stat, pickRepoRoot };
}

const compactFormatter = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export function formatDiffCount(count: number): string {
  return compactFormatter.format(count).toLowerCase();
}

export function FolderDiffStatPill(props: { stat: FolderDiffStat | null; onPress?: () => void }) {
  return (
    <If when={props.stat}>
      {(stat) => (
        <View
          role="button"
          class={cx(PILL_CLASS, PILL_HOVER_CLASS, "gap-[5px] focus-visible:outline-2 focus-visible:outline-accent-bright")}
          accessibilityLabel={`Changes: +${stat().additions} −${stat().deletions}`}
          accessibilityHint="Opens the Changes tab"
          hitSlop={{ top: PILL_HIT_SLOP(), bottom: PILL_HIT_SLOP() }}
          testID="composer-diff-stat-pill"
          onPress={props.onPress}
        >
          <UiText mono size={controlSizing() === "touch" ? "xs" : "sm"} color="status-success">{`+${formatDiffCount(stat().additions)}`}</UiText>
          <UiText mono size={controlSizing() === "touch" ? "xs" : "sm"} color="status-danger-text">{`-${formatDiffCount(stat().deletions)}`}</UiText>
        </View>
      )}
    </If>
  );
}
