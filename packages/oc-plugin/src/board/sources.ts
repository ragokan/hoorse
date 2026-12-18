// The Board's sources (§1.8): which project to read, which of "your items" My work shows and which
// repositories the Pull requests view reads. Stored with the plugin, so every device sees the same Board for
// a host, and written with the revision it read.
import { isRecord } from "../shared/record";
import { locked } from "../runtime/locks";
import type { WorkStorage } from "../work/writer";
import type { BoardDeps } from "./deps";
import { boardOwners } from "./env";
import { BoardPolicyError } from "./errors";
import { parseProject } from "./project";
import {
  BOARD,
  boardOwnerAllowed,
  DEFAULT_BOARD_SOURCES,
  type BoardRepoSource,
  type BoardSources,
  type BoardSourcesResponse,
  type BoardSourcesSetRequest,
} from "./shared";
import { suggestProject } from "./suggest";

export const SOURCES_KEY = "board/sources/v1";

export type SourcesStorage = Pick<WorkStorage, "get" | "set">;

// GitHub's spelling of an owner and a repository name: "." and ".." are no repository.
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

/** Whether `value` is a repository as `owner/name`. */
export function isRepoName(value: string): boolean {
  return REPO.test(value);
}

function repoSource(value: unknown): BoardRepoSource | null {
  if (!isRecord(value) || typeof value.repo !== "string" || !isRepoName(value.repo)) return null;
  return value.prs === "all" || value.prs === "mine" ? { repo: value.repo, prs: value.prs } : null;
}

/** One entry per repository (any case), the first given, in order. */
function distinct(repos: readonly BoardRepoSource[]): BoardRepoSource[] {
  const seen = new Set<string>();
  return repos.filter((entry) => {
    const key = entry.repo.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Stored repositories: null when none were chosen (an older plugin stored none), damaged entries dropped. */
function readRepos(value: unknown): BoardRepoSource[] | null {
  if (!Array.isArray(value)) return null;
  return distinct(value.flatMap((entry) => repoSource(entry) ?? [])).slice(0, BOARD.maxRepos);
}

/** The stored sources, or the defaults for a missing, old or damaged value. */
export function readSources(value: unknown): BoardSources {
  if (!isRecord(value) || value.v !== 1) return DEFAULT_BOARD_SOURCES;
  const rev = value.rev;
  if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) return DEFAULT_BOARD_SOURCES;
  const project = typeof value.project === "string" ? parseProject(value.project) : null;
  const mine = isRecord(value.mine) ? value.mine : {};
  const on = (flag: unknown) => (typeof flag === "boolean" ? flag : true);
  return {
    v: 1,
    rev,
    project: project ? `${project.owner}/projects/${project.number}` : null,
    mine: { assigned: on(mine.assigned), authored: on(mine.authored), reviews: on(mine.reviews) },
    repos: readRepos(value.repos),
  };
}

/** A project in the one spelling `owner/projects/N`; a refusal for anything else. */
function normalizeProject(value: string | null): string | null {
  if (value === null) return null;
  const parsed = parseProject(value);
  if (!parsed) throw new BoardPolicyError("invalid_input", "That is not a GitHub project");
  return `${parsed.owner}/projects/${parsed.number}`;
}

/** Repositories to save: each `owner/name`, at most maxRepos; a refusal for anything else. */
function normalizeRepos(value: readonly BoardRepoSource[] | null): BoardRepoSource[] | null {
  if (value === null) return null;
  if (value.length > BOARD.maxRepos)
    throw new BoardPolicyError("invalid_input", `At most ${BOARD.maxRepos} repositories`);
  const repos = value.map((entry) => {
    const repo = repoSource(entry);
    if (!repo) throw new BoardPolicyError("invalid_input", "That is not a repository (owner/name)");
    return repo;
  });
  return distinct(repos);
}

/** The sources as stored, without a suggestion. */
export async function storedSources(storage: SourcesStorage): Promise<BoardSources> {
  return readSources(await storage.get(SOURCES_KEY));
}

/**
 * `board.sources.get`: the stored sources, with the suggested project while none is saved (else null) and the
 * owners the Board is limited to when set. A saved project of another owner reads as unset, and stays stored:
 * the suggestion, from the listed owners, shows instead until the owners change.
 */
export async function getSources(
  deps: BoardDeps,
  storage: SourcesStorage,
): Promise<BoardSourcesResponse> {
  const stored = await storedSources(storage);
  const owners = await boardOwners();
  const project = boardOwnerAllowed(owners, stored.project) ? stored.project : null;
  return {
    ...stored,
    project,
    suggested: project === null ? await suggestProject(deps) : null,
    ...(owners ? { owners } : {}),
  };
}

/** `board.sources.set`: refused with `stale_rev` unless `rev` is the revision stored now. */
export async function setSources(
  deps: BoardDeps,
  storage: SourcesStorage,
  input: BoardSourcesSetRequest,
): Promise<BoardSourcesResponse> {
  const project = normalizeProject(input.sources.project);
  const repos = input.sources.repos === undefined ? undefined : normalizeRepos(input.sources.repos);
  const { assigned, authored, reviews } = input.sources.mine;
  await locked(SOURCES_KEY, async () => {
    const current = await storedSources(storage);
    if (current.rev !== input.rev)
      throw new BoardPolicyError("stale_rev", "The Board's sources changed on another device");
    const next: BoardSources = {
      v: 1,
      rev: current.rev + 1,
      project,
      mine: { assigned, authored, reviews },
      // An older app sends no repositories: the stored ones stay.
      repos: repos === undefined ? (current.repos ?? null) : repos,
    };
    await storage.set(SOURCES_KEY, {
      v: next.v,
      rev: next.rev,
      project: next.project,
      mine: { ...next.mine },
      repos: next.repos?.map(({ repo, prs }) => ({ repo, prs })) ?? null,
    });
  });
  return getSources(deps, storage);
}
