// Pure state and validation for the branch sheet, the commit box and the sync actions. The
// components render these snapshots and dispatch intent; there is no NSH dependency here.

/** A branch row as the sheet shows it. */
export interface BranchRow {
  name: string;
  current: boolean;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  subject?: string;
  committedAt?: string;
}

/**
 * The branches a search query leaves, the current branch always pinned first regardless of the
 * query (the user must see where they are), the rest in their given order (git's own).
 */
export function filterBranches(branches: readonly BranchRow[], query: string): BranchRow[] {
  const needle = query.trim().toLowerCase();
  const current: BranchRow[] = [];
  const rest: BranchRow[] = [];
  for (const branch of branches) {
    if (branch.current) current.push(branch);
    else if (!needle || branch.name.toLowerCase().includes(needle)) rest.push(branch);
  }
  return [...current, ...rest];
}

/**
 * Validates a branch name the way git's check-ref-format --branch does for the cases the app can
 * check without the daemon: non-empty, no whitespace, no leading dash, no "..", no trailing slash
 * or dot, no "@{", no control characters or reserved ref characters.
 */
export function branchNameProblem(name: string): string | null {
  const value = name.trim();
  if (!value) return "Branch name is required";
  if (value.startsWith("-")) return "Branch names cannot start with a dash";
  if (/\s/.test(value)) return "Branch names cannot contain spaces";
  if (value === "@") return "Branch names cannot be @";
  if (value.startsWith("/") || value.endsWith("/") || value.includes("//")) return "Branch names cannot start or end with a slash, or contain an empty path segment";
  if (value.includes("..")) return "Branch names cannot contain ..";
  if (value.endsWith(".")) return "Branch names cannot end with a dot";
  if (value.includes("@{")) return "Branch names cannot contain @{";
  if (/[~^:?*\[\\\x00-\x20\x7f]/.test(value)) return "Branch names cannot contain spaces or ~ ^ : ? * [ \\";
  for (const component of value.split("/")) {
    if (component.startsWith(".")) return "A branch name's part cannot start with a dot";
    if (component.endsWith(".lock")) return "A branch name's part cannot end with .lock";
  }
  return null;
}

/** A branch name prefilled for a new branch from the current one (a slug the user can edit). */
export function suggestedBranchName(current: string | null): string {
  const base = (current ?? "").trim();
  return base ? base : "feature";
}

/** The mode the branch sheet is in: browsing the list, or creating a new branch. */
export type BranchSheetMode = "list" | "create";

export interface BranchSheetState {
  mode: BranchSheetMode;
  query: string;
  createName: string;
  error: string | null;
  pending: boolean;
}

export function initialBranchSheetState(current: string | null): BranchSheetState {
  return { mode: "list", query: "", createName: suggestedBranchName(current), error: null, pending: false };
}

/** Entering create mode seeds the name with the suggestion (never the old error). */
export function enterCreateMode(state: BranchSheetState, current: string | null): BranchSheetState {
  return { ...state, mode: "create", createName: suggestedBranchName(current), error: null };
}

export function exitCreateMode(state: BranchSheetState): BranchSheetState {
  return { ...state, mode: "list", error: null };
}

/** The branch-choice dialog's three answers. */
export type DirtyBranchChoice = "commit" | "stash" | "cancel";

/** The text the commit box uses for a commit's pending state. */
export type CommitPending = "none" | "commit" | "stage-all" | "push" | "restore";

/** Whether the commit message is usable (trimmed, non-empty). */
export function commitMessageProblem(message: string): string | null {
  return message.trim().length > 0 ? null : "A commit message is required.";
}

/** The number of commits ahead/behind as the header shows it; zero counts are left out. */
export function syncCounts(ahead: number, behind: number): string {
  const parts: string[] = [];
  if (ahead > 0) parts.push(`↑${ahead}`);
  if (behind > 0) parts.push(`↓${behind}`);
  return parts.join(" ");
}

/** Whether the Push action can run: there must be a current branch and no merge/rebase in progress. */
export const NO_COMMITS = "No commits yet";

export function canPush(input: {
  branch: string | null;
  detached: boolean;
  operations: string | null;
  unborn?: boolean;
}): { ok: boolean; reason?: string } {
  if (input.operations) return { ok: false, reason: `Finish the in-progress ${input.operations} first` };
  if (input.detached || !input.branch) return { ok: false, reason: "Cannot push a detached HEAD" };
  if (input.unborn) return { ok: false, reason: NO_COMMITS };
  return { ok: true };
}

/** The failure kind the daemon returns for a checkout: offers the dirty-branch dialog on "dirty". */
export function isDirtyRefusal(reason: string | null | undefined): boolean {
  return reason === "dirty";
}
