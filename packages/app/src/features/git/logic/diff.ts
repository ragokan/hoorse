// Parsing one file's unified patch into rows the diff viewer renders (and into split pairs):
// hunks ("@@ -a,b +c,d @@ section") with their context, addition and deletion lines, old/new
// line numbers, and `\ No newline at end of file` markers attached to the line before them.

export type DiffRowKind = "context" | "add" | "del" | "note";

export interface DiffRow {
  kind: DiffRowKind;
  /** Text without the leading +/-/space marker. */
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffHunk {
  /** The @@ header line as Git wrote it. */
  header: string;
  /** Section text after the closing @@ (function context), empty when absent. */
  section: string;
  rows: DiffRow[];
}

export interface ParsedDiff {
  hunks: DiffHunk[];
  /** Lines in the patch that are neither hunk content (diff headers etc.), for diagnostics only. */
  additions: number;
  deletions: number;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parsePatch(patch: string): ParsedDiff {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let additions = 0;
  let deletions = 0;
  for (const raw of patch.split("\n")) {
    if (current === null) {
      const match = HUNK.exec(raw);
      if (!match) continue;
      oldLine = Number(match[1]);
      newLine = Number(match[3]);
      current = { header: raw, section: (match[5] ?? "").trim(), rows: [] };
      hunks.push(current);
      continue;
    }
    const again = HUNK.exec(raw);
    if (again) {
      oldLine = Number(again[1]);
      newLine = Number(again[3]);
      current = { header: raw, section: (again[5] ?? "").trim(), rows: [] };
      hunks.push(current);
      continue;
    }
    if (raw.startsWith("\\")) {
      // "\ No newline at end of file": attach to the preceding line as a note row.
      current.rows.push({ kind: "note", text: "No newline at end of file", oldLine: null, newLine: null });
      continue;
    }
    if (raw.startsWith("diff --git ") || raw.startsWith("--- ") || raw.startsWith("+++ ") || raw.startsWith("index ") || raw.startsWith("new file") || raw.startsWith("deleted file") || raw.startsWith("similarity") || raw.startsWith("rename ") || raw.startsWith("old mode") || raw.startsWith("new mode")) {
      // File headers can only precede a hunk; a stray one ends the current hunk.
      current = null;
      continue;
    }
    const marker = raw[0];
    if (marker === "+") {
      current.rows.push({ kind: "add", text: raw.slice(1), oldLine: null, newLine });
      newLine++;
      additions++;
    } else if (marker === "-") {
      current.rows.push({ kind: "del", text: raw.slice(1), oldLine, newLine: null });
      oldLine++;
      deletions++;
    } else if (marker === " ") {
      current.rows.push({ kind: "context", text: raw.slice(1), oldLine, newLine });
      oldLine++;
      newLine++;
    } else if (raw.length === 0) {
      // An empty context line is sometimes sent without its leading space.
      current.rows.push({ kind: "context", text: "", oldLine, newLine });
      oldLine++;
      newLine++;
    }
    // Anything else inside a hunk is ignored (never expected from git diff --no-color).
  }
  return { hunks, additions, deletions };
}

/** One row of the split (side-by-side) view: an old side and a new side, either may be missing. */
export interface SplitRow {
  kind: "pair";
  old: DiffRow | null;
  new: DiffRow | null;
}

/**
 * Pairs each hunk's deletions with its additions in order (split view): a run of deletions and the
 * additions that follow become rows up to the longer run's length; context rows stand on both sides.
 */
export function splitRows(hunks: readonly DiffHunk[]): { hunk: DiffHunk; rows: SplitRow[] }[] {
  return hunks.map((hunk) => {
    const rows: SplitRow[] = [];
    let index = 0;
    const list = hunk.rows;
    while (index < list.length) {
      const row = list[index]!;
      if (row.kind === "context") {
        rows.push({ kind: "pair", old: row, new: row });
        index++;
        continue;
      }
      if (row.kind === "note") {
        index++;
        continue;
      }
      // Collect the run of deletions, then the immediately following run of additions.
      const dels: DiffRow[] = [];
      while (index < list.length && list[index]!.kind === "del") {
        dels.push(list[index]!);
        index++;
      }
      const adds: DiffRow[] = [];
      while (index < list.length && list[index]!.kind === "add") {
        adds.push(list[index]!);
        index++;
      }
      const count = Math.max(dels.length, adds.length, 1);
      for (let i = 0; i < count; i++) {
        rows.push({ kind: "pair", old: dels[i] ?? null, new: adds[i] ?? null });
      }
    }
    return { hunk, rows };
  });
}

/** A unique key for a diff row (index within the flattened list). */
export type DiffDisplayRow =
  | { kind: "hunk"; key: string; hunk: DiffHunk; hunkIndex: number }
  | { kind: "line"; key: string; row: DiffRow; hunkIndex: number; index: number }
  | { kind: "split"; key: string; old: DiffRow | null; new: DiffRow | null; hunkIndex: number; index: number };

/** The flattened unified list: a hunk header row followed by its lines. */
export function unifiedDisplayRows(parsed: ParsedDiff): DiffDisplayRow[] {
  const rows: DiffDisplayRow[] = [];
  parsed.hunks.forEach((hunk, hunkIndex) => {
    rows.push({ kind: "hunk", key: "hunk:" + hunkIndex, hunk, hunkIndex });
    hunk.rows.forEach((row, index) => {
      rows.push({ kind: "line", key: "line:" + hunkIndex + ":" + index, row, hunkIndex, index });
    });
  });
  return rows;
}

/** The flattened split list: a hunk header row followed by its side-by-side pairs. */
export function splitDisplayRows(parsed: ParsedDiff): DiffDisplayRow[] {
  const rows: DiffDisplayRow[] = [];
  splitRows(parsed.hunks).forEach(({ hunk, rows: pairs }, hunkIndex) => {
    rows.push({ kind: "hunk", key: "hunk:" + hunkIndex, hunk, hunkIndex });
    pairs.forEach((pair, index) => {
      rows.push({ kind: "split", key: "split:" + hunkIndex + ":" + index, old: pair.old, new: pair.new, hunkIndex, index });
    });
  });
  return rows;
}
