// Diff lines of an edit tool call.
// Follows jsdiff (`diffArrays`, `diffWordsWithSpace`); the app has no `diff` package, so
// `diffSequences` is Myers' algorithm with jsdiff's `maxEditLength` bail-out and its part order
// (a change's removed run before its added run).
import type { ToolCallDetail } from "../../../core/index";
interface DiffSegment {
  text: string;
  changed: boolean;
}

export interface DiffLine {
  type: "add" | "remove" | "context" | "header";
  content: string;
  segments?: DiffSegment[];
}

export interface DiffPart<T> {
  value: T[];
  added: boolean;
  removed: boolean;
}

/**
 * The shortest edit script from `a` to `b` as parts (Myers, O(ND)). `undefined` past `maxEditLength`
 * edits, as jsdiff gives.
 */
export function diffSequences<T>(a: readonly T[], b: readonly T[], maxEditLength = Infinity): DiffPart<T>[] | undefined {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxEditLength);
  const offset = max + 1;
  let v: Int32Array = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[k - 1 + offset]! < v[k + 1 + offset]!) ? v[k + 1 + offset]! : v[k - 1 + offset]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[k + offset] = x;
      if (x >= n && y >= m) {
        found = d;
        break outer;
      }
    }
  }
  if (found < 0) return undefined;

  type Op = { kind: "equal" | "add" | "remove"; value: T };
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d--) {
    v = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && v[k - 1 + offset]! < v[k + 1 + offset]!) ? k + 1 : k - 1;
    const prevX = v[prevK + offset]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: "equal", value: a[x - 1]! });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ kind: "add", value: b[y - 1]! });
      else ops.push({ kind: "remove", value: a[x - 1]! });
    }
    x = prevX;
    y = prevY;
  }
  ops.reverse();

  const parts: DiffPart<T>[] = [];
  const push = (kind: Op["kind"], value: T) => {
    const last = parts.at(-1);
    const added = kind === "add";
    const removed = kind === "remove";
    if (last && last.added === added && last.removed === removed) last.value.push(value);
    else parts.push({ value: [value], added, removed });
  };
  for (let index = 0; index < ops.length; ) {
    if (ops[index]!.kind === "equal") {
      push("equal", ops[index]!.value);
      index++;
      continue;
    }
    // A change: its removals, then its additions.
    let end = index;
    while (end < ops.length && ops[end]!.kind !== "equal") end++;
    for (let i = index; i < end; i++) if (ops[i]!.kind === "remove") push("remove", ops[i]!.value);
    for (let i = index; i < end; i++) if (ops[i]!.kind === "add") push("add", ops[i]!.value);
    index = end;
  }
  return parts;
}

function splitIntoLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

/** Past this many edits the diff is not worth finding, so the text shows as removed, then added. */
const MAX_EDIT_LENGTH = 500;

/** jsdiff's `diffWordsWithSpace` tokens: runs of spaces, brackets and quotes, and words between word boundaries. */
function wordTokens(text: string): string[] {
  return text.split(/(\s+|[()[\]{}'"]|\b)/).filter((token) => token.length > 0);
}

function wordLevelSegments(oldLine: string, newLine: string): { oldSegments: DiffSegment[]; newSegments: DiffSegment[] } {
  const parts = diffSequences(wordTokens(oldLine), wordTokens(newLine), MAX_EDIT_LENGTH);
  if (!parts) {
    return { oldSegments: [{ text: oldLine, changed: true }], newSegments: [{ text: newLine, changed: true }] };
  }
  return {
    oldSegments: parts.filter((part) => !part.added).map((part) => ({ text: part.value.join(""), changed: part.removed })),
    newSegments: parts.filter((part) => !part.removed).map((part) => ({ text: part.value.join(""), changed: part.added })),
  };
}

export function buildLineDiff(originalText: string, updatedText: string): DiffLine[] {
  const originalLines = splitIntoLines(originalText);
  const updatedLines = splitIntoLines(updatedText);
  const parts = diffSequences(originalLines, updatedLines, MAX_EDIT_LENGTH) ?? [
    { added: false, removed: true, value: originalLines },
    { added: true, removed: false, value: updatedLines },
  ];
  const diff = parts.flatMap((part): DiffLine[] =>
    part.value.map((line) => {
      if (part.added) return { type: "add", content: `+${line}` };
      if (part.removed) return { type: "remove", content: `-${line}` };
      return { type: "context", content: ` ${line}` };
    }),
  );
  // Word-level segments for adjacent remove/add pairs. They only count the too-large gate's runs, and a line's
  // runs are at most its characters, so the rows and characters of a diff under the run limit bound the runs
  // under it too: such a diff needs none (the gate answers the same). Past the row or character limit the gate
  // is already true whatever the runs are, so skip the segments: a long changed line's word diff can be huge.
  let characters = 0;
  for (const line of diff) characters += line.content.length;
  if (diff.length > PREVIEW_MAX_ROWS || characters > PREVIEW_MAX_CHARACTERS || diff.length + characters <= PREVIEW_MAX_RUNS) return diff;
  for (let index = 0; index < diff.length - 1; index++) {
    const current = diff[index]!;
    const next = diff[index + 1]!;
    if (current.type === "remove" && next.type === "add") {
      const { oldSegments, newSegments } = wordLevelSegments(current.content.slice(1), next.content.slice(1));
      current.segments = oldSegments;
      next.segments = newSegments;
    }
  }
  return diff;
}

/** A file's first header line: `diff --git` in git patches, `Index:` in OpenCode's. */
function isFileHeader(line: string): boolean {
  return line.startsWith("diff --git ") || line.startsWith("Index: ");
}

export function parseUnifiedDiff(diffText?: string): DiffLine[] {
  if (!diffText) return [];
  const lines = splitIntoLines(diffText);
  const hasMultipleFiles = lines.filter(isFileHeader).length > 1;
  const diff: DiffLine[] = [];
  for (const line of lines) {
    if (!line.length) {
      diff.push({ type: "context", content: line });
      continue;
    }
    if (line.startsWith("@@") || (hasMultipleFiles && isFileHeader(line))) {
      diff.push({ type: "header", content: line });
      continue;
    }
    if (line.startsWith("+")) {
      if (!line.startsWith("+++")) diff.push({ type: "add", content: line });
      continue;
    }
    if (line.startsWith("-")) {
      if (!line.startsWith("---")) diff.push({ type: "remove", content: line });
      continue;
    }
    if (isFileHeader(line) || line.startsWith("index ") || line.startsWith("===")) continue;
    if (line.startsWith("\\ No newline")) {
      diff.push({ type: "header", content: line });
      continue;
    }
    diff.push({ type: "context", content: line });
  }
  return diff;
}

function diffLineCode(line: DiffLine): string {
  const { content, type } = line;
  if (type === "add" || type === "remove") return content.startsWith(type === "add" ? "+" : "-") ? content.slice(1) : content;
  if (type === "context") return content.startsWith(" ") ? content.slice(1) : content;
  return content;
}

/** The most word-level runs (segments) a diff previews with (isDiffPreviewTooLarge). */
const PREVIEW_MAX_RUNS = 8_000;
/** The most rows and characters a diff previews with. */
const PREVIEW_MAX_ROWS = 1_000;
const PREVIEW_MAX_CHARACTERS = 128_000;

/**
 * Past 1,000 rows, 128,000 characters or 8,000 runs a diff is not previewed (git/diff-preview.ts). Runs
 * are the lines' word segments (the native view's rows are the real bound now; no tokens are attached).
 */
export function isDiffPreviewTooLarge(lines: Iterable<DiffLine>): boolean {
  let rows = 0;
  let characters = 0;
  let runs = 0;
  for (const line of lines) {
    rows += 1;
    characters += line.content.length;
    runs += line.segments?.length ?? 1;
    if (rows > PREVIEW_MAX_ROWS || characters > PREVIEW_MAX_CHARACTERS || runs > PREVIEW_MAX_RUNS) return true;
  }
  return false;
}

/**
 * A text as DiffView should diff it, so its lines are exactly the ones the old split-on-newline diff
 * saw (`splitIntoLines`): CRLF normalised to LF (so an LF-to-CRLF-only edit shows no change), then
 * one final line break appended. DiffView's line splitting drops a final empty line and compares
 * lines with their breaks: appending makes `a\nb` against `a\nb\nc` show only the addition (not
 * `b` removed and re-added), keeps a trailing blank line a line (so adding or removing only the
 * final break still shows, and a text ending in a break gains its trailing blank row back), and an
 * empty text stays empty (no lines).
 */
export function prepareDiffText(text: string): string {
  const lf = text.replace(/\r\n/g, "\n");
  return lf === "" ? lf : lf + "\n";
}

/**
 * A patch of one hunk whose header names no function (`@@ -1,3 +1,4 @@`, what a tool's edit or a permission request
 * writes): NSH draws that header as a blank row at the top, which the mockup's diff has not, so such a patch is shown as
 * its two texts (no header row; the file's language comes with them).
 */
export function hasOnlyBlankHunkHeader(lines: readonly DiffLine[]): boolean {
  const headers = lines.filter((line) => line.type === "header" && !line.content.startsWith("\\"));
  return headers.length === 1 && /^@@[^@]*@@\s*$/.test(headers[0]!.content);
}

/**
 * A one-hunk patch (`hasOnlyBlankHunkHeader`) as the rows it shows and the two texts they came from. The header rows and the
 * blank line a final newline leaves are not rows. `\ No newline at end of file` follows the line that ends a side without a
 * break (a `-` line is the old side's, a `+` line the new one's, a context line both): when only one side lacks it, the other
 * text gets its break back, so an edit of the final newline alone still differs (DiffView compares lines with their breaks).
 */
export function patchAsTexts(lines: readonly DiffLine[]): { rows: DiffLine[]; oldText: string; newText: string } {
  const rows = lines.filter((line, index) => line.type !== "header" && !(index === lines.length - 1 && line.content === ""));
  const texts = diffLinesToTexts(rows);
  let oldBare = false;
  let newBare = false;
  lines.forEach((line, index) => {
    if (line.type !== "header" || !line.content.startsWith("\\")) return;
    const before = lines[index - 1]?.type;
    if (before === "remove" || before === "context") oldBare = true;
    if (before === "add" || before === "context") newBare = true;
  });
  // A side with no lines stays empty: the break would be a blank line of its own.
  return {
    rows,
    oldText: newBare && !oldBare && texts.oldText !== "" ? texts.oldText + "\n" : texts.oldText,
    newText: oldBare && !newBare && texts.newText !== "" ? texts.newText + "\n" : texts.newText,
  };
}

/** The two texts a parsed diff came from (headers dropped, prefixes stripped), for showing it as two texts. */
export function diffLinesToTexts(lines: readonly DiffLine[]): { oldText: string; newText: string } {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  for (const line of lines) {
    if (line.type === "context") {
      const code = diffLineCode(line);
      oldLines.push(code);
      newLines.push(code);
    } else if (line.type === "remove") oldLines.push(diffLineCode(line));
    else if (line.type === "add") newLines.push(diffLineCode(line));
  }
  // The trailing blank line a patch's final newline leaves on both sides stays: prepared for DiffView
  // it is a line of each text, as the old viewer drew it.
  return { oldText: oldLines.join("\n"), newText: newLines.join("\n") };
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** A git diff --git header's two paths, as written there (a/ and b/ included). */
function parseGitDiffHeader(line: string): [string, string] | undefined {
  if (!line.startsWith("diff --git ")) return undefined;
  const rest = line.slice("diff --git ".length);
  // Quoted, as git writes paths needing quotes: "a/..." "b/..." with C-style escapes.
  const quoted = /^"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"$/.exec(rest);
  if (quoted) return [unquoteGitPath(quoted[1]!), unquoteGitPath(quoted[2]!)];
  // Unquoted paths may contain spaces; the separator is the last " b/" (the second path's prefix).
  const spaced = /^a\/(.*) b\/(.*)$/.exec(rest);
  if (spaced) return [`a/${spaced[1]}`, `b/${spaced[2]}`];
  const plain = /^(\S+) (\S+)$/.exec(rest);
  return plain ? [plain[1]!, plain[2]!] : undefined;
}

/** Git's C-style quoting undone: \" \\ \n \t and octal byte escapes (UTF-8 bytes, decoded here). */
function unquoteGitPath(quoted: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < quoted.length; i++) {
    const ch = quoted[i]!;
    if (ch !== "\\") {
      bytes.push(ch.charCodeAt(0));
      continue;
    }
    const next = quoted[++i] ?? "";
    if (next === "n") bytes.push(10);
    else if (next === "t") bytes.push(9);
    else if (next >= "0" && next <= "7") {
      let octal = next;
      while (octal.length < 3 && /[0-7]/.test(quoted[i + 1] ?? "")) octal += quoted[++i];
      bytes.push(parseInt(octal, 8));
    } else bytes.push(next.charCodeAt(0));
  }
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i++;
    } else if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < bytes.length) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i + 1]! & 0x3f));
      i += 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < bytes.length) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i + 1]! & 0x3f) << 6) | (bytes[i + 2]! & 0x3f));
      i += 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4 && i + 3 < bytes.length) {
      out += String.fromCodePoint(((b0 & 0x07) << 18) | ((bytes[i + 1]! & 0x3f) << 12) | ((bytes[i + 2]! & 0x3f) << 6) | (bytes[i + 3]! & 0x3f));
      i += 4;
    } else {
      out += String.fromCharCode(b0);
      i++;
    }
  }
  return out;
}

/**
 * A patch's binary sections as the lines the old viewer showed for them: each "Binary files ... differ"
 * line as written, and a "GIT binary patch" section as the differ line its diff --git header names (the
 * old viewer showed the literal block's encoded lines; the differ line is the useful text). `afterHunk`
 * says whether the first binary section follows the first hunk, for placing the lines around DiffView.
 * preparePatchForDiffView drops these sections, so no zero-count file header stands in for them.
 */
export function binarySectionsOf(patch: string): { lines: string[]; afterHunk: boolean } {
  const lines = splitIntoLines(patch);
  const found: { text: string; index: number }[] = [];
  let firstHunk = -1;
  let lastGitHeader: [string, string] | undefined;
  lines.forEach((line, index) => {
    if (line.startsWith("@@") && firstHunk < 0) firstHunk = index;
    if (line.startsWith("diff --git ")) lastGitHeader = parseGitDiffHeader(line);
    else if (line.startsWith("Binary files ")) found.push({ text: line, index });
    else if (line === "GIT binary patch" && lastGitHeader) {
      found.push({ text: `Binary files ${lastGitHeader[0]} and ${lastGitHeader[1]} differ`, index });
    }
  });
  return {
    lines: found.map((entry) => entry.text),
    afterHunk: found.length > 0 && firstHunk >= 0 && found[0]!.index > firstHunk,
  };
}

/**
 * A unified diff DiffView's strict patch parser accepts, or `undefined` when it has no hunks at all (the
 * caller shows the rebuilt texts instead). The app's own parser is tolerant — it ignores hunk counts and
 * takes any `@@` line as a header — where DiffView rejects the whole patch on a wrong count or a
 * count-less heading (apply-patch's `@@ context` lines, converted upstream, carry no counts). So recount
 * every hunk from its body lines and synthesise the starts a heading omits (sequential within a file,
 * reset at each file's `diff --git` / `Index:` / `---` header); every other line passes through as
 * written, `\\ No newline` markers included (neither counted nor dropped). A hunk runs to the next
 * header — its declared counts never end it early — and a line with no marker is context, prefixed.
 */
export function preparePatchForDiffView(patch: string): string | undefined {
  const hadTrailingNewline = patch.endsWith("\n");
  const lines = splitIntoLines(patch);
  // The split's last "" is the final newline's phantom, not a line; it is restored when joining.
  if (hadTrailingNewline && lines[lines.length - 1] === "") lines.pop();
  const output: string[] = [];
  let hunks = 0;
  let nextOldStart = 1;
  let nextNewStart = 1;
  let index = 0;
  // File header lines are buffered until their first hunk: a binary section's headers and body
  // ("Binary files ... differ" / "GIT binary patch" literal) are dropped, not shown as a file.
  let pending: string[] = [];
  let skippingBinary = false;
  const isFileStart = (at: number) =>
    lines[at]!.startsWith("diff --git ") ||
    lines[at]!.startsWith("Index: ") ||
    (lines[at]!.startsWith("--- ") && (lines[at + 1] ?? "").startsWith("+++ "));
  while (index < lines.length) {
    const line = lines[index]!;
    if (skippingBinary) {
      if (!isFileStart(index) && !line.startsWith("@@")) {
        index++;
        continue;
      }
      skippingBinary = false;
    }
    if (!line.startsWith("@@")) {
      if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        pending = [];
        skippingBinary = true;
        index++;
        continue;
      }
      if (line.startsWith("diff --git ") || line.startsWith("Index: ") || line.startsWith("--- ")) {
        nextOldStart = 1;
        nextNewStart = 1;
      }
      pending.push(line);
      index++;
      continue;
    }
    output.push(...pending);
    pending = [];
    hunks++;
    const parsed = HUNK_HEADER.exec(line);
    const declaredOld = parsed?.[2] !== undefined ? Number(parsed[2]) : parsed ? 1 : undefined;
    const declaredNew = parsed?.[4] !== undefined ? Number(parsed[4]) : parsed ? 1 : undefined;
    const oldStart = parsed ? Number(parsed[1]) : nextOldStart;
    const newStart = parsed ? Number(parsed[3]) : nextNewStart;
    const context = parsed ? parsed[5]! : line.slice(2);
    index++;
    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];
    while (index < lines.length) {
      const bodyLine = lines[index]!;
      // A hunk runs to the next header: the declared counts never end it early (a too-small count would
      // lose the lines past it). They only settle the one ambiguity — a "--- " / "+++ " pair inside a
      // hunk is deleted and added text, unless the counts are met (or absent) or a hunk follows it.
      const met =
        declaredOld === undefined || declaredNew === undefined || (oldCount >= declaredOld && newCount >= declaredNew);
      if (
        bodyLine.startsWith("@@") ||
        bodyLine.startsWith("diff --git ") ||
        bodyLine.startsWith("Index: ") ||
        (bodyLine.startsWith("--- ") &&
          (lines[index + 1] ?? "").startsWith("+++ ") &&
          (met || (lines[index + 2] ?? "").startsWith("@@"))) ||
        // A binary section's line after a hunk (a non-git patch) ends the hunk, and is drawn muted below.
        bodyLine.startsWith("Binary files ") ||
        bodyLine === "GIT binary patch"
      ) {
        break;
      }
      if (bodyLine.startsWith("\\")) body.push(bodyLine);
      else if (bodyLine.startsWith("+")) {
        body.push(bodyLine);
        newCount++;
      } else if (bodyLine.startsWith("-")) {
        body.push(bodyLine);
        oldCount++;
      } else {
        // Context: a leading space, a blank line, or (tolerated, as the app's parser does) a line with no marker.
        body.push(bodyLine === "" || bodyLine.startsWith(" ") ? bodyLine : " " + bodyLine);
        oldCount++;
        newCount++;
      }
      index++;
    }
    const suffix = context === "" || context.startsWith(" ") ? context : ` ${context}`;
    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${suffix}`, ...body);
    nextOldStart = oldCount > 0 ? oldStart + oldCount : oldStart;
    nextNewStart = newCount > 0 ? newStart + newCount : newStart;
  }
  if (!skippingBinary) output.push(...pending);
  if (hunks === 0) return undefined;
  return output.join("\n") + (hadTrailingNewline && lines.length > 0 ? "\n" : "");
}

export type EditLineCounts = { additions: number; deletions: number };
const editLineCounts = new WeakMap<object, EditLineCounts | null>();

/** An edit's added and removed lines, from the parse its diff view draws; undefined when it has none. Counted once per detail. */
export function countEditLines(detail: ToolCallDetail | undefined): EditLineCounts | undefined {
  if (detail?.type !== "edit") return undefined;
  if (!editLineCounts.has(detail)) {
    const lines = detail.unifiedDiff ? parseUnifiedDiff(detail.unifiedDiff) : buildLineDiff(detail.oldString ?? "", detail.newString ?? "");
    const additions = lines.filter((line) => line.type === "add").length;
    const deletions = lines.filter((line) => line.type === "remove").length;
    editLineCounts.set(detail, additions || deletions ? { additions, deletions } : null);
  }
  return editLineCounts.get(detail) ?? undefined;
}
