// Pull requests view model: rows and cells by stage, the filter and its counts, the overflow and the notes.
//   nsh test src/features/board/pulls/model.test.ts
import { expect, test } from "nsh/test";
import type { BoardItem, BoardPipelinePull, BoardPullRepo, BoardPullsResponse, BoardReview, PullStage } from "@hoorse/protocol/board";
import {
  cellPulls,
  filterCounts,
  firstStage,
  moreLabel,
  pipelineRows,
  pullNote,
  pullsSubtitle,
  repoMeta,
  STAGE_COLUMNS,
  stageCounts,
  stageList,
} from "./model";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const DAY = 86_400_000;

function pull(number: number, stage: PullStage, over: Partial<BoardItem> = {}, extra: Partial<BoardPipelinePull> = {}): BoardPipelinePull {
  const repo = over.repo ?? "northwind/api";
  return {
    item: {
      ref: `${repo}#${number}`,
      kind: "pr",
      number,
      repo,
      title: `Pull ${number}`,
      url: `https://github.com/${repo}/pull/${number}`,
      state: stage === "draft" ? "draft" : "open",
      author: "sam",
      assignees: [],
      labels: [],
      comments: 0,
      updated: NOW - 60_000,
      ...over,
    },
    stage,
    requestedFromYou: false,
    reviews: [],
    ...extra,
  };
}

function repo(name: string, pulls: BoardPipelinePull[], over: Partial<BoardPullRepo> = {}): BoardPullRepo {
  return { repo: name, prs: "all", open: pulls.length, mine: 0, truncated: false, pulls, ...over };
}

function response(repos: BoardPullRepo[]): BoardPullsResponse {
  return { gh: "ok", login: "octo", fetched: NOW, stale: false, derived: false, repos };
}

const review = (author: string, state: BoardReview["state"], submitted: number): BoardReview => ({ author, bot: false, state, submitted });

test("the columns run Draft, Checks failing, Needs review, Changes requested, Approved", () => {
  expect(STAGE_COLUMNS.map((column) => column.name)).toEqual(["Draft", "Checks failing", "Needs review", "Changes requested", "Approved"]);
  expect(STAGE_COLUMNS.map((column) => column.short)).toEqual(["Draft", "Failing", "Review", "Changes", "Approved"]);
});

test("a row puts each pull in its stage's cell in the read's order; the meta says the scope", () => {
  const answer = response([
    repo("northwind/api", [pull(702, "approved"), pull(683, "changes"), pull(690, "draft"), pull(691, "review"), pull(692, "review")]),
    repo("aurora/web", [pull(12, "failing", { repo: "aurora/web", author: "octo" })], { prs: "mine", open: 4 }),
    repo("harbor/docs", [], { open: 0 }),
  ]);
  const rows = pipelineRows(answer, "everyone");
  expect(rows[0]!.cells.review.map((entry) => entry.item.number)).toEqual([691, 692]);
  expect(rows[0]).toMatchObject({ owner: "northwind", name: "api", initial: "A", meta: "northwind · 5 open", empty: false });
  expect(rows[1]!.meta).toBe("aurora · your 4");
  expect(rows[2]!.empty).toBe(true);
  expect(stageCounts(rows)).toEqual({ draft: 1, failing: 1, review: 2, changes: 1, approved: 1 });
  expect(pullsSubtitle(answer.repos.length)).toBe("Open pull requests · 3 repositories");
  expect(pullsSubtitle(response([repo("a/b", [])]).repos.length)).toBe("Open pull requests · 1 repository");
});

test("Mine keeps your pull requests; Review requested those asked of you; the counts cover every repository", () => {
  const answer = response([
    repo("northwind/api", [
      pull(1, "review", { author: "Octo" }),
      pull(2, "review", {}, { requestedFromYou: true }),
      pull(3, "approved"),
    ]),
    repo("aurora/web", [pull(4, "failing", { author: "octo", repo: "aurora/web" })]),
  ]);
  expect(filterCounts(answer)).toEqual({ everyone: 4, mine: 2, requested: 1 });
  const mine = pipelineRows(answer, "mine");
  expect(mine.map((row) => STAGE_COLUMNS.flatMap((column) => row.cells[column.stage].map((entry) => entry.item.number)))).toEqual([[1], [4]]);
  const requested = pipelineRows(answer, "requested");
  expect(requested[0]!.cells.review.map((entry) => entry.item.number)).toEqual([2]);
  // A filter that empties a repository leaves its row, not the "No open pull requests" line.
  expect(requested[1]!.empty).toBe(false);
});

test("a repository that failed is no empty one: its error shows instead", () => {
  const [row] = pipelineRows(response([repo("northwind/gone", [], { open: 0, error: "Not found or no access" })]), "everyone");
  expect(row!.empty).toBe(false);
  expect(row!.repo.error).toBe("Not found or no access");
});

test("a cell shows three, then the others' numbers; expanded it shows them all", () => {
  const pulls = [687, 698, 693, 658, 694, 557].map((number) => pull(number, "review"));
  const folded = cellPulls(pulls, false);
  expect(folded.shown.map((entry) => entry.item.number)).toEqual([687, 698, 693]);
  expect(moreLabel(folded.folded)).toBe("+ #658 #694 #557");
  expect(cellPulls(pulls, true)).toEqual({ shown: pulls, folded: [] });
  expect(cellPulls(pulls.slice(0, 3), false).folded).toEqual([]);
});

test("the note line per stage", () => {
  expect(pullNote(pull(1, "failing", { checks: { passed: 10, total: 15, state: "fail", failing: 1 } }), NOW)).toEqual({ text: "1 failed · 4 running", tone: "danger" });
  expect(pullNote(pull(1, "failing", { checks: { passed: 13, total: 15, state: "fail", failing: 2 } }), NOW)).toEqual({ text: "2 failed", tone: "danger" });
  const reviews = [review("mira", "changes", NOW - 3 * DAY), review("sam", "changes", NOW - DAY), review("ada", "approved", NOW)];
  expect(pullNote(pull(1, "changes", {}, { reviews }), NOW)?.text).toBe("Changes requested by sam");
  expect(pullNote(pull(1, "changes"), NOW)?.text).toBe("Changes requested");
  expect(pullNote(pull(1, "approved", {}, { reviews }), NOW)).toEqual({ text: "Approved by ada", tone: null });
  expect(pullNote(pull(1, "review", { unresolved: 3 }), NOW)?.text).toBe("3 unresolved threads");
  expect(pullNote(pull(1, "review", { unresolved: 1 }), NOW)?.text).toBe("1 unresolved thread");
  expect(pullNote(pull(1, "review", { updated: NOW - 3 * DAY - 1 }), NOW)?.text).toBe("3d without a review");
  // Under a day old, or reviewed already: nothing to say.
  expect(pullNote(pull(1, "review", { updated: NOW - DAY + 1 }), NOW)).toBeNull();
  expect(pullNote(pull(1, "review", { updated: NOW - 3 * DAY }, { reviews: [review("ada", "commented", NOW)] }), NOW)).toBeNull();
  expect(pullNote(pull(1, "draft"), NOW)).toBeNull();
});

test("the phone's list for a stage: a header per repository that has any, then its cards; it starts on the first stage with any", () => {
  const rows = pipelineRows(
    response([
      repo("northwind/api", [pull(1, "review"), pull(2, "approved"), pull(3, "review")]),
      repo("aurora/web", [pull(4, "approved", { repo: "aurora/web" })]),
    ]),
    "everyone",
  );
  expect(stageList(rows, "review").map((entry) => (entry.kind === "repo" ? `${entry.row.name} ${entry.count}` : entry.pull.item.number))).toEqual(["api 2", 1, 3]);
  expect(stageList(rows, "approved").map((entry) => (entry.kind === "repo" ? entry.row.name : entry.pull.item.number))).toEqual(["api", 2, "web", 4]);
  expect(firstStage(stageCounts(rows))).toBe("review");
  expect(firstStage({ draft: 0, failing: 0, review: 0, changes: 0, approved: 0 })).toBe("review");
  expect(firstStage({ draft: 0, failing: 2, review: 1, changes: 0, approved: 0 })).toBe("failing");
});

test("repoMeta reads a repository as the Sources sheet and the grid name it", () => {
  expect(repoMeta({ repo: "northwind/api", prs: "all", open: 13 })).toBe("northwind · 13 open");
  expect(repoMeta({ repo: "aurora/web", prs: "mine", open: 4 })).toBe("aurora · your 4");
});
