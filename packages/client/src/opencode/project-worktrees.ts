export interface WorktreeProject {
  id: string;
  canonical: string;
  vcs?: string;
  sandboxes: readonly string[];
  previousProjectIDs?: readonly string[];
}

export function hasProjectID(
  project: Pick<WorktreeProject, "id" | "previousProjectIDs">,
  id: string,
) {
  return project.id === id || project.previousProjectIDs?.includes(id) === true;
}

export function findProjectByID<T extends Pick<WorktreeProject, "id" | "previousProjectIDs">>(
  projects: readonly T[] | undefined,
  id: string,
) {
  return projects?.find((project) => hasProjectID(project, id));
}

export interface WorktreeRow {
  directory: string;
  strategy?: string;
}

export type ListWorktrees = (
  projectID: string,
  signal: AbortSignal | undefined,
) => Promise<readonly WorktreeRow[]>;

const READ_CONCURRENCY = 6;

export function directoryContains(parent: string, child: string): boolean {
  const root = parent.replace(/[\\/]+$/, "");
  return child === root || child.startsWith(`${root}/`) || child.startsWith(`${root}\\`);
}

interface OwnedWorktrees {
  owner: WorktreeProject;
  directories: string[];
}

async function readOwnedWorktrees(
  owners: readonly WorktreeProject[],
  listWorktrees: ListWorktrees,
  signal: AbortSignal | undefined,
  representative: ReadonlyMap<string, WorktreeProject>,
): Promise<OwnedWorktrees[]> {
  const results: OwnedWorktrees[] = [];
  const queue = [...owners];
  async function worker() {
    for (let owner = queue.shift(); owner; owner = queue.shift()) {
      try {
        const rows = await listWorktrees(owner.id, signal);
        const linked = rows.filter((row) => row.strategy && row.directory !== owner.canonical);
        results.push({
          owner: representative.get(owner.id) ?? owner,
          directories: linked.map((row) => row.directory),
        });
      } catch (error) {
        // An unreadable owner keeps its worktree folders listed, as before; only a
        // cancelled read ends the whole projection.
        if (signal?.aborted) throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: READ_CONCURRENCY }, worker));
  return results;
}

interface WorktreeHome {
  owner: WorktreeProject;
  root: string;
}

function homesOf(owned: readonly OwnedWorktrees[], directory: string): WorktreeHome[] {
  return owned.flatMap(({ owner, directories }) =>
    directories
      .filter((root) => directoryContains(root, directory))
      .map((root) => ({ owner, root })),
  );
}

function foldSameDirectory<T extends WorktreeProject>(
  projects: readonly T[],
  choose: (entries: readonly T[]) => T,
): { catalog: T[]; representative: Map<string, T> } {
  const byDirectory = new Map<string, T[]>();
  for (const project of projects) {
    if (project.id === "global" || !project.canonical) continue;
    const entries = byDirectory.get(project.canonical) ?? [];
    entries.push(project);
    byDirectory.set(project.canonical, entries);
  }
  const representative = new Map<string, T>();
  for (const entries of byDirectory.values()) {
    if (entries.length < 2) continue;
    const preferred = choose(entries);
    const project = Object.assign({}, preferred, {
      previousProjectIDs: entries
        .flatMap((entry) => (entry.id === preferred.id ? [] : [entry.id]))
        .sort(),
      sandboxes: [...new Set(entries.flatMap((entry) => entry.sandboxes))],
    });
    for (const entry of entries) representative.set(entry.id, project);
  }
  return {
    catalog: [...new Set(projects.map((project) => representative.get(project.id) ?? project))],
    representative,
  };
}

/**
 * OpenCode keys a project by directory when it cannot read a linked worktree's Git metadata,
 * for instance after its source repository moved or was removed. Such a project is the
 * worktree folder itself, so list it under the project that recorded the worktree and keep
 * the worktree's folder in the owner's `sandboxes`. Only directory-keyed projects fold, and
 * only when exactly one project recorded the folder: a repository project is never a worktree
 * folder, and a folder two projects recorded has no single source.
 */
export async function foldWorktreeProjects<T extends WorktreeProject>(
  projects: readonly T[],
  listWorktrees: ListWorktrees,
  signal?: AbortSignal,
  chooseSameDirectory?: (entries: readonly T[]) => T,
): Promise<T[]> {
  const { catalog, representative } = chooseSameDirectory
    ? foldSameDirectory(projects, chooseSameDirectory)
    : { catalog: projects, representative: new Map<string, T>() };
  const owned = await readOwnedWorktrees(
    projects.filter((project) => project.id !== "global" && project.vcs),
    listWorktrees,
    signal,
    representative,
  );
  const folded = new Set<string>();
  const roots = new Map<string, Set<string>>();
  for (const project of catalog.filter((entry) => entry.id !== "global" && !entry.vcs)) {
    const homes = homesOf(owned, project.canonical);
    const [first] = homes;
    if (
      !first ||
      first.owner.id === project.id ||
      homes.some((home) => home.owner.id !== first.owner.id)
    )
      continue;
    folded.add(project.id);
    const ownerRoots = roots.get(first.owner.id) ?? new Set<string>();
    for (const home of homes) ownerRoots.add(home.root);
    roots.set(first.owner.id, ownerRoots);
  }
  return catalog
    .filter((project) => !folded.has(project.id))
    .map((project) => {
      const added = roots.get(project.id);
      if (!added) return project;
      return Object.assign({}, project, {
        sandboxes: [...new Set([...project.sandboxes, ...added])],
      });
    });
}

/** The project whose worktree folder most closely contains `directory`, if any. */
export function worktreeOwner<T extends WorktreeProject>(
  projects: readonly T[],
  directory: string,
): T | undefined {
  let best: { project: T; length: number } | undefined;
  for (const project of projects) {
    for (const sandbox of project.sandboxes) {
      if (!directoryContains(sandbox, directory)) continue;
      if (!best || sandbox.length > best.length) best = { project, length: sandbox.length };
    }
  }
  return best?.project;
}
