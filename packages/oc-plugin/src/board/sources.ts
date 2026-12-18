// The Board's sources (§1.8): which project to read and which of "your items" `board.mine` reads. Stored with
// the plugin, so every device sees the same Board for a host, and written with the revision it read.
import { isRecord } from "../shared/record";
import { locked } from "../runtime/locks";
import type { WorkStorage } from "../work/writer";
import type { BoardDeps } from "./deps";
import { boardOwners } from "./env";
import { BoardPolicyError } from "./errors";
import { parseProject } from "./project";
import {
  boardOwnerAllowed,
  DEFAULT_BOARD_SOURCES,
  type BoardSources,
  type BoardSourcesResponse,
  type BoardSourcesSetRequest,
} from "./shared";
import { suggestProject } from "./suggest";

export const SOURCES_KEY = "board/sources/v1";

export type SourcesStorage = Pick<WorkStorage, "get" | "set">;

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
  };
}

/** A project in the one spelling `owner/projects/N`; a refusal for anything else. */
function normalizeProject(value: string | null): string | null {
  if (value === null) return null;
  const parsed = parseProject(value);
  if (!parsed) throw new BoardPolicyError("invalid_input", "That is not a GitHub project");
  return `${parsed.owner}/projects/${parsed.number}`;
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
    };
    await storage.set(SOURCES_KEY, {
      v: next.v,
      rev: next.rev,
      project: next.project,
      mine: { ...next.mine },
    });
  });
  return getSources(deps, storage);
}
