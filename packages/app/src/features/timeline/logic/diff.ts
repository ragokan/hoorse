// Diff lines of an edit tool call. An edit's two texts are diffed by NSH's DiffView (its counts by DiffView.stats),
// a patch's lines are parsed here.
import { DiffView } from "nsh/base";
import type { ToolCallDetail } from "../../../core/index";
export interface DiffLine {
  type: "add" | "remove" | "context" | "header";
  content: string;
}

function splitIntoLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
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

/** The most rows and characters a diff previews with. */
const PREVIEW_MAX_ROWS = 1_000;
const PREVIEW_MAX_CHARACTERS = 128_000;

/** What a diff box knows before DiffView lays it out: its rows (the first frame's height), characters and accessible name. */
export interface DiffSize {
  rows: number;
  characters: number;
  label: string;
}

/** Parsed lines' size: a "No newline" marker is no row; the label is the lines' texts, trimmed and space-joined. */
export function diffLinesSize(lines: readonly DiffLine[]): DiffSize {
  let rows = 0;
  let characters = 0;
  for (const line of lines) {
    if (!(line.type === "header" && line.content.startsWith("\\"))) rows += 1;
    characters += line.content.length;
  }
  return { rows, characters, label: lines.map((line) => line.content.trim()).join(" ") };
}

/** Past this many changed lines an edit's rows are both texts' lines, so the preview limit keeps such an edit too large to mount. */
const MAX_CHANGED_LINES = 500;

/**
 * Two texts' size, as a unified DiffView showing every line draws them: the old text's lines and the added ones (past
 * MAX_CHANGED_LINES, every line of both texts: a 700-line edit of 261 changes would otherwise mount 962 rows, about
 * 29,000 mount items). The label reads the old text, then the new (each line trimmed, space-joined).
 */
export function diffTextsSize(oldText: string, newText: string, counts: EditLineCounts | undefined): DiffSize {
  const oldLines = splitIntoLines(oldText);
  const newLines = splitIntoLines(newText);
  const read = (lines: string[]) => lines.map((line) => line.trim()).filter(Boolean).join(" ");
  const label = [oldText ? `Before: ${read(oldLines)}.` : "", newText ? `After: ${read(newLines)}.` : ""];
  const added = counts?.additions ?? 0;
  return {
    rows: added + (counts?.deletions ?? 0) > MAX_CHANGED_LINES ? oldLines.length + newLines.length : oldLines.length + added,
    characters: oldText.length + newText.length,
    label: label.filter(Boolean).join(" "),
  };
}

/** Past 1,000 rows or 128,000 characters a diff is not previewed. */
export function isDiffPreviewTooLarge(size: DiffSize): boolean {
  return size.rows > PREVIEW_MAX_ROWS || size.characters > PREVIEW_MAX_CHARACTERS;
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

/**
 * An edit's added and removed lines, as its diff view draws them (a patch's parsed lines, two texts' DiffView.stats);
 * undefined when it has none. Counted once per detail.
 */
export function countEditLines(detail: ToolCallDetail | undefined): EditLineCounts | undefined {
  if (detail?.type !== "edit") return undefined;
  if (!editLineCounts.has(detail)) {
    let additions: number;
    let deletions: number;
    if (detail.unifiedDiff) {
      const lines = parseUnifiedDiff(detail.unifiedDiff);
      additions = lines.filter((line) => line.type === "add").length;
      deletions = lines.filter((line) => line.type === "remove").length;
    } else {
      const stats = DiffView.stats(prepareDiffText(detail.oldString ?? ""), prepareDiffText(detail.newString ?? ""));
      additions = stats.added;
      deletions = stats.deleted;
    }
    editLineCounts.set(detail, additions || deletions ? { additions, deletions } : null);
  }
  return editLineCounts.get(detail) ?? undefined;
}
