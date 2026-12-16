// The Changes tab's state, outside any component so the tab keeps its selection when it is
// retained (hidden) and remounted: per panel scope the selected repository root and the chosen file.
import { signal } from "nsh";
import type { SidePanelScope } from "../../app";

export type GitFileSection = "staged" | "unstaged" | "untracked";

export interface GitTabSelection {
  repoRoot: string | null;
  filePath: string | null;
  /** Which section's version of the file the diff shows (staged index or worktree). */
  fileSection: GitFileSection | null;
}

/** The row key of a selected file: section + repo-relative path. */
export function fileKey(section: GitFileSection, path: string): string {
  return section + ":" + path;
}

export function gitSelectionKey(scope: SidePanelScope): string {
  return `${scope.hostId}\u0000${scope.folder.trim()}\u0000${scope.sessionId ?? ""}`;
}

const selections = signal<ReadonlyMap<string, GitTabSelection>>(new Map());

export function gitSelection(scope: SidePanelScope): GitTabSelection | undefined {
  return selections().get(gitSelectionKey(scope));
}

function write(scope: SidePanelScope, next: Partial<GitTabSelection>): void {
  const key = gitSelectionKey(scope);
  const current: GitTabSelection = selections().get(key) ?? { repoRoot: null, filePath: null, fileSection: null };
  const merged = { ...current, ...next };
  if (merged.repoRoot === current.repoRoot && merged.filePath === current.filePath && merged.fileSection === current.fileSection) return;
  const map = new Map(selections());
  map.set(key, merged);
  selections.set(map);
}

/** Selects a repository root for the scope; a different repo clears the chosen file. */
export function setSelectedRepoRoot(scope: SidePanelScope, root: string | null): void {
  const current = gitSelection(scope)?.repoRoot ?? null;
  write(scope, current === root ? { repoRoot: root } : { repoRoot: root, filePath: null, fileSection: null });
}

/** Selects a file (repo-relative path and the section it was picked from), or null to clear. */
export function setSelectedFile(scope: SidePanelScope, path: string | null, section: GitFileSection | null = null): void {
  write(scope, { filePath: path, fileSection: section });
}

/** Forgets a scope's selection (tests). */
export function forgetGitSelection(scope: SidePanelScope): void {
  const key = gitSelectionKey(scope);
  if (!selections().has(key)) return;
  const map = new Map(selections());
  map.delete(key);
  selections.set(map);
}
