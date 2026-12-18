import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { resetProjectScope } from "../work/graphql";
import {
  boardDeps,
  boardItem,
  fakeGhHarness,
  issueNode,
  memoryStorage,
  prNode,
  projectEntry,
  STATUS_OPTIONS,
} from "./fixtures";
import { readProject } from "./project";
import { pullStage, pullsQuery, readPulls } from "./pulls";
import {
  BOARD,
  DEFAULT_BOARD_SOURCES,
  type BoardRepoSource,
  type BoardSources,
  type PullStage,
} from "./shared";
import { SOURCES_KEY } from "./sources";

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(() => harness.cleanup());

const saved = (
  repos: BoardRepoSource[] | null,
  over: Partial<BoardSources> = {},
): BoardSources => ({
  ...DEFAULT_BOARD_SOURCES,
  rev: 1,
  repos,
  ...over,
});
const all = (repo: string): BoardRepoSource => ({ repo, prs: "all" });
const mineOnly = (repo: string): BoardRepoSource => ({ repo, prs: "mine" });
const pullsCalls = (gh: { calls(): { op: string; query: string }[] }) =>
  gh.calls().filter((call) => call.op === "BoardPulls");
const aliases = (query: string) => [...query.matchAll(/\br\d+: /g)].length;

// ---- the stage ----

test("a pull request's stage: draft, then changes requested, then failing checks, then approved, else review", () => {
  const failing = { passed: 3, total: 5, state: "fail" as const, failing: 1 };
  const passing = { passed: 5, total: 5, state: "pass" as const };
  const pr = (over: Parameters<typeof boardItem>[0]) => boardItem({ kind: "pr", ...over });
  const table: [Parameters<typeof boardItem>[0], PullStage][] = [
    [{ state: "draft", review: "changes", checks: failing }, "draft"],
    [{ state: "draft" }, "draft"],
    // #683 in the mockup: changes requested and lint failing.
    [{ review: "changes", checks: failing }, "changes"],
    [{ review: "approved", checks: failing }, "failing"],
    [{ review: "required", checks: failing }, "failing"],
    [{ review: "approved", checks: passing }, "approved"],
    [{ review: "approved" }, "approved"],
    [{ review: "required", checks: passing }, "review"],
    [{ review: "none" }, "review"],
    [{ checks: { passed: 1, total: 3, state: "pending" } }, "review"],
  ];
  for (const [over, stage] of table) expect([over, pullStage(pr(over))]).toEqual([over, stage]);
});

// ---- the queries ----

test("an all repository reads its open pull requests by update; a mine one searches your open ones", () => {
  const query = pullsQuery([all("northwind/api"), mineOnly("aurora/web")], []);
  expect(query).toStartWith("query BoardPulls { viewer { login } ");
  expect(query).toContain(
    'r0: repository(owner: "northwind", name: "api") { pullRequests(states: OPEN, first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { __typename title url',
  );
  expect(query).toContain(
    'r1: search(type: ISSUE, first: 50, query: "repo:aurora/web is:pr is:open author:@me sort:updated-desc") { issueCount nodes { ... on PullRequest { __typename title url',
  );
  expect(query).toContain("latestReviews(first: 5)");
  expect(query).toContain("reviewThreads(first: 50)");
  // Owners narrow a search; a repository read names its owner already.
  expect(pullsQuery([mineOnly("aurora/web")], ["aurora", "harbor"])).toContain(
    'query: "repo:aurora/web is:pr is:open author:@me sort:updated-desc user:aurora user:harbor"',
  );
});

// ---- the read ----

const PULLS = {
  "northwind/api": [
    prNode({ number: 702, repo: "northwind/api", author: "octo", reviewDecision: "APPROVED" }),
    prNode({
      number: 683,
      repo: "northwind/api",
      author: "mira",
      reviewDecision: "CHANGES_REQUESTED",
      checks: [{ name: "lint", conclusion: "FAILURE" }, { name: "test" }],
      latestReviews: [{ login: "sam", state: "CHANGES_REQUESTED", at: "2026-12-03T00:00:00Z" }],
    }),
    prNode({ number: 690, repo: "northwind/api", author: "sam", draft: true }),
    prNode({
      number: 691,
      repo: "northwind/api",
      author: "sam",
      requested: [{ login: "octo" }],
      threads: [false, true, false],
    }),
    prNode({ number: 600, repo: "northwind/api", author: "octo", state: "MERGED" }),
  ],
  "aurora/web": [
    prNode({
      number: 12,
      repo: "aurora/web",
      author: "octo",
      checks: [{ name: "ci", conclusion: "FAILURE" }],
    }),
    prNode({ number: 13, repo: "aurora/web", author: "mira" }),
  ],
};

test("each repository answers its pulls with their stage, its open count and how many are yours", async () => {
  await harness.install({ pulls: PULLS });
  const answer = await readPulls(
    boardDeps(),
    saved([all("northwind/api"), mineOnly("aurora/web")]),
  );
  expect(answer).toMatchObject({ gh: "ok", login: "octo", stale: false, derived: false });
  expect(answer.error).toBeUndefined();
  const [api, web] = answer.repos;
  expect(api).toMatchObject({
    repo: "northwind/api",
    prs: "all",
    open: 4,
    mine: 1,
    truncated: false,
  });
  expect(api!.pulls.map((pull) => [pull.item.number, pull.stage])).toEqual([
    [702, "approved"],
    [683, "changes"],
    [690, "draft"],
    [691, "review"],
  ]);
  expect(api!.pulls[1]!.item.checks).toMatchObject({ failing: 1, total: 2 });
  expect(api!.pulls[3]).toMatchObject({ requestedFromYou: true, item: { unresolved: 2 } });
  expect(api!.pulls[1]).toMatchObject({
    requestedFromYou: false,
    reviews: [{ author: "sam", state: "changes", bot: false }],
  });
  // A mine repository holds only your pull requests: its count is GitHub's, of yours.
  expect(web).toMatchObject({
    repo: "aurora/web",
    prs: "mine",
    open: 1,
    mine: 1,
    truncated: false,
  });
  expect(web!.pulls.map((pull) => [pull.item.number, pull.stage])).toEqual([[12, "failing"]]);
});

test("a review asked of a team named like you isn't asked of you; reviews come newest last, at most five", async () => {
  const reviews = ["a", "b", "c", "d", "e"].map((login, index) => ({
    login,
    state: "COMMENTED",
    at: new Date(Date.UTC(2026, 11, 9 - index)).toISOString(),
  }));
  await harness.install({
    pulls: {
      "northwind/api": [
        prNode({
          number: 1,
          repo: "northwind/api",
          author: "sam",
          requested: [{ slug: "octo", combinedSlug: "northwind/octo" }],
          latestReviews: reviews,
        }),
      ],
    },
  });
  const [pull] = (await readPulls(boardDeps(), saved([all("northwind/api")]))).repos[0]!.pulls;
  expect(pull!.requestedFromYou).toBe(false);
  expect(pull!.reviews.map((review) => review.author)).toEqual(["e", "d", "c", "b", "a"]);
});

test("more open pull requests than a read holds is truncated, with GitHub's count", async () => {
  const many = Array.from({ length: BOARD.pullsFirst + 4 }, (_, index) =>
    prNode({ number: index + 1, repo: "northwind/api", author: "sam" }),
  );
  await harness.install({ pulls: { "northwind/api": many } });
  const [repo] = (await readPulls(boardDeps(), saved([all("northwind/api")]))).repos;
  expect(repo).toMatchObject({ open: BOARD.pullsFirst + 4, truncated: true });
  expect(repo!.pulls).toHaveLength(BOARD.pullsFirst);
});

test("repositories are read three to a call, the calls side by side, the answer in the saved order", async () => {
  const names = Array.from({ length: 7 }, (_, index) => `northwind/r${index}`);
  const gh = await harness.install({
    pulls: Object.fromEntries(
      names.map((name, index) => [name, [prNode({ number: index + 1, repo: name })]]),
    ),
  });
  const answer = await readPulls(boardDeps(), saved(names.map(all)));
  expect(
    pullsCalls(gh)
      .map((call) => aliases(call.query))
      .toSorted(),
  ).toEqual([1, 3, 3]);
  expect(answer.repos.map((repo) => [repo.repo, repo.open])).toEqual(
    names.map((name) => [name, 1]),
  );
});

test("one repository that fails fills only its own error; the others answer", async () => {
  const gh = await harness.install({
    pulls: { ...PULLS, "harbor/docs": [prNode({ number: 5, repo: "harbor/docs" })] },
    pullsDownFor: ["harbor/docs"],
  });
  const repos = [
    all("northwind/api"),
    all("northwind/gone"),
    mineOnly("aurora/web"),
    all("harbor/docs"),
  ];
  const answer = await readPulls(boardDeps(), saved(repos));
  expect(answer.error).toBeUndefined();
  expect(answer.stale).toBe(false);
  expect(answer.repos.map((repo) => [repo.repo, repo.error ?? null, repo.pulls.length])).toEqual([
    ["northwind/api", null, 4],
    ["northwind/gone", "Not found or no access", 0],
    ["aurora/web", null, 1],
    ["harbor/docs", "HTTP 502: Bad Gateway", 0],
  ]);
  expect(pullsCalls(gh)).toHaveLength(2);
});

test("every call failing is the read's error, not an exception; gh signed out reads nothing", async () => {
  await harness.install({ pulls: PULLS, down: true });
  const down = await readPulls(boardDeps(), saved([all("northwind/api")]));
  expect(down).toMatchObject({ gh: "ok", repos: [], stale: false, derived: false });
  expect(down.error).toContain("502");
  const gh = await harness.install({ pulls: PULLS });
  const out = await readPulls(
    boardDeps({ ghStatus: async () => "signed-out" }),
    saved([all("northwind/api")]),
  );
  expect(out).toMatchObject({ gh: "signed-out", repos: [], login: null });
  expect(gh.calls()).toEqual([]);
});

test("a second read inside the minute costs no call; changed repositories read again", async () => {
  const gh = await harness.install({ pulls: PULLS });
  const deps = boardDeps();
  await readPulls(deps, saved([all("northwind/api")]));
  await readPulls(deps, saved([all("northwind/api")], { rev: 7 }));
  expect(pullsCalls(gh)).toHaveLength(1);
  await readPulls(deps, saved([mineOnly("northwind/api")]));
  expect(pullsCalls(gh)).toHaveLength(2);
});

// ---- derived repositories ----

const PROJECT = "northwind/projects/1";
function project(repos: Record<string, number>) {
  let id = 0;
  const items = Object.entries(repos).flatMap(([repo, count]) =>
    Array.from({ length: count }, () => {
      id++;
      return projectEntry({
        id: `PVTI_${id}`,
        option: "opt_triage",
        content: issueNode({ number: id, repo }),
      });
    }),
  );
  return { [PROJECT]: { id: "PVT_1", title: "Northwind", options: STATUS_OPTIONS, items } };
}

test("with no repositories saved: the project's top three by items, then your pull requests' others; nothing stored", async () => {
  const gh = await harness.install({
    projects: project({
      "northwind/api": 5,
      "northwind/web": 3,
      "aurora/web": 4,
      "northwind/docs": 1,
    }),
    pulls: {
      ...PULLS,
      "northwind/docs": [prNode({ number: 9, repo: "northwind/docs", author: "octo" })],
      "harbor/cli": [
        prNode({ number: 1, repo: "harbor/cli", author: "octo" }),
        prNode({ number: 2, repo: "harbor/cli", author: "octo" }),
      ],
      "northwind/web": [],
    },
  });
  const keep = memoryStorage();
  const deps = boardDeps({ keep });
  await readProject(deps, { project: PROJECT });
  const sources = saved(null, { project: PROJECT });
  const answer = await readPulls(deps, sources);
  expect(answer.derived).toBe(true);
  expect(answer.repos.map((repo) => [repo.repo, repo.prs])).toEqual([
    ["northwind/api", "all"],
    ["aurora/web", "all"],
    ["northwind/web", "all"],
    // Your open pull requests' repositories, most first; aurora/web and northwind/api are listed already.
    ["harbor/cli", "mine"],
    ["northwind/docs", "mine"],
  ]);
  expect(answer.repos.find((repo) => repo.repo === "northwind/web")).toMatchObject({
    open: 0,
    pulls: [],
  });
  expect(gh.ops().filter((op) => op === "BoardPullRepos")).toHaveLength(1);
  expect(sources.repos).toBeNull();
  expect(keep.writes).not.toContain(SOURCES_KEY);
});

test("derived repositories stop at maxRepos, and with no project reading only your pull requests' count", async () => {
  const pulls = Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => [
      `northwind/r${index}`,
      [prNode({ number: index + 1, repo: `northwind/r${index}`, author: "octo" })],
    ]),
  );
  const gh = await harness.install({ projects: project({ "aurora/web": 2 }), pulls });
  const answer = await readPulls(boardDeps(), saved(null, { project: PROJECT }));
  // The project was never read here: it isn't read for this.
  expect(gh.ops()).not.toContain("BoardProject");
  expect(answer.repos).toHaveLength(BOARD.maxRepos);
  expect(answer.repos.every((repo) => repo.prs === "mine")).toBe(true);
});

test("after a restart the pipeline answers its kept reading at once, stale, and reads behind it", async () => {
  const gh = await harness.install({ pulls: PULLS });
  const keep = memoryStorage();
  const first = await readPulls(boardDeps({ keep }), saved([all("northwind/api")]));
  clearWorkCache();
  const restarted = boardDeps({ keep });
  const before = pullsCalls(gh).length;
  const again = await readPulls(restarted, saved([all("northwind/api")]));
  expect(again.stale).toBe(true);
  expect(again.repos).toEqual(first.repos);
  expect(again.fetched).toBe(first.fetched);
  // The read behind the answer lands, and the next answer is fresh.
  for (let i = 0; i < 50 && pullsCalls(gh).length === before; i++) await Bun.sleep(20);
  expect(pullsCalls(gh).length).toBe(before + 1);
});

// ---- owners (PLAN-v2 §1.19) ----

test("with owners set: a saved repository outside them isn't read, derived ones keep only theirs, the search carries them", async () => {
  const gh = await harness.install({
    projects: project({ "harbor/cli": 6, "northwind/api": 2 }),
    pulls: {
      ...PULLS,
      "harbor/cli": [prNode({ number: 1, repo: "harbor/cli", author: "octo" })],
    },
  });
  const deps = boardDeps();
  const answer = await readPulls(deps, saved([all("harbor/cli"), all("northwind/api")]), {
    owners: ["Northwind"],
  });
  expect(answer.repos.map((repo) => [repo.repo, repo.error ?? null])).toEqual([
    ["harbor/cli", "Not in the Board's owners"],
    ["northwind/api", null],
  ]);
  expect(pullsCalls(gh).some((call) => call.query.includes("harbor"))).toBe(false);

  await readProject(deps, { project: PROJECT });
  const derived = await readPulls(deps, saved(null, { project: PROJECT }), {
    owners: ["northwind"],
  });
  expect(derived.repos.map((repo) => repo.repo)).toEqual(["northwind/api"]);
  const search = gh.calls().find((call) => call.op === "BoardPullRepos")!;
  expect(search.query).toContain("is:open is:pr author:@me archived:false user:northwind");
});
