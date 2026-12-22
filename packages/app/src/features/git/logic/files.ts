// Pure helpers for the Changes tab: grouping GitFileStatus rows into the sections the list shows,
// their status letters and labels, the flat/tree row shapes, and the summary counts.
import type { GitFileStatus } from "@hoorse/protocol/git";
import { compareText } from "../../../core/collate";

export type FileSection = "staged" | "unstaged" | "untracked";

export interface GitListFile {
  /** The repository-relative path Git reports. */
  path: string;
  originalPath?: string;
  /** The porcelain letter to show for this section (staged letter in Staged, worktree letter otherwise). */
  letter: string;
  /** Spoken status: "Modified", "Added", "Deleted", "Renamed", "Untracked", "Conflicted", "Type changed". */
  statusLabel: string;
  /** Line counts for this section's diff (worktree counts for Changes, index counts for Staged). */
  additions: number;
  deletions: number;
  binary?: boolean;
  staged: boolean;
  untracked: boolean;
}

export interface FileGroup {
  section: FileSection;
  title: string;
  files: GitListFile[];
  additions: number;
  deletions: number;
}

export function statusLabel(letter: string): string {
  switch (letter) {
    case "M":
      return "Modified";
    case "T":
      return "Type changed";
    case "A":
      return "Added";
    case "D":
      return "Deleted";
    case "R":
      return "Renamed";
    case "C":
      return "Copied";
    case "U":
      return "Conflicted";
    case "?":
      return "Untracked";
    default:
      return "Changed";
  }
}

/** An unmerged file: porcelain's `U` pairs, and both added (`AA`) or both deleted (`DD`). */
export function isConflict(file: GitFileStatus): boolean {
  const { index, worktree } = file;
  return index === "U" || worktree === "U" || (index === worktree && (index === "A" || index === "D"));
}

/** The path a row's file had before it was renamed, when the row's own change is that rename. */
export function renamedFrom(file: GitListFile): string | undefined {
  return file.letter === "R" ? file.originalPath : undefined;
}

/** Every path a row's change is made of: a rename is two, and staging or unstaging one of them leaves half. */
export function filePaths(file: GitListFile): string[] {
  const from = renamedFrom(file);
  return from === undefined ? [file.path] : [file.path, from];
}

/** How a diff's header names the row: `old → new` for a rename. */
export function fileTitle(file: GitListFile): string {
  const from = renamedFrom(file);
  return from === undefined ? file.path : `${from} → ${file.path}`;
}

/**
 * What discarding a row asks of the daemon. `staged` (a row under Staged) goes back to HEAD; without
 * it the staged edits stay. A new or renamed file has no copy to go back to on that side, so it is
 * removed from disk (`untracked`), and a rename also names the old path to bring it back.
 */
export function discardRequest(file: GitListFile): { paths: string[]; untracked?: true; staged?: true } {
  const from = renamedFrom(file);
  const removes = file.untracked || from !== undefined || file.letter === "A" || file.letter === "C";
  return {
    paths: filePaths(file),
    ...(removes ? { untracked: true } : {}),
    ...(file.staged ? { staged: true } : {}),
  };
}

/** The sections for one repository's status: Staged (index changes), Changes (worktree changes), Untracked. */
export function groupFiles(files: readonly GitFileStatus[]): FileGroup[] {
  const staged: GitListFile[] = [];
  const unstaged: GitListFile[] = [];
  const untracked: GitListFile[] = [];
  for (const file of files) {
    if (file.untracked) {
      untracked.push({
        path: file.path,
        letter: "?",
        statusLabel: "Untracked",
        additions: file.additions,
        deletions: file.deletions,
        ...(file.binary ? { binary: true } : {}),
        staged: false,
        untracked: true,
      });
      continue;
    }
    if (isConflict(file)) {
      unstaged.push({
        path: file.path,
        letter: "U",
        statusLabel: "Conflicted",
        additions: file.additions,
        deletions: file.deletions,
        staged: false,
        untracked: false,
      });
      continue;
    }
    if (file.staged) {
      staged.push({
        path: file.path,
        ...(file.originalPath ? { originalPath: file.originalPath } : {}),
        letter: file.index === "." ? "M" : file.index,
        statusLabel: statusLabel(file.index),
        additions: file.stagedAdditions,
        deletions: file.stagedDeletions,
        ...(file.binary ? { binary: true } : {}),
        staged: true,
        untracked: false,
      });
    }
    if (file.worktree !== "." || (!file.staged && !file.untracked)) {
      unstaged.push({
        path: file.path,
        ...(file.originalPath ? { originalPath: file.originalPath } : {}),
        letter: file.worktree === "?" ? "A" : file.worktree === "." ? "M" : file.worktree,
        statusLabel: statusLabel(file.worktree === "?" ? "A" : file.worktree === "." ? "M" : file.worktree),
        additions: file.additions,
        deletions: file.deletions,
        ...(file.binary ? { binary: true } : {}),
        staged: false,
        untracked: false,
      });
    }
  }
  const sort = (list: GitListFile[]) => list.sort((a, b) => compareText(a.path, b.path));
  sort(staged);
  sort(unstaged);
  sort(untracked);
  const group = (section: FileSection, title: string, list: GitListFile[]): FileGroup => ({
    section,
    title,
    files: list,
    additions: list.reduce((sum, file) => sum + file.additions, 0),
    deletions: list.reduce((sum, file) => sum + file.deletions, 0),
  });
  return [
    ...(staged.length ? [group("staged", "Staged", staged)] : []),
    ...(unstaged.length ? [group("unstaged", "Changes", unstaged)] : []),
    ...(untracked.length ? [group("untracked", "Untracked", untracked)] : []),
  ];
}

/** One row of the file list: a group header or a file (flat list), or a directory/file row in tree mode. */
export interface FlatFileRow {
  kind: "header" | "file";
  key: string;
  group: FileGroup;
  file?: GitListFile;
}

/** The flat (grouped) rows of the list: Staged, Changes, Untracked headers with their files. */
export function flatFileRows(groups: readonly FileGroup[]): FlatFileRow[] {
  const rows: FlatFileRow[] = [];
  for (const group of groups) {
    rows.push({ kind: "header", key: "header:" + group.section, group });
    for (const file of group.files) {
      rows.push({ kind: "file", key: group.section + ":" + file.path, group, file });
    }
  }
  return rows;
}

export interface TreeFileRow {
  kind: "dir" | "file" | "header";
  key: string;
  group: FileGroup;
  /** Directory path (repo-relative, without trailing slash) for a dir row; file path for a file row. */
  path: string;
  depth: number;
  name: string;
  file?: GitListFile;
}

/**
 * The tree rows of one group: folders sorted before files, names with compareText; a folder is
 * collapsed unless its path is in expanded. depth counts levels below the group header (0 = top).
 */
export function treeFileRows(groups: readonly FileGroup[], expanded: ReadonlySet<string>): TreeFileRow[] {
  const rows: TreeFileRow[] = [];
  for (const group of groups) {
    rows.push({ kind: "header", key: "header:" + group.section, group, path: "", depth: 0, name: group.title });
    interface DirNode {
      name: string;
      path: string;
      dirs: Map<string, DirNode>;
      files: { name: string; file: GitListFile }[];
    }
    const root: DirNode = { name: "", path: "", dirs: new Map(), files: [] };
    for (const file of group.files) {
      const parts = file.path.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const name = parts[i]!;
        const dirPath = parts.slice(0, i + 1).join("/");
        let child = node.dirs.get(name);
        if (!child) {
          child = { name, path: dirPath, dirs: new Map(), files: [] };
          node.dirs.set(name, child);
        }
        node = child;
      }
      node.files.push({ name: parts[parts.length - 1]!, file });
    }
    const walk = (node: DirNode, depth: number) => {
      const dirs = [...node.dirs.values()].sort((a, b) => compareText(a.name, b.name));
      const files = [...node.files].sort((a, b) => compareText(a.name, b.name));
      for (const dir of dirs) {
        const key = group.section + ":dir:" + dir.path;
        rows.push({ kind: "dir", key, group, path: dir.path, depth, name: dir.name });
        if (expanded.has(key)) walk(dir, depth + 1);
      }
      for (const entry of files) {
        rows.push({
          kind: "file",
          key: group.section + ":" + entry.file.path,
          group,
          path: entry.file.path,
          depth,
          name: entry.name,
          file: entry.file,
        });
      }
    };
    walk(root, 1);
  }
  return rows;
}

/** Total uncommitted line counts of a status (staged + unstaged + untracked). */
export function uncommittedTotals(files: readonly GitFileStatus[]): { additions: number; deletions: number; count: number } {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    if (file.untracked) {
      additions += file.additions;
      deletions += file.deletions;
    } else {
      additions += (file.staged ? file.stagedAdditions : 0) + file.additions;
      deletions += (file.staged ? file.stagedDeletions : 0) + file.deletions;
    }
  }
  return { additions, deletions, count: files.length };
}
