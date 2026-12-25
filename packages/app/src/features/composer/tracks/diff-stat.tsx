// The pill's visible reads; Core owns Git activation and totals.
import { computed, effect, resource, signal, untracked, View } from "nsh";
import { appDataActive, pollWhileAppDataActive, usePageShown, whileAppDataActive } from "../../../app";
import type { FolderDiffStat, HostStore } from "../../../core";
import { controlSizing, cx, UiText } from "../../../ui";
import { type CoalesceTiming, createCoalescer } from "../../git/logic/coalesce";
import { agentWorkedIn } from "../../git/shared";
import { PILL_RESCAN_MS, startPillReader, type PillRead, type PillReader } from "../../git/logic/pill";
import { PILL_CLASS, PILL_HIT_SLOP, PILL_HOVER_CLASS } from "./bar";

// OpenCode 2.6 sends no event when a file in the working tree changes, so a visible pill looks when an
// agent's tool or run in the folder ends, when the user comes back to the window, on
// `filesystem.changed` (a branch switch), and every ten seconds for an edit made elsewhere. A look
// starts several git processes on the host, over 100 ms of CPU in a repository of 3,000 files: every
// two seconds, a chat on screen cost the host far more than the app itself. It looks with `vcs.status`: each
// uncommitted file's counts without patches, about 90 bytes a file. The totals come from
// `vcs.diff`, whose answer carries every changed line: a few hundred KB for a large change, which a
// phone downloaded every two seconds (10 MB a minute). The diff is read again only when the status
// changes, an event or a reconnect says the branch may have moved, or the backstop below runs.
// Summing the status instead would drop the branch's commits: a worktree whose work is committed
// has an empty status.
const STATUS_PROBE_MS = 10_000;
/** Tools that end one after another are looked at together, at most every five seconds. */
const WORKED: CoalesceTiming = { delayMs: 2_000, maxWaitMs: 5_000 };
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
  // single-folder totals see neither (blank for a parent folder, under-counted for a subfolder), so a
  // reader (git/logic/pill.ts) discovers the repositories of every connected visible folder, git
  // provider or not (a folder of checkouts has no provider), and when the folder is not exactly one
  // repository's root the pill sums the repositories' uncommitted lines (`git.status`; never commits).
  // The reader lives only while the folder is visible, so nothing reads while the app is hidden and
  // one fresh read runs on return. The last read stays on screen meanwhile.
  const repoRead = signal<{ host: HostStore; directory: string; read: PillRead } | null>(null);
  let reader: PillReader | undefined;
  const repoChangedRoots = (): string[] => {
    const current = repoRead();
    const here = location();
    if (!current || !here || current.directory !== here.directory || current.host !== here.host) return [];
    return current.read.changedRoots;
  };
  /** Where the pill's press lands: when exactly one repository has uncommitted changes, that
   * repository; otherwise undefined (the Git tab's own initial choice or its repo switcher). */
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
  // A change seen while the first read runs is read once it lands: that read may predate it.
  let overtaken: unknown;
  const invalidateDiff = () => {
    if (diff.loading() && diff()?.target !== git()) {
      overtaken = git();
      return;
    }
    diff.refetch();
  };
  effect(() => {
    const landed = diff();
    if (diff.loading() || !overtaken || landed?.target !== overtaken) return;
    overtaken = undefined;
    untracked(() => diff.refetch());
  });
  const invalidateStatus = () => {
    if (status.loading() && status()?.target !== git()) return;
    status.refetch();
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
    const current = startPillReader(host, directory, (read) => repoRead.set({ host, directory, read }));
    reader = current;
    const worked = createCoalescer(() => untracked(invalidateStatus), WORKED);
    const unsubscribe = host.events.subscribe((frame) => {
      // KEEP_IN_FLIGHT: a gap in the stream never restarts a read in flight.
      if (frame.type !== "event") {
        if (!vcs.loading()) vcs.refetch();
        if (!diff.loading()) diff.refetch();
        current.rescan();
        return;
      }
      if (untracked(() => agentWorkedIn(host, frame.event, directory, undefined))) return worked.poke();
      const eventDirectory = frame.event.location?.directory;
      if (eventDirectory && eventDirectory !== directory) return;
      const type = frame.event.type;
      // An ignored file changes nothing the totals count: the status says whether it did.
      if (type === "filesystem.changed") {
        untracked(invalidateStatus);
        current.poke();
      } else if (type === "plugin.updated" || type === "vcs.branch.updated" || type === "rpc.opencode-improved.worktree.changed") {
        untracked(invalidateVcs);
        untracked(invalidateDiff);
        current.rescan();
      }
    });
    return () => {
      unsubscribe();
      release();
      worked.cancel();
      current.stop();
      if (reader === current) reader = undefined;
    };
  });
  const probe = () => {
    if (!status.loading()) status.refetch();
  };
  pollWhileAppDataActive(probe, STATUS_PROBE_MS, { when: () => active() && !!git(), immediate: false });
  // Back in the window from an editor or a terminal.
  whileAppDataActive(probe, { when: () => active() && !!git(), actively: true });
  pollWhileAppDataActive(() => {
    if (!diff.loading()) diff.refetch();
  }, DIFF_BACKSTOP_MS, { when: () => active() && !!git(), immediate: false });
  // A repository added or removed under the folder shows by the daemon's discovery cache lifetime.
  pollWhileAppDataActive(() => reader?.rescan(), PILL_RESCAN_MS, { when: () => active() && !!location(), immediate: false });

  const stat = (): FolderDiffStat | null => {
    const summed = repoRead();
    const here = location();
    if (summed?.read.summed && here && summed.directory === here.directory && summed.host === here.host) {
      return summed.read.stat;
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
          accessibilityHint="Opens the Git tab"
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
