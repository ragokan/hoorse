import type { Stats } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import path from "node:path";
import type { GitFileChangeKind, GitFileDiff } from "@hoorse/protocol/git";
import { COMMIT_FLAGS, fileChangeKind, parseChangedFiles } from "./history.js";
import { resolveRepository, runGit, safeRepoPath } from "./run.js";

/** A patch over this size or line count is reported as tooLarge with no patch sent to the app. */
const MAX_PATCH_BYTES = 512 * 1024;
const MAX_PATCH_LINES = 4000;
const MAX_UNTRACKED_BYTES = 512 * 1024;
/** A commit's patches together, with room to spare under the 8 MiB message the app's socket takes. */
const MAX_COMMIT_PATCH_BYTES = 4 * 1024 * 1024;
const MAX_COMMIT_FILES = 200;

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

/** True when a patch is over the cap one file may send. */
function overPatchCap(patch: string): boolean {
  return (
    Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES || countPatch(patch).lines > MAX_PATCH_LINES
  );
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

/** What the index holds for a file: nothing, one copy, or the two or three sides of a conflict. */
async function indexState(
  root: string,
  filePath: string,
): Promise<"untracked" | "tracked" | "unmerged"> {
  const entries = await runGit(root, [
    "--no-optional-locks",
    "ls-files",
    "--stage",
    "-z",
    "--",
    filePath,
  ]);
  if (entries.code !== 0 || !entries.stdout) return "untracked";
  // `<mode> <object> <stage>\t<path>`, where a stage above 0 is one side of a conflict.
  return /^\d+ [0-9a-f]+ [1-3]\t/.test(entries.stdout) ? "unmerged" : "tracked";
}

async function buildUntracked(root: string, filePath: string): Promise<GitFileDiff> {
  const full = path.join(root, filePath);
  let info: Stats;
  try {
    info = await lstat(full);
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
  // A link is shown as git stores it, the path it points to: never the file behind it.
  const link = info.isSymbolicLink();
  if (!link && !info.isFile()) {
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
  const bytes = new Uint8Array(
    link ? await readlink(full, "buffer") : await Bun.file(full).arrayBuffer(),
  );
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
    `new file mode ${link ? "120000" : "100644"}`,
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

  const state = input.staged ? "tracked" : await indexState(root, filePath);
  if (state === "untracked") {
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
    // Git's own diff of a conflicted file is a combined one, which shows as no changes.
    ...(state === "unmerged" ? ["HEAD"] : []),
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
    statusParts.length > 0 ? fileChangeKind(statusParts[0]) : "modified";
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

/** A path as git quotes it in a patch header (`"a/\\303\\274\\t.txt"`), read back. */
function unquotePath(text: string): string {
  if (!text.startsWith('"')) return text;
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  const encoder = new TextEncoder();
  const body = text.slice(1, text.lastIndexOf('"'));
  for (const [token, octal, letter] of body.matchAll(/\\([0-7]{3})|\\([\s\S])|[^\\]+/g)) {
    if (octal) bytes.push(Number.parseInt(octal, 8));
    else if (letter) bytes.push(escapes[letter] ?? letter.charCodeAt(0));
    else bytes.push(...encoder.encode(token));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The file one patch section is about, from its header lines. */
function sectionPath(section: string): string {
  // A rename's header names two paths; the line naming the new one comes before the first hunk.
  const moved = /^rename to (.*)$/m.exec(section);
  if (moved) return unquotePath(moved[1]);
  const names = section.slice("diff --git ".length, section.indexOf("\n"));
  // Otherwise both names are the same, so an unquoted one is half of what `a/` and `b/` leave.
  if (!names.startsWith('"')) return names.slice(2, 2 + (names.length - 5) / 2);
  return unquotePath(/^"(?:\\.|[^"\\])*"/.exec(names)![0]).slice(2);
}

/**
 * Each file's patch out of one `git show --patch`. A typechange has two sections. A cut output drops
 * its last, partial section.
 */
function splitPatches(stdout: string, truncated: boolean): Map<string, string> {
  const sections = stdout.split(/(?<=\n)(?=diff --git )/).filter(Boolean);
  const cut = truncated ? sections.pop() : undefined;
  const patches = new Map<string, string>();
  for (const section of sections) {
    const file = sectionPath(section);
    patches.set(file, (patches.get(file) ?? "") + section);
  }
  // Half of a typechange is not the file's patch.
  if (cut) patches.delete(sectionPath(cut));
  return patches;
}

/** One commit's files with their patches, `MAX_COMMIT_PATCH_BYTES` of them in all (commit viewer). */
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
  const commit = verify.stdout.trim();
  const show = [
    // Accented names stay readable in the patch's headers.
    "-c",
    "core.quotePath=false",
    "show",
    ...COMMIT_FLAGS,
    // A merge is what it brought to the branch it was made on.
    "--diff-merges=first-parent",
    "--submodule=short",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--format=",
  ];
  const listed = await runGit(root, [...show, "--raw", "--numstat", "-z", commit]);
  if (listed.code !== 0 && !listed.truncated)
    return { files: [], truncated: false, error: listed.stderr.trim() || "git show failed" };
  const changed = parseChangedFiles(listed.stdout.split("\0")).files;
  const shown = changed.slice(0, MAX_COMMIT_FILES);
  // A file that changed more lines than the cap is too large whatever its patch says, so git is not
  // asked for it.
  const readable = shown.filter((file) => file.additions + file.deletions <= MAX_PATCH_LINES);
  let patches = new Map<string, string>();
  let cut = false;
  if (readable.length > 0) {
    // Git pairs a rename only when it is given both of its paths.
    const paths =
      readable.length < changed.length
        ? readable.flatMap((file) =>
            file.originalPath ? [file.originalPath, file.path] : [file.path],
          )
        : [];
    const patch = await runGit(root, [...show, "--patch", "-U3", commit, "--", ...paths]);
    cut = patch.truncated;
    patches = splitPatches(patch.stdout, cut);
  }
  const listedAll = new Set(readable);
  let room = MAX_COMMIT_PATCH_BYTES;
  const files = shown.map((file): GitFileDiff => {
    const patch = patches.get(file.path) ?? "";
    // What it adds to the reply, escapes included.
    const size = Buffer.byteLength(JSON.stringify(patch), "utf8");
    const tooLarge =
      !listedAll.has(file) ||
      (cut && !patches.has(file.path)) ||
      size > room ||
      overPatchCap(patch);
    if (!tooLarge) room -= size;
    const { originalPath, status, additions, deletions, binary } = file;
    const sent = tooLarge ? "" : patch;
    const diff: GitFileDiff = {
      path: file.path,
      status,
      additions,
      deletions,
      patch: sent,
      tooLarge,
    };
    if (originalPath) diff.originalPath = originalPath;
    if (binary) diff.binary = true;
    return diff;
  });
  const truncated = listed.truncated || changed.length > MAX_COMMIT_FILES;
  return { files, truncated, error: null };
}
