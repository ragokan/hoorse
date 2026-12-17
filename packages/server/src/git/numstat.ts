export interface Numstat {
  additions: number;
  deletions: number;
  binary: boolean;
}

/** Parses `git diff --numstat -z` (renames as "add\tdel\t\0old\0new\0", binary as "-\t-"). */
export function parseNumstat(stdout: string): Map<string, Numstat> {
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
