// Linked git worktrees inside a scanned folder. A linked worktree's `.git` is a file,
// `gitdir: <main>/.git/worktrees/<name>`; reading it costs no git process. The scan folds each one
// into its main repository instead of listing it as a checkout. Pure parsing and grouping live here;
// `repo-state.ts` reads their git state. The list of a repository's worktrees is read from its
// `.git/worktrees/<id>/{gitdir,HEAD}` files, so it costs no git process either.
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ScannedCheckout } from "./repo-scan.js";

/** The repository a linked worktree belongs to. */
export interface WorktreeMain {
  /** The main working tree's root, or the common git directory when it is not named `.git` (a bare repository). */
  root: string;
  /** The main repository has no working tree of its own. */
  bare: boolean;
}

/** Read a linked worktree's `.git` file; null for a submodule (`.git/modules/…`) or anything unrecognised. */
export function parseWorktreePointer(dir: string, content: string): WorktreeMain | null {
  const match = /^gitdir:[ \t]*(.+?)\s*$/m.exec(content);
  if (!match?.[1]) return null;
  const gitDir = isAbsolute(match[1]) ? resolve(match[1]) : resolve(dir, match[1]);
  const worktrees = dirname(gitDir);
  if (basename(worktrees) !== "worktrees") return null;
  const common = dirname(worktrees);
  if (basename(common) === ".git") return { root: dirname(common), bare: false };
  return { root: common, bare: true };
}

export interface WorktreeGroups {
  /** Linked worktrees by the (canonical) path of the scanned checkout they belong to. */
  inside: Map<string, ScannedCheckout[]>;
  /** Linked worktrees whose main repository is not among the scanned checkouts, by its root. */
  outside: Map<string, { main: WorktreeMain; worktrees: ScannedCheckout[] }>;
}

/** Sort the linked worktrees in `scanned` by main repository. `canonical` maps a checkout's path to its realpath. */
export function groupWorktrees(
  scanned: readonly ScannedCheckout[],
  canonical: (path: string) => string,
): WorktreeGroups {
  const mains = new Map<string, string>();
  for (const entry of scanned) if (!entry.linkedTo) mains.set(canonical(entry.path), entry.path);
  const groups: WorktreeGroups = { inside: new Map(), outside: new Map() };
  for (const entry of scanned) {
    const main = entry.linkedTo;
    if (!main) continue;
    const owner = mains.get(main.root);
    if (owner !== undefined) {
      const list = groups.inside.get(owner);
      if (list) list.push(entry);
      else groups.inside.set(owner, [entry]);
      continue;
    }
    const group = groups.outside.get(main.root);
    if (group) group.worktrees.push(entry);
    else groups.outside.set(main.root, { main, worktrees: [entry] });
  }
  return groups;
}

/** The display name of a main repository root (a bare `repo.git` loses its suffix). */
export function mainName(main: WorktreeMain): string {
  const name = basename(main.root);
  return main.bare && name.endsWith(".git") && name.length > 4 ? name.slice(0, -4) : name;
}

/** A worktree as the repository's own administrative files describe it. */
export interface RawWorktree {
  /** Absolute path of the worktree's working folder. */
  path: string;
  /** The checked-out branch; null while detached. */
  branch: string | null;
  /** When its HEAD last changed (epoch ms), a stand-in for "recently used". */
  touched: number;
  /** The directory holding its `HEAD` and `index`: `.git/worktrees/<id>`, or the main `.git`. */
  gitDir: string;
}

/** Most administrative entries read for one repository. */
const ADMIN_LIMIT = 256;

const BRANCH_REF = /^ref:\s*refs\/heads\/(.+?)\s*$/;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The linked worktrees of the repository whose git directory is `commonDir`, from
 * `<commonDir>/worktrees/*`. One whose folder is gone (git would prune it) is left out.
 */
export async function readLinkedWorktrees(commonDir: string): Promise<RawWorktree[]> {
  const base = join(commonDir, "worktrees");
  let ids: string[];
  try {
    ids = (await readdir(base)).slice(0, ADMIN_LIMIT);
  } catch {
    return [];
  }
  const read = await Promise.all(
    ids.map(async (id): Promise<RawWorktree | null> => {
      try {
        const pointer = (await readFile(join(base, id, "gitdir"), "utf8")).trim();
        if (!pointer) return null;
        const path = dirname(isAbsolute(pointer) ? resolve(pointer) : resolve(base, id, pointer));
        if (!(await exists(path))) return null;
        const head = join(base, id, "HEAD");
        const [text, info] = await Promise.all([readFile(head, "utf8"), stat(head)]);
        return {
          path,
          branch: BRANCH_REF.exec(text.trim())?.[1] ?? null,
          touched: info.mtimeMs,
          gitDir: join(base, id),
        };
      } catch {
        return null;
      }
    }),
  );
  return read.filter((item): item is RawWorktree => item !== null);
}

/** The main working tree of `commonDir` as a worktree, or null for a bare repository or one whose folder is gone. */
export async function readMainWorktree(commonDir: string): Promise<RawWorktree | null> {
  if (basename(commonDir) !== ".git") return null;
  const path = dirname(commonDir);
  try {
    const head = join(commonDir, "HEAD");
    const [text, info] = await Promise.all([readFile(head, "utf8"), stat(head)]);
    return {
      path,
      branch: BRANCH_REF.exec(text.trim())?.[1] ?? null,
      touched: info.mtimeMs,
      gitDir: commonDir,
    };
  } catch {
    return null;
  }
}

/** The git directory a work tree root belongs to: its own `.git`, or the main repository's for a linked worktree. */
export async function commonDirOf(root: string): Promise<string | null> {
  const dotGit = join(root, ".git");
  let info;
  try {
    info = await stat(dotGit);
  } catch {
    return null;
  }
  if (info.isDirectory()) return dotGit;
  let text: string;
  try {
    text = await readFile(dotGit, "utf8");
  } catch {
    return null;
  }
  const main = parseWorktreePointer(root, text);
  if (!main) return null;
  return main.bare ? main.root : join(main.root, ".git");
}
