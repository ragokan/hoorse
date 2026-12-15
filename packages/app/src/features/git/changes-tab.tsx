// The Changes tab: the one owner of the selected repository. It discovers the repositories in or
// around the session folder (git.repos), shows a repository switcher when there are several, lists
// the selected repository's uncommitted files (Staged / Changes / Untracked), and shows the selected
// file's diff. Stage, unstage and discard act on the selected root through the daemon's git RPCs;
// discard asks through the contracts' dialog first. Commit box, branch button, sync actions,
// history and commit diff are Track C's slots (contracts.ts), mounted here; when Track C is not
// registered the tab shows a compact reading of the commits ahead, so the pill's numbers are
// explained on their own.
import { computed, effect, resource, signal, untracked, View } from "nsh";
import type { GitFileStatus, GitRepo, GitStatusPayload } from "@hoorse/protocol/git";
import {
  appDataActive,
  type SidePanelScope,
  sidePanelPresentation,
} from "../../app";
import { hostReadState, useCore, type HostStore } from "../../core";
import { toast } from "../../ui";
import type { GitChangesContext } from "./contracts";
import { ChangesBody } from "./changes-body";
import {
  BranchButtonSlot,
  CommitBoxSlot,
  CommitDiffSlot,
  HistorySectionSlot,
  SyncActionsSlot,
  gitDialogs,
} from "./contracts";
import {
  groupFiles,
  uncommittedTotals,
  type FileGroup,
  type GitListFile,
} from "./logic/files";
import { createCoalescer, type CoalesceTiming } from "./logic/coalesce";
import { pickInitialRepo, repoBranchTotals, type RepoBranchTotals } from "./logic/repos";
import {
  fileKey,
  gitSelection,
  setSelectedFile,
  setSelectedRepoRoot,
  type GitFileSection,
} from "./state";

export interface ChangesTabProps {
  scope: SidePanelScope;
  active: () => boolean;
  target: () => { kind: "changes"; repoRoot?: string };
  state?: () => unknown;
  setState?: (next: unknown) => void;
}

/** The width at which the tab shows the list rail and the diff side by side (split available). */
export const WIDE_CHANGES_PANEL_WIDTH = 720;

function emptyStatus(): GitStatusPayload {
  return { isRepo: true, branch: null, detached: false, unborn: false, upstream: null, ahead: 0, behind: 0, operation: null, files: [], error: null };
}

const NO_COMMITS: { baseRef: string | null; commits: readonly never[] } = { baseRef: null, commits: [] };

/** A visible tab waits this long for quiet after file writes (at most this long in a stream). */
const TAB_REFRESH: CoalesceTiming = { delayMs: 1_000, maxWaitMs: 5_000 };
/** The ahead commits cost more to read and file writes are only a hint of a new commit: a slower beat. */
const TAB_HISTORY_REFRESH: CoalesceTiming = { delayMs: 5_000, maxWaitMs: 30_000 };

export function ChangesTab(props: ChangesTabProps) {
  // The tab reads only while it is the shown tab and the app is visible; the reads start again, with
  // a fresh one, when the app comes back.
  const shown = () => props.active() && appDataActive();
  const core = useCore();
  const scope = props.scope;
  const host = () => core.host(scope.hostId);
  const online = computed(() => hostReadState(host()) === "online");
  const folder = () => scope.folder.trim();
  const selection = () => gitSelection(scope);
  const selectedRoot = () => selection()?.repoRoot ?? null;
  const selectedFile = () => {
    const current = selection();
    return current?.filePath ? { path: current.filePath, section: current.fileSection ?? ("unstaged" as GitFileSection) } : null;
  };
  const revision = signal(0);
  // refreshedAt re-reads the selected repository's status (and the open diff); historyAt re-reads its
  // commits. A file write moves only the first, after the burst settles: it cannot change the commits.
  const refreshedAt = signal(0);
  const historyAt = signal(0);
  const refreshRepos = signal(0);
  const busy = signal(false);
  const actionError = signal<string | null>(null);
  const tree = signal(false);
  /** The tab's measured width: a 720 pt column shows list + diff; narrower columns and sheets drill in. */
  const width = signal(0);
  const wide = () => width() >= WIDE_CHANGES_PANEL_WIDTH && sidePanelPresentation() === "column";
  /** A commit SHA opened from Track C's history (cleared by Back). */
  const openCommit = signal<string | null>(null);

  const repoSource = computed(() => {
    const current = host();
    if (!current || !folder() || !shown()) return null;
    return { host: current, folder: folder(), refresh: refreshRepos() > 0, key: refreshRepos(), epoch: current.connectionEpoch() };
  });
  const repos = resource(repoSource, async (source) => {
    const reply = await source.host.git.repos(source.folder, { refresh: source.refresh });
    return { folder: source.folder, repos: reply.repos ?? [], truncated: reply.truncated === true, error: reply.error ?? null };
  });
  const repoList = (): GitRepo[] => {
    const current = repos();
    return current && current.folder === folder() ? current.repos : [];
  };
  const repoError = () => {
    const current = repos();
    return current && current.folder === folder() ? current.error : null;
  };
  /** Discovery finished with no repository: not a Git folder. */
  const notRepo = () => Boolean(repos() && repos()?.folder === folder() && repoList().length === 0 && !repoError() && !repos.loading());

  // Keep the selection valid and pick the initial repository (own repo with changes, else first
  // with changes, else own, else first). An explicit target repoRoot (openRepository from the Work
  // card, or the pill landing on the only repo with changes) is applied once, when it arrives: a
  // later switch through the repo switcher is not bounced back by the still-present target.
  let appliedTarget: string | undefined;
  effect(() => {
    const list = repoList();
    const targetRoot = props.target().repoRoot;
    if (list.length === 0) return;
    const current = untracked(selectedRoot);
    if (targetRoot && targetRoot !== appliedTarget && list.some((repo) => repo.root === targetRoot)) {
      appliedTarget = targetRoot;
      if (current !== targetRoot) setSelectedRepoRoot(scope, targetRoot);
      return;
    }
    if (!current || !list.some((repo) => repo.root === current)) {
      const initial = pickInitialRepo(list);
      if (initial) setSelectedRepoRoot(scope, initial.root);
    }
  });

  const currentRepo = () => repoList().find((repo) => repo.root === selectedRoot()) ?? null;
  const root = () => selectedRoot() ?? "";

  const statusSource = computed(() => {
    const current = host();
    const repo = root();
    if (!current || !repo || !shown()) return null;
    return { host: current, repo, rev: revision() + refreshedAt() };
  });
  const status = resource(statusSource, async (source) => {
    const reply = await source.host.git.status(source.repo);
    return { repo: source.repo, reply };
  });
  const statusOf = (): GitStatusPayload => {
    const current = status();
    return current && current.repo === root() ? current.reply : emptyStatus();
  };
  const files = (): GitFileStatus[] => statusOf().files ?? [];
  const groups = computed<FileGroup[]>(() => groupFiles(files()));
  const totals = computed(() => uncommittedTotals(files()));
  const statusLoading = () => status.loading() && (!status() || status()?.repo !== root());
  const statusError = () => {
    const error = status.error();
    if (error) return error instanceof Error ? error.message : String(error);
    const current = status();
    return current && current.repo === root() ? (current.reply.error ?? null) : null;
  };

  // The commits ahead of the base: their files' line counts are the "ahead" part of the pill's
  // numbers (the uncommitted part comes from status above). Track C's history reads the same list.
  const historySource = computed(() => {
    const current = host();
    const repo = root();
    if (!current || !repo || !shown()) return null;
    return { host: current, repo, rev: revision() + historyAt() };
  });
  const commits = resource(historySource, async (source) => {
    const reply = await source.host.git.commits(source.repo, { limit: 100 });
    return { repo: source.repo, baseRef: reply.baseRef ?? null, commits: reply.commits ?? [], error: reply.error ?? null };
  });
  const commitsOf = () => {
    const current = commits();
    return current && current.repo === root() ? current : null;
  };
  const branchTotals = computed<RepoBranchTotals>(() =>
    repoBranchTotals({ files: files(), commits: commitsOf()?.commits ?? NO_COMMITS.commits, baseRef: commitsOf()?.baseRef ?? null }),
  );

  // Re-read the selected repo's status, commits and the repo list after a mutation (stage/unstage/
  // discard, or Track C's commit/branch/sync/stash) and when the tab becomes active again.
  const onRepoChanged = () => {
    refreshRepos.set(untracked(refreshRepos) + 1);
    revision.set(untracked(revision) + 1);
  };
  const selectRepoRoot = (next: string) => {
    if (!next || next === selectedRoot()) return;
    setSelectedRepoRoot(scope, next);
    actionError.set(null);
    openCommit.set(null);
    revision.set(untracked(revision) + 1);
  };
  const onSelectFile = (section: GitFileSection, file: GitListFile) => {
    setSelectedFile(scope, file.path, section);
  };
  const currentFile = () => {
    const selected = selectedFile();
    if (!selected) return null;
    // Find the file row in the currently selected section (a file can be in both Staged and Changes).
    const group = groups().find((g) => g.section === selected.section);
    return group?.files.find((file) => file.path === selected.path) ?? null;
  };

  // Auto-select the first file of the selected repo when none is chosen (wide: diff shows at once;
  // compact: the list stays until a file is picked).
  effect(() => {
    const list = groups();
    if (!props.active() || !wide()) return;
    if (selectedFile()) return;
    const first = list[0]?.files[0];
    if (first) untracked(() => setSelectedFile(scope, first.path, list[0]!.section));
  });

  // Keep the selected file valid: when it moves to another section (staged, unstaged, or an
  // untracked file added to the index) follow it there, so staging in the drill-in keeps the diff
  // on screen with the opposite action available; when it is gone (discarded, committed) clear it.
  effect(() => {
    const current = selectedFile();
    if (!current) return;
    const list = groups();
    const here = list.find((g) => g.section === current.section);
    if (here?.files.some((f) => f.path === current.path)) return;
    if (statusLoading()) return;
    const order: GitFileSection[] = current.section === "staged" ? ["unstaged", "untracked"] : ["staged"];
    const moved = order.find((section) => list.find((g) => g.section === section)?.files.some((f) => f.path === current.path));
    untracked(() => setSelectedFile(scope, moved ? current.path : null, moved ?? null));
  });

  // Refresh on host events: working-tree changes, branch moves, reconnects and when the tab shows
  // again. Refetch keeps the current value meanwhile, so the list does not blank on each event.
  const writes = createCoalescer(() => refreshedAt.set(untracked(refreshedAt) + 1), TAB_REFRESH);
  const historyWrites = createCoalescer(() => historyAt.set(untracked(historyAt) + 1), TAB_HISTORY_REFRESH);
  effect(() => {
    const current = host();
    if (!current || !shown() || !online()) return;
    const off = current.events.subscribe((frame) => {
      if (frame.type !== "event") {
        untracked(() => {
          refreshedAt.set(refreshedAt() + 1);
          historyAt.set(historyAt() + 1);
          refreshRepos.set(refreshRepos() + 1);
        });
        return;
      }
      const event = frame.event as { type?: string; location?: { directory?: string } };
      const type = event.type ?? "";
      if (type !== "filesystem.changed" && type !== "vcs.branch.updated" && type !== "plugin.updated" && type !== "rpc.opencode-improved.worktree.changed") return;
      if (type === "filesystem.changed") {
        writes.poke();
        historyWrites.poke();
        return;
      }
      untracked(() => {
        refreshedAt.set(refreshedAt() + 1);
        historyAt.set(historyAt() + 1);
        refreshRepos.set(refreshRepos() + 1);
      });
    });
    return () => {
      off();
      writes.cancel();
      historyWrites.cancel();
    };
  });
  // A new connection means what is on screen may be stale.
  effect(() => {
    const current = host();
    if (!current) return;
    current.connectionEpoch();
    if (!shown()) return;
    untracked(() => {
      refreshedAt.set(refreshedAt() + 1);
      historyAt.set(historyAt() + 1);
    });
  });

  // ---- actions ----
  const stage = async (input: { paths?: string[]; all?: boolean }) => {
    const current = host();
    if (!current || !root() || busy()) return;
    busy.set(true);
    actionError.set(null);
    try {
      const reply = await current.git.stage(root(), input);
      if (reply.error) actionError.set(reply.error);
      else onRepoChanged();
    } catch (error) {
      actionError.set(error instanceof Error ? error.message : String(error));
    } finally {
      busy.set(false);
    }
  };
  const unstage = async (input: { paths?: string[]; all?: boolean }) => {
    const current = host();
    if (!current || !root() || busy()) return;
    busy.set(true);
    actionError.set(null);
    try {
      const reply = await current.git.unstage(root(), input);
      if (reply.error) actionError.set(reply.error);
      else onRepoChanged();
    } catch (error) {
      actionError.set(error instanceof Error ? error.message : String(error));
    } finally {
      busy.set(false);
    }
  };
  const discard = async (file: GitListFile) => {
    const current = host();
    if (!current || !root() || busy()) return;
    const confirmed = await gitDialogs().confirmDiscard({
      scope,
      repoRoot: root(),
      paths: [file.path],
      ...(file.untracked ? { untracked: true } : {}),
    });
    if (!confirmed) return;
    busy.set(true);
    actionError.set(null);
    try {
      const reply = await current.git.discard(root(), { paths: [file.path], ...(file.untracked ? { untracked: true } : {}) });
      if (reply.error) actionError.set(reply.error);
      else {
        toast.show(file.untracked ? `Removed ${file.path}` : `Discarded changes to ${file.path}`);
        onRepoChanged();
      }
    } catch (error) {
      actionError.set(error instanceof Error ? error.message : String(error));
    } finally {
      busy.set(false);
    }
  };
  const openFile = () => {
    const file = currentFile();
    if (!file || !root()) return;
    // A file tab reads the session folder's files by absolute path; the repo can be nested in it.
    const absolute = root().replace(/\/+$/, "") + "/" + file.path;
    untracked(() =>
      import("../../app").then(({ openInSidePanel }) =>
        openInSidePanel({ scope, target: { kind: "file", path: absolute } }),
      ),
    );
  };

  const ctx = (): GitChangesContext => ({
    scope,
    host,
    selectedRepoRoot: root,
    selectRepoRoot,
    active: () => props.active(),
    onRepoChanged,
  });

  const branchButton = () => BranchButtonSlot.current();
  const syncActions = () => SyncActionsSlot.current();
  const commitBox = () => CommitBoxSlot.current();
  const historySection = () => HistorySectionSlot.current();
  const commitDiff = () => CommitDiffSlot.current();

  // A commit opened from the history shows its diff while Track C's commit-diff component is
  // registered (one computed boolean, never a nested If chain).
  const showCommitDiff = computed(() => Boolean(openCommit() && commitDiff()));

  return (
    <View
      class="min-h-0 flex-1 bg-surface0"
      testID="changes-tab"
      onLayout={(event) => width.set(event.bounds.size.width)}
    >
      <If when={showCommitDiff()} else={
          <ChangesBody
            scope={scope}
            host={host}
            online={online}
            repos={repoList}
            repoError={repoError}
            notRepo={notRepo}
            reposLoading={() => repos.loading() && !repos()}
            truncated={() => repos()?.truncated === true}
            selectedRoot={selectedRoot}
            currentRepo={currentRepo}
            onSelectRepo={selectRepoRoot}
            onRefreshRepos={() => {
              refreshRepos.set(untracked(refreshRepos) + 1);
              revision.set(untracked(revision) + 1);
            }}
            groups={groups}
            statusLoading={statusLoading}
            statusError={statusError}
            onRetryStatus={() => status.refetch()}
            totals={totals}
            selectedFileKey={() => {
              const current = selectedFile();
              return current ? fileKey(current.section, current.path) : null;
            }}
            selectedFile={currentFile}
            selectedSection={() => selectedFile()?.section ?? "unstaged"}
            onSelectFile={onSelectFile}
            onBack={() => setSelectedFile(scope, null, null)}
            tree={tree}
            onToggleTree={() => tree.set(!tree())}
            wide={wide}
            busy={busy}
            stage={stage}
            unstage={unstage}
            discard={discard}
            actionError={actionError}
            openFile={openFile}
            root={root}
            revision={() => revision() + refreshedAt()}
            branchButton={branchButton}
            syncActions={syncActions}
            commitBox={commitBox}
            historySection={historySection}
            onOpenCommit={(sha) => openCommit.set(sha)}
            ctx={ctx}
            branchTotals={branchTotals}
            commits={() => commitsOf()}
          />}>
        <View class="min-h-0 flex-1">
          <CommitDiffSlot.Outlet
            scope={scope}
            host={host}
            repoRoot={root}
            sha={() => openCommit() ?? ""}
            active={() => props.active()}
            onBack={() => openCommit.set(null)}
          />
        </View>
      </If>
    </View>
  );
}
