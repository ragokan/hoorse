// Pure Pull requests view rules (PLAN-v2 §1.6): the stage columns, the Everyone/Mine/Review requested filter,
// each repository's row and cells, the overflow, and the one note line under a mini-card.
// Contract: packages/oc-plugin/src/board/shared.ts (BoardPullsResponse).
import type { BoardPipelinePull, BoardPullRepo, BoardPullsResponse, PullStage } from "@hoorse/protocol/board";
import type { ColorToken } from "../../../ui/text";

export interface StageColumn {
  stage: PullStage;
  /** The grid's column header. */
  name: string;
  /** The phone's chip. */
  short: string;
  /** The header's dot; null draws the clock (waiting on reviewers). Colour means status only. */
  tone: ColorToken | null;
}

/** The grid's columns, left to right: how far each pull request is from merging. */
export const STAGE_COLUMNS: readonly StageColumn[] = [
  { stage: "draft", name: "Draft", short: "Draft", tone: "foreground-muted" },
  { stage: "failing", name: "Checks failing", short: "Failing", tone: "status-dot-danger" },
  { stage: "review", name: "Needs review", short: "Review", tone: null },
  { stage: "changes", name: "Changes requested", short: "Changes", tone: "status-dot-warning" },
  { stage: "approved", name: "Approved", short: "Approved", tone: "status-dot-success" },
];

export type PullsFilter = "everyone" | "mine" | "requested";

const same = (a: string | undefined, b: string | null) => a !== undefined && b !== null && a.toLowerCase() === b.toLowerCase();

/** Mine: you wrote it. Review requested: a review is asked of you by name. */
export function pullPasses(pull: BoardPipelinePull, filter: PullsFilter, login: string | null): boolean {
  if (filter === "mine") return same(pull.item.author, login);
  if (filter === "requested") return pull.requestedFromYou;
  return true;
}

/** The counts each filter would show, over every repository read. */
export function filterCounts(response: BoardPullsResponse): Record<PullsFilter, number> {
  const counts = { everyone: 0, mine: 0, requested: 0 };
  for (const repo of response.repos)
    for (const pull of repo.pulls) {
      counts.everyone++;
      if (pullPasses(pull, "mine", response.login)) counts.mine++;
      if (pull.requestedFromYou) counts.requested++;
    }
  return counts;
}

export interface PipelineRow {
  repo: BoardPullRepo;
  owner: string;
  name: string;
  /** The neutral initial square's letter (PLAN-v2 §1.16 #11). */
  initial: string;
  /** "northwind · 13 open", or "northwind · your 4" for a repository read for your pull requests only. */
  meta: string;
  /** The filtered pulls by stage, each in the read's order (newest update first). */
  cells: Record<PullStage, BoardPipelinePull[]>;
  /** GitHub has no open pull request in scope: one muted line across the stages. */
  empty: boolean;
}

const emptyCells = (): Record<PullStage, BoardPipelinePull[]> => ({
  draft: [],
  failing: [],
  review: [],
  changes: [],
  approved: [],
});

/** "owner · 13 open" or "owner · your 4". */
export function repoMeta(repo: Pick<BoardPullRepo, "repo" | "prs" | "open">): string {
  const owner = repo.repo.slice(0, repo.repo.indexOf("/"));
  return repo.prs === "mine" ? `${owner} · your ${repo.open}` : `${owner} · ${repo.open} open`;
}

/** One row per repository, in the answer's order, with its pulls under the filter in their stage's cell. */
export function pipelineRows(response: BoardPullsResponse, filter: PullsFilter): PipelineRow[] {
  return response.repos.map((repo) => {
    const slash = repo.repo.indexOf("/");
    const name = repo.repo.slice(slash + 1);
    const cells = emptyCells();
    for (const pull of repo.pulls) if (pullPasses(pull, filter, response.login)) cells[pull.stage].push(pull);
    return {
      repo,
      owner: repo.repo.slice(0, slash),
      name,
      initial: (name.charAt(0) || "?").toUpperCase(),
      meta: repoMeta(repo),
      cells,
      empty: repo.error === undefined && repo.open === 0,
    };
  });
}

/** Each stage's count over the rows: the column headers and the phone's chips. */
export function stageCounts(rows: readonly PipelineRow[]): Record<PullStage, number> {
  const counts = { draft: 0, failing: 0, review: 0, changes: 0, approved: 0 };
  for (const row of rows) for (const column of STAGE_COLUMNS) counts[column.stage] += row.cells[column.stage].length;
  return counts;
}

/** A cell shows this many mini-cards before "+ #658 #694 #557". */
export const CELL_SHOWN = 3;

/** The cell's mini-cards and, folded, the numbers behind "+ #…"; an expanded cell shows them all. */
export function cellPulls(
  pulls: readonly BoardPipelinePull[],
  expanded: boolean,
): { shown: BoardPipelinePull[]; folded: number[] } {
  if (expanded || pulls.length <= CELL_SHOWN) return { shown: [...pulls], folded: [] };
  return { shown: pulls.slice(0, CELL_SHOWN), folded: pulls.slice(CELL_SHOWN).map((pull) => pull.item.number) };
}

/** "+ #658 #694 #557". */
export function moreLabel(folded: readonly number[]): string {
  return `+ ${folded.map((number) => `#${number}`).join(" ")}`;
}

/** A cell's key for its expanded state: the repository and the stage. */
export function cellKey(repo: string, stage: PullStage): string {
  return `${repo.toLowerCase()}|${stage}`;
}

const DAY_MS = 86_400_000;

/** The newest review of `state`, by anyone. */
function latest(pull: BoardPipelinePull, state: "approved" | "changes") {
  let found: BoardPipelinePull["reviews"][number] | undefined;
  for (const review of pull.reviews) if (review.state === state && (!found || review.submitted >= found.submitted)) found = review;
  return found;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export interface PullNote {
  text: string;
  /** Only a failing note is coloured (red). */
  tone: "danger" | null;
}

/**
 * The note under a mini-card, by stage: failing "2 failed · 4 running" (red); changes "Changes requested by sam";
 * review "3 unresolved threads", or, with no review and no update for a day, "3d without a review"; approved
 * "Approved by mira". Null when there is nothing to say.
 */
export function pullNote(pull: BoardPipelinePull, now: number): PullNote | null {
  const { item } = pull;
  switch (pull.stage) {
    case "failing": {
      const checks = item.checks;
      const failed = checks?.failing ?? (checks?.state === "fail" ? 1 : 0);
      const running = checks ? Math.max(0, checks.total - checks.passed - failed) : 0;
      return { text: running > 0 ? `${failed} failed · ${running} running` : `${failed} failed`, tone: "danger" };
    }
    case "changes": {
      const by = latest(pull, "changes");
      return { text: by ? `Changes requested by ${by.author}` : "Changes requested", tone: null };
    }
    case "approved": {
      const by = latest(pull, "approved");
      return { text: by ? `Approved by ${by.author}` : "Approved", tone: null };
    }
    case "review": {
      if ((item.unresolved ?? 0) > 0) return { text: plural(item.unresolved!, "unresolved thread", "unresolved threads"), tone: null };
      const days = Math.floor((now - item.updated) / DAY_MS);
      return pull.reviews.length === 0 && days >= 1 ? { text: `${days}d without a review`, tone: null } : null;
    }
    case "draft":
      return null;
  }
}

/** The header's second line: "Open pull requests · 3 repositories". */
export function pullsSubtitle(count: number): string {
  return count === 0 ? "Open pull requests" : `Open pull requests · ${plural(count, "repository", "repositories")}`;
}

export type StageListEntry = { kind: "repo"; row: PipelineRow; count: number } | { kind: "pull"; repo: string; pull: BoardPipelinePull };

/** The phone's one list for a stage: a header row per repository that has any, then its mini-cards. */
export function stageList(rows: readonly PipelineRow[], stage: PullStage): StageListEntry[] {
  const list: StageListEntry[] = [];
  for (const row of rows) {
    const pulls = row.cells[stage];
    if (pulls.length === 0) continue;
    list.push({ kind: "repo", row, count: pulls.length });
    for (const pull of pulls) list.push({ kind: "pull", repo: row.repo.repo, pull });
  }
  return list;
}

/** The phone's chip to start on: the first stage that holds anything, else Needs review. */
export function firstStage(counts: Record<PullStage, number>): PullStage {
  return STAGE_COLUMNS.find((column) => counts[column.stage] > 0)?.stage ?? "review";
}
