// Git changes panel contract (Track B owns this file; Track C builds against it).
//
// The Git tab's body (features/git/changes-tab.tsx) is the single owner of the selected repository:
// it discovers the repositories in the session folder, renders the file list and the diff, and
// mounts Track C's components through the slots below. Every Track C component receives the
// selected repository root as a reactive accessor and must act only on that repository (commit,
// branch, sync, history, stash). It changes the selection only through `selectRepoRoot`.
//
// Slots are registered by Track C (registerGitComponents from ./register-c.tsx):
//   CommitBoxSlot       -> commit-box.tsx    (CommitBox)
//   SyncActionsSlot     -> sync-actions.tsx  (SyncActions: ahead/behind, Push, overflow Fetch/Pull)
//   BranchButtonSlot    -> branch-sheet.tsx  (BranchButton: current branch, opens the branch sheet)
//   HistorySectionSlot  -> history.tsx       (Commits ahead of base; onOpenCommit selects a commit)
//   CommitDiffSlot      -> commit-diff.tsx   (a commit's full diff; Back returns to the working changes)
//
// Dialogs go through `gitDialogs()`: Track B calls `confirmDiscard` before any discard, Track C
// registers its dialog implementation with `registerGitDialogs`. The built-in fallback confirms
// with the UI confirm dialog, so a discard never runs without an explicit confirmation.
import type { JSX } from "nsh";
import type { HostStore } from "../../core";
import { openInSidePanel, type PanelTarget, type SidePanelScope } from "../../app";
import { createSlot } from "../../app/layout/slots";
import { confirmDialog } from "../../ui";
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

/** The target that opens the Git tab, optionally with a repository root selected. */
export function changesTarget(repoRoot?: string): GitChangesTarget {
  const root = repoRoot?.trim();
  return root ? { kind: CHANGES_TAB_KIND, repoRoot: root } : { kind: CHANGES_TAB_KIND };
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

/** Everything a Track C component may do inside the Git tab. */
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

export interface CommitBoxProps extends GitChangesContext {}

export interface SyncActionsProps extends GitChangesContext {}

export interface BranchButtonProps extends GitChangesContext {}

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

/** Track C components, mounted by the Git tab. None means the tab shows its compact fallback. */
export const CommitBoxSlot = createSlot<CommitBoxProps>("git-commit-box");
export const SyncActionsSlot = createSlot<SyncActionsProps>("git-sync-actions");
export const BranchButtonSlot = createSlot<BranchButtonProps>("git-branch-button");
export const HistorySectionSlot = createSlot<HistorySectionProps>("git-history-section");
export const CommitDiffSlot = createSlot<CommitDiffProps>("git-commit-diff");

export interface DiscardConfirmation {
  scope: SidePanelScope;
  /** The repository root the paths belong to. */
  repoRoot: string;
  /** Repository-relative paths to discard (at least one). */
  paths: string[];
  /** True when any path is untracked and will be removed from disk. */
  untracked?: boolean;
}

/** The dialogs Track B asks through before destructive or branch-changing work. */
export interface GitDialogs {
  /**
   * Ask the user to confirm discarding `paths` in `repoRoot`. Resolves true only for an explicit
   * confirmation; false for cancel, Escape, backdrop or a closed page. Never defaults to true.
   */
  confirmDiscard(input: DiscardConfirmation): Promise<boolean>;
  /**
   * A branch switch hit uncommitted changes: ask Commit / Stash & switch / Cancel. Resolves
   * "cancel" when the dialog is closed without a choice.
   */
  confirmDirtySwitch(input: {
    scope: SidePanelScope;
    repoRoot: string;
    branch: string;
  }): Promise<"commit" | "stash" | "cancel">;
}

function discardMessage(paths: readonly string[]): string {
  if (paths.length === 1) return `Discard changes to ${paths[0]}? This cannot be undone.`;
  return `Discard changes to ${paths.length} files? This cannot be undone.`;
}

/** The built-in dialog fallback: a real confirm dialog; dirty switches cancel until Track C registers. */
const fallbackDialogs: GitDialogs = {
  confirmDiscard: (input) =>
    confirmDialog({
      title: "Discard changes?",
      message: discardMessage(input.paths),
      confirmLabel: "Discard",
      destructive: true,
    }),
  confirmDirtySwitch: async () => "cancel",
};

let registeredDialogs: GitDialogs | null = null;

/** Registers Track C's dialogs. Returns a function that restores the fallback. */
export function registerGitDialogs(dialogs: GitDialogs): () => void {
  const previous = registeredDialogs;
  registeredDialogs = dialogs;
  return () => {
    if (registeredDialogs === dialogs) registeredDialogs = previous;
  };
}

/** The active dialogs: Track C's when registered, else the built-in fallback. */
export function gitDialogs(): GitDialogs {
  return registeredDialogs ?? fallbackDialogs;
}

/** What Track C's `registerGitComponents()` registers (kept here so both tracks agree on it). */
export interface GitComponentRegistration {
  CommitBox?: (props: CommitBoxProps) => JSX.Element;
  SyncActions?: (props: SyncActionsProps) => JSX.Element;
  BranchButton?: (props: BranchButtonProps) => JSX.Element;
  HistorySection?: (props: HistorySectionProps) => JSX.Element;
  CommitDiff?: (props: CommitDiffProps) => JSX.Element;
  dialogs?: GitDialogs;
}

/** Registers Track C's components and dialogs into the slots. Returns a remover. */
export function registerGitComponents(components: GitComponentRegistration): () => void {
  const removers: (() => void)[] = [];
  if (components.CommitBox) removers.push(CommitBoxSlot.register(components.CommitBox));
  if (components.SyncActions) removers.push(SyncActionsSlot.register(components.SyncActions));
  if (components.BranchButton) removers.push(BranchButtonSlot.register(components.BranchButton));
  if (components.HistorySection) removers.push(HistorySectionSlot.register(components.HistorySection));
  if (components.CommitDiff) removers.push(CommitDiffSlot.register(components.CommitDiff));
  if (components.dialogs) removers.push(registerGitDialogs(components.dialogs));
  return () => {
    for (const remove of removers.reverse()) remove();
  };
}
