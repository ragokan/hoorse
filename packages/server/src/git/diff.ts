import { stat } from "node:fs/promises";
import path from "node:path";
import type { GitFileChangeKind, GitFileDiff } from "@hoorse/protocol/git";
import { resolveRepository, runGit, safeRepoPath } from "./run.js";

/** A patch over this size or line count is reported as tooLarge with no patch sent to the app. */
export const MAX_PATCH_BYTES = 512 * 1024;
export const MAX_PATCH_LINES = 4000;
const MAX_UNTRACKED_BYTES = 512 * 1024;

export interface GitDiffPayload {
  file: GitFileDiff | null;
  error: string | null;
}

function countPatch(patch: string): { additions: number; deletions: number; lines: number } {
  let additions = 0;
  let deletions = 0;
  let lines = 0;
  for (const line of patch.split("\n")) {
    lines++;
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return { additions, deletions, lines };
}

function numstatKind(
  stdout: string,
): { additions: number; deletions: number; binary: boolean } | null {
  const tab1 = stdout.indexOf("\t");
  if (tab1 === -1) return null;
  const tab2 = stdout.indexOf("\t", tab1 + 1);
  if (tab2 === -1) return null;
  const add = stdout.slice(0, tab1);
  const del = stdout.slice(tab1 + 1, tab2);
  const binary = add === "-" || del === "-";
  return {
    additions: binary ? 0 : Number.parseInt(add, 10) || 0,
    deletions: binary ? 0 : Number.parseInt(del, 10) || 0,
    binary,
  };
}

function kindFromNameStatus(status: string): GitFileChangeKind {
  const letter = status[0] ?? "M";
  switch (letter) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechange";
    case "U":
      return "unmerged";
    default:
      return "modified";
  }
}

async function isTracked(root: string, filePath: string): Promise<boolean> {
  const result = await runGit(root, [
    "--no-optional-locks",
    "ls-files",
    "--error-unmatch",
    "--",
    filePath,
  ]);
  return result.code === 0;
}

async function buildUntracked(root: string, filePath: string): Promise<GitFileDiff> {
  const full = path.join(root, filePath);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(full);
  } catch {
    return {
      path: filePath,
      status: "untracked",
      additions: 0,
      deletions: 0,
      patch: "",
      tooLarge: false,
    };
  }
  if (!info.isFile()) {
    return {
      path: filePath,
      status: "untracked",
      additions: 0,
      deletions: 0,
      binary: true,
      patch: "",
    };
  }
  if (info.size > MAX_UNTRACKED_BYTES) {
    return {
      path: filePath,
      status: "untracked",
      additions: 0,
      deletions: 0,
      patch: "",
      tooLarge: true,
    };
  }
  const bytes = new Uint8Array(await Bun.file(full).arrayBuffer());
  if (bytes.includes(0)) {
    return {
      path: filePath,
      status: "untracked",
      additions: 0,
      deletions: 0,
      binary: true,
      patch: "",
    };
  }
  const text = new TextDecoder().decode(bytes);
  if (text.length === 0) {
    return {
      path: filePath,
      status: "untracked",
      additions: 0,
      deletions: 0,
      patch: "",
      tooLarge: false,
    };
  }
  const endsWithNewline = text.endsWith("\n");
  const body = endsWithNewline ? text.slice(0, -1) : text;
  const lines = body.split("\n");
  const patch = [
    `diff --git a/${filePath} b/${filePath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    ...(endsWithNewline ? [] : ["\\ No newline at end of file"]),
  ].join("\n");
  if (patch.length > MAX_PATCH_BYTES || lines.length + 5 > MAX_PATCH_LINES) {
    return {
      path: filePath,
      status: "untracked",
      additions: lines.length,
      deletions: 0,
      patch: "",
      tooLarge: true,
    };
  }
  return {
    path: filePath,
    status: "untracked",
    additions: lines.length,
    deletions: 0,
    patch,
    tooLarge: false,
  };
}

/**
 * One file's patch against the index (staged) or the working tree. Untracked files get a synthetic
 * new-file patch. The patch is bounded: over the cap, `tooLarge` is set and no patch is sent.
 */
export async function readFileDiff(input: {
  directory: string;
  path: string;
  originalPath?: string;
  staged: boolean;
  context?: number;
  ignoreWhitespace?: boolean;
}): Promise<GitDiffPayload> {
  const found = await resolveRepository(input.directory);
  if ("error" in found) return { file: null, error: found.error };
  const root = found.root;
  const filePath = safeRepoPath(root, input.path);
  if (!filePath) return { file: null, error: "Path is outside the repository." };
  const originalPath = input.originalPath ? safeRepoPath(root, input.originalPath) : null;

  const untrackedNow = !input.staged && !(await isTracked(root, filePath));
  if (untrackedNow) {
    const file = await buildUntracked(root, filePath);
    return { file, error: null };
  }

  const context = input.context ?? 3;
  const common = [
    "--no-optional-locks",
    "diff",
    ...(input.staged ? ["--cached"] : []),
    "--no-ext-diff",
    "--no-color",
    "--find-renames",
    `-U${context}`,
    ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
  ];
  const pathspec =
    originalPath && originalPath !== filePath ? [originalPath, filePath] : [filePath];
  const [patchResult, numstatResult, nameStatus] = await Promise.all([
    runGit(root, [...common, "--patch", "--", ...pathspec]),
    runGit(root, [...common, "--numstat", "-z", "--", ...pathspec]),
    runGit(root, [...common, "--name-status", "-z", "--", ...pathspec]),
  ]);
  if (patchResult.code !== 0) {
    return { file: null, error: patchResult.stderr.trim() || "git diff failed" };
  }
  return {
    file: buildDiffFile(
      filePath,
      originalPath,
      patchResult,
      numstatResult.stdout,
      nameStatus.stdout,
    ),
    error: null,
  };
}

/** Builds the bounded GitFileDiff from the three git outputs (patch, numstat, name-status). */
function buildDiffFile(
  filePath: string,
  originalPath: string | null,
  patchResult: { stdout: string; truncated: boolean },
  numstatStdout: string,
  nameStatusStdout: string,
): GitFileDiff {
  const numstat = numstatKind(numstatStdout);
  const statusParts = nameStatusStdout.split("\0").filter((part) => part.length > 0);
  const status: GitFileChangeKind =
    statusParts.length > 0 ? kindFromNameStatus(statusParts[0]!) : "modified";
  const base = {
    path: filePath,
    ...(originalPath && originalPath !== filePath ? { originalPath } : {}),
    status,
  };
  if (numstat?.binary) {
    return { ...base, additions: 0, deletions: 0, binary: true, patch: "", tooLarge: false };
  }
  const patch = patchResult.stdout;
  const counted = countPatch(patch);
  const additions = numstat?.additions ?? counted.additions;
  const deletions = numstat?.deletions ?? counted.deletions;
  const tooLarge =
    patchResult.truncated ||
    Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES ||
    counted.lines > MAX_PATCH_LINES;
  return tooLarge
    ? { ...base, additions, deletions, patch: "", tooLarge: true }
    : { ...base, additions, deletions, patch, tooLarge: false };
}

/** All files' bounded patches for one commit (commit viewer). Stops adding files past the page cap. */
export async function readCommitDiff(
  directory: string,
  sha: string,
): Promise<{ files: GitFileDiff[]; truncated: boolean; error: string | null }> {
  const found = await resolveRepository(directory);
  if ("error" in found) return { files: [], truncated: false, error: found.error };
  const root = found.root;
  if (!/^[0-9a-fA-F]{4,64}$/.test(sha))
    return { files: [], truncated: false, error: "Invalid commit." };
  const verify = await runGit(root, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
  if (verify.code !== 0) return { files: [], truncated: false, error: "Commit not found." };
  const names = await runGit(root, [
    "show",
    "--no-ext-diff",
    "--no-color",
    "--no-renames",
    "--name-status",
    "-z",
    "--format=",
    sha,
  ]);
  if (names.code !== 0)
    return { files: [], truncated: false, error: names.stderr.trim() || "git show failed" };
  const parts = names.stdout.split("\0").filter((part) => part.length > 0);
  const files: GitFileDiff[] = [];
  const maxFiles = 200;
  let truncated = parts.length / 2 > maxFiles;
  for (let i = 0; i + 1 < parts.length && files.length < maxFiles; i += 2) {
    const status = kindFromNameStatus(parts[i]!);
    const filePath = parts[i + 1]!;
    const diff = await runGit(root, [
      "show",
      "--no-ext-diff",
      "--no-color",
      "--format=",
      "--patch",
      "-U3",
      sha,
      "--",
      filePath,
    ]);
    const numstat = await runGit(root, [
      "show",
      "--no-ext-diff",
      "--format=",
      "--numstat",
      "-z",
      sha,
      "--",
      filePath,
    ]);
    const stats = numstatKind(numstat.stdout);
    const patch = diff.stdout;
    const counted = countPatch(patch);
    const tooLarge =
      diff.truncated ||
      Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES ||
      counted.lines > MAX_PATCH_LINES;
    files.push({
      path: filePath,
      status,
      additions: stats?.additions ?? counted.additions,
      deletions: stats?.deletions ?? counted.deletions,
      ...(stats?.binary ? { binary: true } : {}),
      ...(tooLarge ? { patch: "", tooLarge: true } : { patch, tooLarge: false }),
    });
  }
  if (parts.length / 2 > maxFiles) truncated = true;
  return { files, truncated, error: null };
}
