import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { PROJECT_DENIED_MS, REF_FIELDS, resetProjectScope } from "../work/graphql";
import {
  boardDeps,
  fakeGhHarness,
  issueNode,
  memoryStorage,
  prNode,
  syntheticProject,
} from "./fixtures";
import { GRAPHQL_URL_ENV } from "./gql";
import { readMine } from "./mine-read";
import { readProject } from "./project";
import {
  itemFields,
  itemQuery,
  mineQuery,
  mineSearches,
  cardsQuery,
  projectQuery,
  shippedFields,
  sinceIso,
  suggestQuery,
} from "./query";
import { BOARD, DEFAULT_BOARD_SOURCES, type BoardSources } from "./shared";

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(() => harness.cleanup());

const ALL = { assigned: true, authored: true, reviews: true };
// 2026-12-17 00:00 at UTC+3.
const MIDNIGHT = Date.UTC(2026, 11, 16, 21, 0, 0);

test("since is ISO 8601 with an offset", () => {
  expect(sinceIso(MIDNIGHT)).toBe("2026-12-16T21:00:00+00:00");
});

test("the viewer and six aliased searches, each with the plan's query", () => {
  const { query, aliases } = mineQuery(MIDNIGHT, ALL);
  expect(aliases).toEqual(["assigned", "authored", "requested", "reviewed", "merged", "done"]);
  expect(query.startsWith("query BoardMine { viewer { login id }")).toBe(true);
  const searches = Object.fromEntries(
    mineSearches(MIDNIGHT, ALL).map((entry) => [entry.alias, entry.query]),
  );
  expect(searches).toEqual({
    assigned: "is:open assignee:@me archived:false sort:updated-desc",
    authored: "is:open is:pr author:@me archived:false sort:updated-desc",
    requested: "is:open is:pr review-requested:@me archived:false sort:updated-desc",
    reviewed: "is:open is:pr reviewed-by:@me -author:@me archived:false sort:updated-desc",
    merged: "is:pr is:merged author:@me merged:>=2026-12-16T21:00:00+00:00",
    done: "is:issue is:closed reason:completed assignee:@me closed:>=2026-12-16T21:00:00+00:00",
  });
  for (const alias of aliases)
    expect(query).toContain(`${alias}: search(type: ISSUE, first: 50, query: `);
});

test("each 'your items' source drops its own searches", () => {
  const without = (mine: BoardSources["mine"]) => mineQuery(MIDNIGHT, mine).aliases;
  expect(without({ ...ALL, assigned: false })).toEqual([
    "authored",
    "requested",
    "reviewed",
    "merged",
  ]);
  expect(without({ ...ALL, authored: false })).toEqual([
    "assigned",
    "requested",
    "reviewed",
    "done",
  ]);
  expect(without({ ...ALL, reviews: false })).toEqual(["assigned", "authored", "merged", "done"]);
  expect(without({ assigned: false, authored: false, reviews: false })).toEqual([]);
  expect(mineQuery(MIDNIGHT, { assigned: false, authored: false, reviews: false }).query).toBe(
    "query BoardMine { viewer { login id } }",
  );
});

test("an item is the Work card's fields plus the Board's; the project fields come and go together", () => {
  const withProjects = itemFields(true);
  // The Work card's own selection is inside, not a copy of it.
  expect(withProjects.startsWith(itemFields(true).slice(0, 40))).toBe(true);
  expect(withProjects).toContain(REF_FIELDS.slice(0, 200));
  for (const field of [
    "statusCheckRollup",
    "reviewDecision",
    "mergeStateStatus",
    "reviewThreads(first: 50)",
    "latestReviews(first: 10)",
    "reviewRequests(first: 5)",
    "closingIssuesReferences(first: 3)",
    "closedByPullRequestsReferences(first: 3, includeClosedPrs: true)",
    "projectItems(first: 5)",
  ])
    expect(withProjects).toContain(field);
  expect(itemFields(false)).not.toContain("projectItems");
  expect(mineQuery(MIDNIGHT, ALL, false).query).not.toContain("projectItems");
});

test("the shipped searches read a lighter item: no checks, threads or closing pull requests", () => {
  const { query } = mineQuery(MIDNIGHT, ALL);
  const shipped = shippedFields(true);
  expect(shipped).not.toContain("statusCheckRollup");
  expect(shipped).not.toContain("reviewThreads");
  expect(shipped).not.toContain("closedByPullRequestsReferences");
  expect(shipped).toContain("closingIssuesReferences");
  const merged = query.slice(query.indexOf("merged: search"));
  expect(merged).not.toContain("reviewThreads");
  expect(
    query.slice(query.indexOf("assigned: search"), query.indexOf("authored: search")),
  ).toContain("reviewThreads");
});

test("the item query asks for the body, a bounded thread, project places and a pull request's checks", () => {
  const query = itemQuery(true);
  expect(query).toContain("issueOrPullRequest(number: $number)");
  expect(query).toContain("viewerSubscription");
  expect(query).toContain("thread: comments(last: 30)");
  // The item's own `comments { totalCount }` takes no arguments: the thread is an alias, or GitHub refuses the query.
  expect(query).toContain("comments { totalCount }");
  expect(query).toContain('field(name: "Status")');
  expect(query).toContain("changedFiles");
  expect(query).toContain("detailsUrl");
  expect(itemQuery(false)).not.toContain("viewerCanUpdate }");
  expect(itemQuery(false)).not.toContain("projectItems");
});

test("a project page is a hundred ids by cursor; the cards come by id and leave out what GitHub is slow to compute", () => {
  const page = projectQuery();
  expect(page).toContain("items(first: 100, after: $cursor)");
  expect(page).toContain('fieldValueByName(name: "Status")');
  // A page names no content: that is what made a page take ten seconds.
  expect(page).not.toContain("content");
  const cards = cardsQuery(["PVTI_1", "PVTI_2"]);
  expect(cards).toContain('nodes(ids: ["PVTI_1", "PVTI_2"])');
  expect(cards).toContain("... on ProjectV2Item");
  expect(cards).toContain("... on DraftIssue");
  expect(cards).toContain("checkRunCountsByState");
  for (const slow of [
    "mergeStateStatus",
    "mergeable",
    "reviewThreads",
    "contexts(first: 100)",
    "latestReviews",
  ])
    for (const query of [page, cards]) expect(query).not.toContain(slow);
  expect(suggestQuery()).toContain("is:open assignee:@me");
  expect(suggestQuery()).toContain("number repository { nameWithOwner }");
});

const mine = {
  assigned: [issueNode({ number: 1, assignees: ["octo"] })],
  authored: [
    prNode({ number: 2, author: "octo", checks: [{ name: "ci", conclusion: "FAILURE" }] }),
  ],
  requested: [prNode({ number: 3, author: "sam" })],
};

test("board.mine is one gh call; its answer is the groups, the login and the repository count", async () => {
  const gh = await harness.install({ login: "octo", mine });
  const deps = boardDeps();
  const answer = await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(gh.ops()).toEqual(["BoardMine"]);
  expect(answer).toMatchObject({ gh: "ok", login: "octo", stale: false, repos: 1 });
  expect(answer.entries.map((entry) => [entry.item.number, entry.group, entry.reason])).toEqual([
    [3, "needs", "review-requested"],
    [2, "needs", "checks-failing"],
    [1, "needs", "assigned"],
  ]);
  expect(gh.calls()[0]!.query).toContain("merged:>=2026-12-16T21:00:00+00:00");
});

test("a second read inside the minute costs no gh call; another day's midnight or sources revision does", async () => {
  const gh = await harness.install({ mine });
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t });
  await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  t += 30_000;
  await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(gh.ops()).toEqual(["BoardMine"]);
  await readMine(deps, { since: MIDNIGHT + 86_400_000 }, DEFAULT_BOARD_SOURCES);
  await readMine(deps, { since: MIDNIGHT }, { ...DEFAULT_BOARD_SOURCES, rev: 1 });
  expect(gh.ops()).toEqual(["BoardMine", "BoardMine", "BoardMine"]);
  t += 56_000;
  await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(gh.ops()).toHaveLength(4);
});

test("two readers waiting on one read share it: concurrent calls cost one gh call", async () => {
  const gh = await harness.install({ mine, delayMs: 0 });
  const deps = boardDeps();
  const [a, b] = await Promise.all([
    readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES),
    readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES),
  ]);
  expect(gh.ops()).toEqual(["BoardMine"]);
  expect(a.entries).toEqual(b.entries);
});

test("a failed refresh answers with the previous groups, stale, and isn't retried for 15 seconds", async () => {
  const gh = await harness.install({ mine });
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t });
  const first = await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  gh.set({ mine, down: true });
  t += 56_000;
  const second = await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(second.stale).toBe(true);
  expect(second.error).toContain("502");
  expect(second.entries).toEqual(first.entries);
  expect(second.fetched).toBe(first.fetched);
  expect(gh.ops()).toHaveLength(2);
  t += 5_000;
  await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(gh.ops()).toHaveLength(2);
  gh.set({ mine });
  t += 11_000;
  const recovered = await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(recovered.stale).toBe(false);
  expect(recovered.error).toBeUndefined();
});

test("a failure with nothing to fall back on is an answer with the error, not an exception", async () => {
  await harness.install({ down: true });
  const answer = await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(answer).toMatchObject({ gh: "ok", login: null, entries: [], repos: 0, stale: false });
  expect(answer.error).toContain("502");
});

test("gh missing or signed out answers its status and runs nothing", async () => {
  const gh = await harness.install({ mine });
  for (const status of ["missing", "signed-out"] as const) {
    const answer = await readMine(
      boardDeps({ ghStatus: async () => status }),
      { since: MIDNIGHT },
      DEFAULT_BOARD_SOURCES,
    );
    expect(answer).toMatchObject({ gh: status, login: null, entries: [], repos: 0 });
  }
  expect(gh.ops()).toEqual([]);
});

test("a token without read:project reads again without the project fields, then remembers", async () => {
  const gh = await harness.install({ login: "octo", mine, scopeMissing: true });
  const deps = boardDeps();
  const answer = await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(answer.entries).toHaveLength(3);
  expect(answer.error).toBeUndefined();
  expect(gh.ops()).toEqual(["BoardMine", "BoardMine"]);
  const [first, second] = gh.calls();
  expect(first!.query).toContain("projectItems(");
  expect(second!.query).not.toContain("projectItems(");
  // The next read, past the cache, goes straight to the query without them.
  deps.reader.forget("board:");
  await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(gh.ops()).toEqual(["BoardMine", "BoardMine", "BoardMine"]);
  expect(gh.calls()[2]!.query).not.toContain("projectItems(");
  expect(PROJECT_DENIED_MS).toBe(600_000);
});

test("My work past its minute answers at once and reads again behind the answer", async () => {
  const gh = await harness.install({ mine });
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t, reuse: { reuseMs: BOARD.pollMs } });
  const first = await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  t += BOARD.pollMs;
  const second = await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(second).toMatchObject({ stale: false, fetched: first.fetched });
  for (let tries = 0; tries < 200 && gh.ops().length < 2; tries++) await Bun.sleep(10);
  expect(gh.ops()).toEqual(["BoardMine", "BoardMine"]);
});

test("after a restart My work answers its kept groups, stale, for the same day and sources only", async () => {
  const gh = await harness.install({ mine });
  const storage = memoryStorage();
  let t = 1_000_000;
  const first = await readMine(
    boardDeps({ now: () => t, keep: storage }),
    { since: MIDNIGHT },
    DEFAULT_BOARD_SOURCES,
  );
  await Bun.sleep(0);
  t += 600_000;
  const restarted = boardDeps({ now: () => t, keep: storage });
  const kept = await readMine(restarted, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(kept).toMatchObject({ stale: true, fetched: first.fetched });
  expect(kept.entries).toEqual(first.entries);
  // Other sources are another reading: it waits for GitHub.
  const other = await readMine(
    boardDeps({ now: () => t, keep: storage }),
    { since: MIDNIGHT },
    { ...DEFAULT_BOARD_SOURCES, rev: 1 },
  );
  expect(other).toMatchObject({ stale: false, fetched: t });
  for (let tries = 0; tries < 200 && gh.ops().length < 3; tries++) await Bun.sleep(10);
  expect(gh.ops()).toEqual(["BoardMine", "BoardMine", "BoardMine"]);
});

const SAVED = "acme-co/projects/1";

test("reading My work reads the saved project behind it, once a cache window; a suggested one isn't read", async () => {
  const gh = await harness.install({
    mine,
    login: "octo",
    projects: { [SAVED]: syntheticProject(3) },
  });
  let t = 1_000_000;
  const deps = boardDeps({ now: () => t, reuse: { reuseMs: BOARD.pollMs } });
  await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  await Bun.sleep(50);
  expect(gh.ops()).toEqual(["BoardMine"]);
  const saved = { ...DEFAULT_BOARD_SOURCES, project: SAVED };
  await readMine(deps, { since: MIDNIGHT }, saved);
  for (let tries = 0; tries < 200 && !gh.ops().includes("BoardCards"); tries++) await Bun.sleep(10);
  expect(gh.ops()).toEqual(["BoardMine", "BoardProject", "BoardCards"]);
  t += 30_000;
  await readMine(deps, { since: MIDNIGHT }, saved);
  await Bun.sleep(50);
  expect(gh.ops()).toHaveLength(3);
});

// ---- GraphQL over HTTP with gh's token ----

const AURORA = { login: "octo", mine, projects: { [SAVED]: syntheticProject(238) } };

test("the Board's GraphQL goes to GitHub over HTTP with gh's token, read once for the process", async () => {
  const gh = await harness.install(AURORA);
  const project = await readProject(boardDeps(), { project: SAVED });
  expect(project).toMatchObject({ gh: "ok", total: 238 });
  await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(gh.calls().map((call) => call.via)).toEqual(Array(14).fill("http"));
  expect(gh.tokenReads()).toBe(1);
});

test("a token GitHub refuses is read again once; refused again, the read says gh is signed out, without the token", async () => {
  const gh = await harness.install(AURORA);
  await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  // The token changed (gh auth refresh): the old one is refused, the new one read and used.
  gh.set({ ...AURORA, token: "gho_refreshed" });
  expect(await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES)).toMatchObject({
    gh: "ok",
  });
  expect(gh.tokenReads()).toBe(2);
  // gh prints a token GitHub refuses (revoked): one more read, then signed out.
  gh.set({ ...AURORA, token: "gho_server", printedToken: "gho_revoked" });
  const out = await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(out).toMatchObject({ gh: "signed-out", entries: [] });
  expect(out.error).not.toContain("gho_");
  expect(gh.tokenReads()).toBe(3);
  expect(gh.calls().every((call) => call.via === "http")).toBe(true);
});

test("GitHub unreachable over HTTP, or GH_HOST naming another host: gh carries the call", async () => {
  const gh = await harness.install(AURORA);
  process.env[GRAPHQL_URL_ENV] = "http://127.0.0.1:9/graphql";
  expect(await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES)).toMatchObject({
    gh: "ok",
  });
  expect(gh.calls().map((call) => call.via)).toEqual(["gh"]);
  process.env[GRAPHQL_URL_ENV] = gh.env[GRAPHQL_URL_ENV];
  const saved = process.env.GH_HOST;
  process.env.GH_HOST = "ghe.example.com";
  try {
    await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  } finally {
    if (saved === undefined) delete process.env.GH_HOST;
    else process.env.GH_HOST = saved;
  }
  expect(gh.calls().map((call) => call.via)).toEqual(["gh", "gh"]);
});
