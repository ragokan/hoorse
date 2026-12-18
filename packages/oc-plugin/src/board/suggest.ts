// The project to read when none is saved: the one the viewer's own open items (assigned or authored)
// are on most often. Never a fixed organisation: it is read from the items themselves.
import type { GhFailure, GhOk } from "../work/gh";
import { isRecord } from "../shared/record";
import { boardOwners, ownersKeyPart } from "./env";
import { errorText, graphqlWithProjects } from "./gql";
import { projectKeys, text } from "./parse";
import { suggestQuery } from "./query";
import { boardOwnerAllowed } from "./shared";
import type { BoardDeps } from "./deps";

export interface ProjectUse {
  /** The projects (`owner/projects/N`) the item is on. */
  projects: readonly string[];
  /** Epoch ms of the item's last update. */
  updated: number;
}

/** Code-unit order, so the pick is the same on every host. */
function compareKeys(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * The project with the most items; a tie goes to the one with the newest item (what the viewer is
 * working on now), then to the name, so the answer never depends on the order GitHub listed them in.
 * Null when no item is on a project. With `owners` only the projects of a listed owner count.
 */
export function pickProject(
  uses: readonly ProjectUse[],
  owners?: readonly string[],
): string | null {
  const tally = new Map<string, { name: string; count: number; newest: number }>();
  for (const use of uses) {
    for (const name of new Set(use.projects)) {
      if (!boardOwnerAllowed(owners, name)) continue;
      const key = name.toLowerCase();
      const entry = tally.get(key) ?? { name, count: 0, newest: 0 };
      entry.count++;
      entry.newest = Math.max(entry.newest, use.updated);
      tally.set(key, entry);
    }
  }
  const ranked = [...tally.entries()].sort(
    ([aKey, a], [bKey, b]) => b.count - a.count || b.newest - a.newest || compareKeys(aKey, bKey),
  );
  return ranked[0]?.[1].name ?? null;
}

/** How long a suggestion is kept: the projects someone works on change rarely. */
export const SUGGEST_CACHE_MS = 5 * 60_000;

async function loadSuggestion(
  deps: BoardDeps,
  owners: readonly string[] | undefined,
): Promise<GhOk<string | null> | GhFailure> {
  const result = await graphqlWithProjects(
    // The project fields are the point of this read: without the scope there is nothing to suggest.
    (projects) => ({
      query: projects ? suggestQuery(owners) : "query BoardSuggest { viewer { login } }",
    }),
    { now: deps.now },
  );
  if (!result.ok) return result;
  const { data, errors } = result.value;
  if (!data || !isRecord(data.viewer))
    return { ok: false, reason: "failed", message: errorText(errors) || "GitHub returned nothing" };
  const seen = new Set<string>();
  const uses: ProjectUse[] = [];
  for (const alias of ["assigned", "authored"]) {
    const search = data[alias];
    const found = isRecord(search) && Array.isArray(search.nodes) ? search.nodes : [];
    for (const node of found) {
      if (!isRecord(node)) continue;
      const repo = isRecord(node.repository) ? text(node.repository.nameWithOwner) : null;
      const ref =
        repo && typeof node.number === "number" ? `${repo}#${node.number}`.toLowerCase() : null;
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      const updated = typeof node.updatedAt === "string" ? Date.parse(node.updatedAt) : 0;
      uses.push({ projects: projectKeys(node), updated: Number.isNaN(updated) ? 0 : updated });
    }
  }
  return { ok: true, value: pickProject(uses, owners) };
}

/** The suggested project, or null when there is none or it could not be read. */
export async function suggestProject(deps: BoardDeps): Promise<string | null> {
  const owners = await boardOwners();
  const read = await deps.reader.read<string | null>(
    "board:suggest" + ownersKeyPart(owners),
    SUGGEST_CACHE_MS,
    () => loadSuggestion(deps, owners),
  );
  return read.ok ? read.value : null;
}
