// The Git tab's kind and target, its openers, and what the tab passes its parts. The tab
// (changes-tab.tsx) is the single owner of the selected repository: it discovers the repositories in the
// session folder and renders the file list and the diff. The commit box, sync actions, branch button,
// history and commit diff receive the selected repository root as a reactive accessor and act only on that
// repository. They change the selection only through `selectRepoRoot`.
import type { HostStore } from "../../core";
import { openInSidePanel, type PanelTarget, type SidePanelScope } from "../../app";
import { setSelectedRepoRoot } from "./state";

/** The side-panel target kind of the Git tab's body (mapped to the fixed Git tab by the shell). */
export const CHANGES_TAB_KIND = "changes";

/** The Git tab's resource key (kept for the kind's registration; the fixed tab is one per side panel). */
export const CHANGES_RESOURCE_KEY = "changes";

/** The Git tab's target: `repoRoot` asks the tab to select that repository (validated against discovery). */
export interface GitChangesTarget extends PanelTarget {
  kind: "changes";
  repoRoot?: string;
}

/**
 * Focuses the fixed Git tab in a session's or folder's side panel, optionally with `repoRoot` (the
 * absolute root of a discovered repository) selected. The tab reveals the panel as the shell
 * presents it: a column on wide screens, a sheet below 720 pt. Returns the tab id.
 */
export function openChangesTab(input: { scope: SidePanelScope; repoRoot?: string }): string {
  if (input.repoRoot) setSelectedRepoRoot(input.scope, input.repoRoot);
  return openInSidePanel({ scope: input.scope, target: { kind: CHANGES_TAB_KIND } });
}

/**
 * Focuses the fixed Git tab for one repository checkout (the Work card's Repository row): the same
 * as `openChangesTab` with `repoRoot` set. `scope` is the session's side-panel scope
 * (`{ hostId, folder: sessionDirectory, sessionId }`).
 */
export function openRepository(scope: SidePanelScope, repoRoot: string): string {
  return openChangesTab({ scope, repoRoot });
}

/** Everything a part of the Git tab may do inside it. */
export interface GitChangesContext {
  /** The panel scope (`hostId`, `folder`, `sessionId`) the tab belongs to. */
  scope: SidePanelScope;
  /** The host the tab reads from (undefined while the host is gone). */
  host: () => HostStore | undefined;
  /**
   * The absolute root of the repository currently selected in the Changes tab (reactive). This is
   * the repository commit, branch, sync, history and stash act on: a repo nested anywhere inside
   * the session folder, or the repository that contains the session folder (its work-tree root).
   * Empty string while no repository is selected.
   */
  selectedRepoRoot: () => string;
  /**
   * Change the selected repository root. The Changes tab validates the root against the
   * discovered repositories (a nested repo root or the containing repo) and re-reads its status.
   * Also used by the pill opener to land on the only repo with changes.
   */
  selectRepoRoot: (root: string) => void;
  /** Reactive: the Git tab is the one showing. Gate polling and reads on this. */
  active: () => boolean;
  /**
   * Call after a mutation changed the repository (commit, stage all, stash, pop...): the tab
   * re-reads status, the repo list and the current file diff.
   */
  onRepoChanged: () => void;
}

export interface HistorySectionProps extends GitChangesContext {
  /** The user picked a commit: the tab shows the commit diff for this SHA. */
  onOpenCommit: (sha: string) => void;
}

export interface CommitDiffProps {
  scope: SidePanelScope;
  host: () => HostStore | undefined;
  /** The repository the commit belongs to (the tab's selected root when the commit was opened). */
  repoRoot: () => string;
  /** The commit SHA shown (reactive). */
  sha: () => string;
  active: () => boolean;
  /** Back to the working changes list. */
  onBack: () => void;
}

export interface DiscardConfirmation {
  scope: SidePanelScope;
  /** The repository root the paths belong to. */
  repoRoot: string;
  /** Repository-relative paths to discard (at least one). */
  paths: string[];
  /** True when any path is untracked and will be removed from disk. */
  untracked?: boolean;
  /** The path is a new file under Staged (or added with `git add -N`): it is removed from disk. */
  added?: boolean;
  /** The path was renamed from this: discarding brings the old name back and removes the new one. */
  renamedFrom?: string;
}
