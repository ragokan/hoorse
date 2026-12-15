// What a CI unit's code reaches beyond the paths it lists (scripts/ci-local.ts keys units by both).

import * as fs from "node:fs";
import { dirname, join, relative } from "node:path";

/** Relative paths in string literals: imports, `new URL()`, `resolve()`. */
const REF = /["'`](\.{1,2}\/[^"'`\s$]*)["'`]/g;
/** Type-only imports and exports, which no runtime loads. */
const TYPES = /^\s*(?:import|export) type [^;]*?from\s*["'][^"']+["']/gm;
const REFS = new Map<string, string[]>();

/**
 * The tracked files outside the seeds that they reach in the checkout, transitively. Packages by
 * name are not followed: a job lists the packages it imports. A computed path is not followed
 * either: list what it reads among the job's paths. `refs` memoizes each file's references.
 */
export function reach(
  tree: string,
  tracked: ReadonlySet<string>,
  seeds: readonly string[],
  refs = REFS,
) {
  const seen = new Set<string>();
  const root = fs.existsSync(tree) ? fs.realpathSync(tree) : tree;
  // The tracked file a reference resolves to on disk, the way Bun resolves it.
  const found = (file: string, ref: string) => {
    try {
      const path = relative(root, Bun.resolveSync(ref, join(root, dirname(file))));
      return tracked.has(path) ? [path] : [];
    } catch {
      return [];
    }
  };
  const visit = (file: string) => {
    // Code, and Bun's configuration: its preloads load before every test.
    if (seen.has(file) || !seen.add(file) || !/\.[cm]?[jt]sx?$|(^|\/)bunfig\.toml$/.test(file))
      return;
    const at = join(tree, file);
    if (!refs.has(at)) {
      const text = fs.existsSync(at) ? fs.readFileSync(at, "utf8").replaceAll(TYPES, "") : "";
      refs.set(
        at,
        [...text.matchAll(REF)].flatMap(([, ref]) => found(file, ref!)),
      );
    }
    refs.get(at)!.forEach(visit);
  };
  seeds.forEach(visit);
  for (const seed of seeds) seen.delete(seed);
  return seen;
}
