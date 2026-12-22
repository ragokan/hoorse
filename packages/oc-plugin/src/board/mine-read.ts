import type { GhFailure, GhOk } from "../work/gh";
import { boardOwners, ownersKeyPart } from "./env";
import { completeBoardChecks, errorText, ghOf, graphqlWithProjects } from "./gql";
import { groupMine, repoCount, type MineLists } from "./mine";
import { parseItem, text } from "./parse";
import { readProject } from "./project";
import { mineQuery, type MineAlias } from "./query";
import type { BoardDeps } from "./deps";
import {
  BOARD,
  boardOwnerAllowed,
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
  owners: readonly string[] | undefined,
): Promise<GhOk<MineReading> | GhFailure> {
  const aliases: MineAlias[] = [];
  const result = await graphqlWithProjects(
    (projects) => {
      const built = mineQuery(since, mine, projects, owners);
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
  await completeBoardChecks(data);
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

/** The reading's key: the day, the sources and, when set, the owners it was read under. */
export function mineKey(since: number, rev: number, owners?: readonly string[]): string {
  return `board:mine:${since}:${rev}${ownersKeyPart(owners)}`;
}

/** The `since` of a key `mineKey` made: the day a kept reading was asked for. */
export function parseMineKey(key: string): number | undefined {
  const match = /^board:mine:(\d+):/.exec(key);
  return match ? Number(match[1]) : undefined;
}

/**
 * The background refresh's read of My work: now, whatever is cached, joining a read already running, and not
 * an ask. It doesn't read the saved project behind it: the refresh reads that slot on its own.
 */
export async function refreshMine(deps: BoardDeps, since: number, sources: BoardSources) {
  const owners = await boardOwners();
  return deps.reader.read(
    mineKey(since, sources.rev, owners),
    BOARD.cacheMs,
    () => loadMine(deps, since, sources.mine, owners),
    { keep: isMineReading, fresh: true },
  );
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
  const owners = await boardOwners();
  // The saved project (not a suggested one) is read behind My work, so the Project view opens with it, unless
  // it is another owner's: that reads as unset. The cache keeps that to one read a cache window, and the
  // caller's signal doesn't cut it.
  if (sources.project !== null && boardOwnerAllowed(owners, sources.project))
    void readProject(deps, { project: sources.project }).catch(() => undefined);
  const read = await deps.reader.read(
    mineKey(request.since, sources.rev, owners),
    BOARD.cacheMs,
    () => loadMine(deps, request.since, sources.mine, owners),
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
