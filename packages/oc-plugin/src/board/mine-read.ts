import type { GhFailure, GhOk } from "../work/gh";
import { errorText, ghOf, graphqlWithProjects } from "./gql";
import { groupMine, repoCount, type MineLists } from "./mine";
import { parseItem, text } from "./parse";
import { readProject } from "./project";
import { mineQuery, type MineAlias } from "./query";
import type { BoardDeps } from "./deps";
import {
  BOARD,
  type BoardItem,
  type BoardMineRequest,
  type BoardMineResponse,
  type BoardSources,
  type MineEntry,
} from "./shared";
import { isRecord } from "../shared/record";

interface MineReading {
  login: string;
  fetched: number;
  entries: MineEntry[];
  repos: number;
  /** GitHub answered with errors for part of it. */
  error?: string;
}

async function loadMine(
  deps: BoardDeps,
  since: number,
  mine: BoardSources["mine"],
): Promise<GhOk<MineReading> | GhFailure> {
  const aliases: MineAlias[] = [];
  const result = await graphqlWithProjects(
    (projects) => {
      const built = mineQuery(since, mine, projects);
      aliases.splice(0, aliases.length, ...built.aliases);
      return { query: built.query };
    },
    { now: deps.now },
  );
  if (!result.ok) return result;
  const { data, errors } = result.value;
  const viewer = data && isRecord(data.viewer) ? data.viewer : null;
  const login = viewer ? text(viewer.login) : null;
  if (!login)
    return {
      ok: false,
      reason: "failed",
      message: errorText(errors) || "GitHub returned no signed-in user",
    };
  const lists: MineLists = {};
  for (const alias of aliases) {
    const search = data?.[alias];
    const found = isRecord(search) && Array.isArray(search.nodes) ? search.nodes : [];
    lists[alias] = found.flatMap((node): BoardItem[] => {
      const item = parseItem(node, login);
      return item ? [item] : [];
    });
  }
  const entries = groupMine(lists);
  const reading: MineReading = { login, fetched: deps.now(), entries, repos: repoCount(entries) };
  const error = errorText(errors);
  if (error) reading.error = error;
  return { ok: true, value: reading };
}

/** A reading kept in plugin storage that still has the shape this plugin reads. */
function isMineReading(value: unknown): value is MineReading {
  return (
    isRecord(value) &&
    typeof value.login === "string" &&
    typeof value.fetched === "number" &&
    Array.isArray(value.entries) &&
    typeof value.repos === "number"
  );
}

export function mineKey(since: number, rev: number): string {
  return `board:mine:${since}:${rev}`;
}

/** `board.mine`: the viewer's items in groups, from the cache for a minute. */
export async function readMine(
  deps: BoardDeps,
  request: BoardMineRequest,
  sources: BoardSources,
  signal?: AbortSignal,
): Promise<BoardMineResponse> {
  const gh = await deps.ghStatus(signal);
  if (gh !== "ok")
    return { gh, login: null, fetched: deps.now(), stale: false, entries: [], repos: 0 };
  // The saved project (not a suggested one) is read behind My work, so the Project view opens with it.
  // The cache keeps that to one read a cache window, and the caller's signal doesn't cut it.
  if (sources.project !== null)
    void readProject(deps, { project: sources.project }).catch(() => undefined);
  const read = await deps.reader.read(
    mineKey(request.since, sources.rev),
    BOARD.cacheMs,
    () => loadMine(deps, request.since, sources.mine),
    { reuse: true, keep: isMineReading },
  );
  if (!read.ok)
    return {
      gh: ghOf(read.failure),
      login: null,
      fetched: deps.now(),
      stale: false,
      entries: [],
      repos: 0,
      error: read.failure.message,
    };
  const { login, fetched, entries, repos } = read.value;
  const error = read.failure?.message ?? read.value.error;
  return {
    gh: "ok",
    login,
    fetched,
    stale: read.stale,
    entries,
    repos,
    ...(error ? { error } : {}),
  };
}
