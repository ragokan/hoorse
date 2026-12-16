// Hides whitespace-only changes from parsed hunks: a line that only differs in leading/trailing
// whitespace or runs of spaces is not shown as a change (the "Hide whitespace" toggle). The server
// re-runs git diff with --ignore-all-space for the authoritative answer; this is the instant local
// filter for the patch already loaded.
import type { DiffHunk, DiffRow, ParsedDiff } from "./diff";

function squash(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Drops hunks whose rows become identical after whitespace squashing; pairs a deletion and the
 * following addition that squash to the same text instead of showing both. */
export function hideWhitespace(parsed: ParsedDiff): ParsedDiff {
  const hunks: DiffHunk[] = [];
  for (const hunk of parsed.hunks) {
    const rows: DiffRow[] = [];
    let i = 0;
    const input = hunk.rows;
    while (i < input.length) {
      const row = input[i]!;
      if (row.kind === "del") {
        // Collect the deletion run and the addition run after it; identical squashed lines cancel.
        const dels: DiffRow[] = [];
        while (i < input.length && input[i]!.kind === "del") dels.push(input[i++]!);
        const adds: DiffRow[] = [];
        while (i < input.length && input[i]!.kind === "add") adds.push(input[i++]!);
        const remainingAdds = [...adds];
        const remainingDels: DiffRow[] = [];
        for (const del of dels) {
          const match = remainingAdds.findIndex((add) => squash(add.text) === squash(del.text));
          if (match >= 0) remainingAdds.splice(match, 1);
          else remainingDels.push(del);
        }
        rows.push(...remainingDels, ...remainingAdds);
        continue;
      }
      rows.push(row);
      i++;
    }
    if (rows.some((row) => row.kind !== "context" && row.kind !== "note")) hunks.push({ ...hunk, rows });
  }
  return { ...parsed, hunks };
}
