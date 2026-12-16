import { stat } from "node:fs/promises";
import path from "node:path";
import type { GitFileStatus, GitPorcelainLetter, GitStatusResponse } from "@hoorse/protocol/git";
import { resolveRepository, runGit, type GitResult } from "./run.js";

export type GitStatusPayload = Omit<GitStatusResponse["payload"], "requestId">;

const MAX_STATUS_FILES = 5000;

interface Numstat {
  additions: number;
  deletions: number;
  binary: boolean;
}

/** Parses `git diff --numstat -z` (renames as "add\tdel\t\0old\0new\0", binary as "-\t-"). */
function parseNumstat(stdout: string): Map<string, Numstat> {
  const map = new Map<string, Numstat>();
  let i = 0;
  while (i < stdout.length) {
    const tab1 = stdout.indexOf("\t", i);
    if (tab1 === -1) break;
    const tab2 = stdout.indexOf("\t", tab1 + 1);
    if (tab2 === -1) break;
    const add = stdout.slice(i, tab1);
    const del = stdout.slice(tab1 + 1, tab2);
    const binary = add === "-" || del === "-";
    const additions = binary ? 0 : Number.parseInt(add, 10) || 0;
    const deletions = binary ? 0 : Number.parseInt(del, 10) || 0;
    let filePath = stdout.slice(tab2 + 1);
    let next = i;
    const nul = filePath.indexOf("\0");
    if (nul === -1) break;
    filePath = filePath.slice(0, nul);
    next = tab2 + 1 + nul + 1;
    if (filePath === "") {
      // Rename: original NUL-terminated, then the new path.
      const oldEnd = stdout.indexOf("\0", next);
      if (oldEnd === -1) break;
      const newEnd = stdout.indexOf("\0", oldEnd + 1);
      if (newEnd === -1) break;
      filePath = stdout.slice(oldEnd + 1, newEnd);
      next = newEnd + 1;
    }
    // A path with a newline is still one entry; the map key is the worktree-relative path git reports.
    map.set(filePath, { additions, deletions, binary });
    i = next;
  }
  return map;
}

async function untrackedStats(
  root: string,
  filePath: string,
): Promise<{ additions: number; deletions: number; binary: boolean }> {
  try {
    const info = await stat(path.join(root, filePath));
    // Do not read huge untracked files just to count lines: report 0 lines for files over 1 MiB.
    if (!info.isFile() || info.size > 1024 * 1024)
      return { additions: 0, deletions: 0, binary: false };
    const text = await Bun.file(path.join(root, filePath)).text();
    if (text.includes("\u0000")) return { additions: 0, deletions: 0, binary: true };
    if (text.length === 0) return { additions: 0, deletions: 0, binary: false };
    const lines = text.split("\n");
    const additions = lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
    return { additions, deletions: 0, binary: false };
  } catch {
    return { additions: 0, deletions: 0, binary: false };
  }
}

async function currentOperation(
  root: string,
): Promise<"merge" | "rebase" | "cherry-pick" | "revert" | null> {
  const gitDir = await runGit(root, ["rev-parse", "--git-dir"]);
  if (gitDir.code !== 0) return null;
  const dir = path.resolve(root, gitDir.stdout.trim());
  const exists = async (name: string) => {
    try {
      await stat(path.join(dir, name));
      return true;
    } catch {
      return false;
    }
  };
  if ((await exists("rebase-merge")) || (await exists("rebase-apply"))) return "rebase";
  if (await exists("MERGE_HEAD")) return "merge";
  if (await exists("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (await exists("REVERT_HEAD")) return "revert";
  return null;
}

export async function readStatus(directory: string): Promise<GitStatusPayload> {
  const found = await resolveRepository(directory);
  if ("error" in found) {
    return { isRepo: found.error !== "Not a Git repository.", error: found.error };
  }
  const root = found.root;
  const [status, worktreeNumstat, stagedNumstat, operation] = await Promise.all([
    runGit(root, [
      "--no-optional-locks",
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--untracked-files=all",
      "--find-renames",
    ]),
    runGit(root, [
      "--no-optional-locks",
      "diff",
      "--numstat",
      "-z",
      "--find-renames",
      "--no-ext-diff",
    ]),
    runGit(root, [
      "--no-optional-locks",
      "diff",
      "--cached",
      "--numstat",
      "-z",
      "--find-renames",
      "--no-ext-diff",
    ]),
    currentOperation(root),
  ]);
  if (status.code !== 0) {
    return { isRepo: true, error: status.stderr.trim() || "git status failed" };
  }
  return parseStatus(root, status, worktreeNumstat, stagedNumstat, operation);
}

async function parseStatus(
  root: string,
  status: GitResult,
  worktreeNumstat: GitResult,
  stagedNumstat: GitResult,
  operation: "merge" | "rebase" | "cherry-pick" | "revert" | null,
): Promise<GitStatusPayload> {
  const unstaged = parseNumstat(worktreeNumstat.stdout);
  const staged = parseNumstat(stagedNumstat.stdout);
  const files: GitFileStatus[] = [];
  let branch: string | null = null;
  let detached = false;
  let unborn = false;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let complete = !status.truncated;
  const entries = status.stdout.split("\0");
  let i = 0;
  while (i < entries.length) {
    const entry = entries[i]!;
    i++;
    if (!entry) continue;
    if (entry.startsWith("# ")) {
      const [key, ...rest] = entry.slice(2).split(" ");
      const value = rest.join(" ");
      if (key === "branch.oid") unborn = value === "(initial)";
      else if (key === "branch.head") {
        detached = value === "(detached)";
        branch = detached ? null : value;
      } else if (key === "branch.upstream") upstream = value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          ahead = Number(m[1]);
          behind = Number(m[2]);
        }
      }
      continue;
    }
    if (files.length >= MAX_STATUS_FILES) {
      complete = false;
      break;
    }
    const parsed = await parseStatusEntry(entry, entries[i], root, unstaged, staged);
    if (parsed.consumeNext) i++;
    if (parsed.file) files.push(parsed.file);
  }
  return {
    isRepo: true,
    branch,
    detached,
    unborn,
    upstream,
    ahead,
    behind,
    operation,
    files,
    ...(complete ? {} : { error: "Too many changed files to list completely." }),
  };
}

interface ParsedStatusEntry {
  file?: GitFileStatus;
  consumeNext?: boolean;
}

/** One porcelain v2 record (a "2" rename's original path is the entry after it). */
async function parseStatusEntry(
  entry: string,
  nextEntry: string | undefined,
  root: string,
  unstaged: Map<string, Numstat>,
  staged: Map<string, Numstat>,
): Promise<ParsedStatusEntry> {
  if (entry.startsWith("? ")) {
    const filePath = entry.slice(2);
    const stats = await untrackedStats(root, filePath);
    return {
      file: {
        path: filePath,
        index: "?",
        worktree: "?",
        untracked: true,
        staged: false,
        additions: stats.additions,
        deletions: stats.deletions,
        stagedAdditions: 0,
        stagedDeletions: 0,
        ...(stats.binary ? { binary: true } : {}),
      },
    };
  }
  const parts = entry.split(" ");
  if (entry.startsWith("1 ")) {
    // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    if (parts.length < 9) return {};
    return { file: fileEntry(parts.slice(8).join(" "), parts[1]!, unstaged, staged) };
  }
  if (entry.startsWith("2 ")) {
    // 2 <XY> ... <X><score> <path>\0<origPath>
    if (parts.length < 10) return {};
    const item = fileEntry(parts.slice(9).join(" "), parts[1]!, unstaged, staged);
    if (nextEntry) item.originalPath = nextEntry;
    return { file: item, consumeNext: true };
  }
  if (entry.startsWith("u ")) {
    // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    if (parts.length < 11) return {};
    const xy = parts[1]!;
    return {
      file: {
        ...fileEntry(parts.slice(10).join(" "), xy, unstaged, staged),
        index: letterOf(xy[0], "U"),
        worktree: letterOf(xy[1], "U"),
      },
    };
  }
  return {};
}

function letterOf(value: string | undefined, fallback: GitPorcelainLetter): GitPorcelainLetter {
  const letter = value ?? fallback;
  switch (letter) {
    case ".":
    case "M":
    case "T":
    case "A":
    case "D":
    case "R":
    case "C":
    case "U":
    case "?":
    case "!":
    case " ":
      return letter;
    default:
      return fallback;
  }
}

function fileEntry(
  filePath: string,
  xy: string,
  unstaged: Map<string, Numstat>,
  staged: Map<string, Numstat>,
): GitFileStatus {
  const index = letterOf(xy[0], ".");
  const worktree = letterOf(xy[1], ".");
  const stagedStats = staged.get(filePath);
  const unstagedStats = unstaged.get(filePath);
  const untracked = index === "?";
  return {
    path: filePath,
    index,
    worktree,
    untracked,
    staged: !untracked && index !== ".",
    additions: unstagedStats?.additions ?? 0,
    deletions: unstagedStats?.deletions ?? 0,
    stagedAdditions: stagedStats?.additions ?? 0,
    stagedDeletions: stagedStats?.deletions ?? 0,
    ...(stagedStats?.binary || unstagedStats?.binary ? { binary: true } : {}),
  };
}
