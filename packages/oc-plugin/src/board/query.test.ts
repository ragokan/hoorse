import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearWorkCache } from "../work/cache";
import { ghStatus } from "../work/gh";
import { PROJECT_DENIED_MS, REF_FIELDS, resetProjectScope } from "../work/graphql";
import {
  boardDeps,
  fakeGhHarness,
  issueNode,
  memoryStorage,
  prNode,
  syntheticProject,
} from "./fixtures";
import { resetBoardEnv } from "./env";
import { fileTokenStatus, GRAPHQL_URL_ENV } from "./gql";
import { readMine } from "./mine-read";
import { readProject } from "./project";
import { boardSettings, cleanupBoardSettings } from "./settings-fixture";
import {
  cardFields,
  itemFields,
  itemQuery,
  mineQuery,
  mineSearches,
  cardsQuery,
  pullCardFields,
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
afterEach(async () => {
  await cleanupBoardSettings();
  await harness.cleanup();
});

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

test("with owners set the six My work searches each end in a user: qualifier per owner; unset they are v1's", () => {
  const v1 = mineSearches(MIDNIGHT, ALL);
  expect(mineSearches(MIDNIGHT, ALL, undefined)).toEqual(v1);
  expect(mineSearches(MIDNIGHT, ALL, [])).toEqual(v1);
  const one = mineSearches(MIDNIGHT, ALL, ["northwind"]);
  expect(one.map((entry) => entry.alias)).toEqual(v1.map((entry) => entry.alias));
  for (const [index, entry] of one.entries())
    expect(entry.query).toBe(v1[index]!.query + " user:northwind");
  for (const entry of mineSearches(MIDNIGHT, ALL, ["northwind", "harbor"]))
    expect(entry.query.endsWith(" user:northwind user:harbor")).toBe(true);
  // The qualifier reaches the query text, and unset adds nothing.
  expect(mineQuery(MIDNIGHT, ALL, true, ["northwind"]).query).toContain(
    'merged:>=2026-12-16T21:00:00+00:00 user:northwind"',
  );
  expect(mineQuery(MIDNIGHT, ALL).query).not.toContain("user:");
});

test("the suggestion's two searches take the owners' qualifiers too", () => {
  const v1 = suggestQuery();
  expect(suggestQuery(undefined)).toBe(v1);
  expect(v1).not.toContain("user:");
  const limited = suggestQuery(["northwind"]);
  expect(limited).toContain(
    'query: "is:open assignee:@me archived:false sort:updated-desc user:northwind"',
  );
  expect(limited).toContain(
    'query: "is:open is:pr author:@me archived:false sort:updated-desc user:northwind"',
  );
  expect(suggestQuery(["northwind", "harbor"])).toContain(
    'sort:updated-desc user:northwind user:harbor"',
  );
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

test("a pipeline pull request is a card plus its review requests, latest reviews and threads, and nothing slow", () => {
  const pull = pullCardFields();
  for (const field of [
    "__typename",
    "title url state isDraft merged reviewDecision",
    "checkRunCountsByState",
    "repository { nameWithOwner }",
    "reviewRequests(first: 5)",
    "latestReviews(first: 5) { nodes { author { login __typename } state submittedAt } }",
    "reviewThreads(first: 50) { nodes { isResolved } }",
  ])
    expect(pull).toContain(field);
  for (const slow of ["mergeStateStatus", "mergeable", "contexts(first: 100)", "projectItems"])
    expect(pull).not.toContain(slow);
  // A pipeline reads pull requests only: it names no issue fragment, and the card composes the same part.
  expect(pull).not.toContain("... on Issue");
  const card = /\.\.\. on PullRequest \{ (.*) \}$/.exec(cardFields())?.[1] ?? "";
  expect(card.length).toBeGreaterThan(0);
  expect(pull).toContain(card);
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

// ---- the user's own token, from the file the plugin options name ----

const FILE_TOKEN = "ghp_fake_board_token";
const sha = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

/** A distinct read each time: another midnight is another cache key, so every one reaches GitHub. */
let day = 0;
const read = () =>
  readMine(boardDeps(), { since: MIDNIGHT + ++day * 86_400_000 }, DEFAULT_BOARD_SOURCES);

test("the file's token carries every Board call over HTTP, and gh auth token never runs", async () => {
  const gh = await harness.install({ ...AURORA, token: FILE_TOKEN, printedToken: "gho_not_this" });
  const { logged } = await boardSettings("BOARD_TOKEN=" + FILE_TOKEN + "\n");
  expect(await readProject(boardDeps(), { project: SAVED })).toMatchObject({
    gh: "ok",
    total: 238,
  });
  expect(await read()).toMatchObject({ gh: "ok", login: "octo" });
  expect(gh.calls().map((call) => call.via)).toEqual(Array(14).fill("http"));
  expect(gh.tokenReads()).toBe(0);
  expect(gh.refusals()).toBe(0);
  expect(logged).toEqual([{ code: "board.token_source", source: "file" }]);
});

test("while the file's token is in use gh's status is ok without asking gh, and gh needn't be signed in", async () => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("opencode-improved.work.gh-status.v1")];
  const gh = await harness.install({ ...AURORA, token: FILE_TOKEN }, { auth: "signed-out" });
  const { configure } = await boardSettings("BOARD_TOKEN=" + FILE_TOKEN + "\n");
  const checks: string[] = [];
  const status = fileTokenStatus(async () => {
    checks.push("asked");
    return "signed-out";
  });
  expect(await status()).toBe("ok");
  expect(checks).toEqual([]);
  const deps = boardDeps({ ghStatus: fileTokenStatus(ghStatus) });
  expect(await readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES)).toMatchObject({
    gh: "ok",
    login: "octo",
  });
  expect(gh.ops()).toEqual(["BoardMine"]);
  // Without a file token, or for another host's, gh's own status decides.
  resetBoardEnv();
  expect(await status()).toBe("signed-out");
  configure();
  process.env.GH_HOST = "ghe.example.com";
  try {
    expect(await status()).toBe("signed-out");
  } finally {
    delete process.env.GH_HOST;
  }
  expect(checks).toEqual(["asked", "asked"]);
});

test("a token GitHub refuses falls back to gh's token once, and isn't tried again until the file changes", async () => {
  const gh = await harness.install(AURORA);
  const { file, clock, logged } = await boardSettings("BOARD_TOKEN=ghp_fake_stale_token\n");
  expect(await read()).toMatchObject({ gh: "ok", login: "octo" });
  expect(gh.refusals()).toBe(1);
  expect(gh.tokenReads()).toBe(1);
  expect(logged).toEqual([
    { code: "board.token_rejected" },
    { code: "board.token_source", source: "gh" },
  ]);
  // The next reads go to gh's token without asking GitHub about the file's again.
  expect(await read()).toMatchObject({ gh: "ok" });
  expect(gh.refusals()).toBe(1);
  // The file now holds a token GitHub accepts; a minute on, it is read and used.
  gh.set({ ...AURORA, token: FILE_TOKEN, printedToken: "gho_not_this" });
  await writeFile(file, "BOARD_TOKEN=" + FILE_TOKEN + "\n");
  clock.t += 61_000;
  expect(await read()).toMatchObject({ gh: "ok", login: "octo" });
  expect(gh.refusals()).toBe(1);
  expect(gh.tokenReads()).toBe(1);
  expect(logged.at(-1)).toEqual({ code: "board.token_source", source: "file" });
});

test("a file token and gh's token both refused: signed out, with neither token in the answer", async () => {
  const gh = await harness.install({ ...AURORA, token: "gho_server", printedToken: "gho_revoked" });
  await boardSettings("BOARD_TOKEN=" + FILE_TOKEN + "\n");
  const out = await read();
  expect(out).toMatchObject({ gh: "signed-out", entries: [] });
  expect(JSON.stringify(out)).not.toContain(FILE_TOKEN);
  expect(JSON.stringify(out)).not.toContain("gho_revoked");
  expect(gh.refusals()).toBe(3);
});

test("GitHub unreachable over HTTP: gh carries the call with the file's token for that child only", async () => {
  const gh = await harness.install({ ...AURORA, token: FILE_TOKEN });
  await boardSettings("BOARD_TOKEN=" + FILE_TOKEN + "\n");
  const keep = process.env.GH_TOKEN;
  delete process.env.GH_TOKEN;
  process.env[GRAPHQL_URL_ENV] = "http://127.0.0.1:9/graphql";
  try {
    expect(await read()).toMatchObject({ gh: "ok", login: "octo" });
    expect(process.env.GH_TOKEN).toBeUndefined();
  } finally {
    if (keep !== undefined) process.env.GH_TOKEN = keep;
  }
  expect(gh.calls().map((call) => [call.via, call.tokenHash])).toEqual([["gh", sha(FILE_TOKEN)]]);
  expect(gh.tokenReads()).toBe(0);
  // gh isn't installed either: a failed read, not a gh that is missing.
  process.env.PATH = join(tmpdir(), "board-token-no-gh");
  const lost = await read();
  expect(lost).toMatchObject({ gh: "ok", entries: [] });
  expect(lost.error).toBeString();
  expect(JSON.stringify(lost)).not.toContain(FILE_TOKEN);
});

test("GH_HOST naming another host skips the file's token", async () => {
  const gh = await harness.install({ ...AURORA, token: FILE_TOKEN });
  await boardSettings("BOARD_TOKEN=" + FILE_TOKEN + "\n");
  const keep = process.env.GH_TOKEN;
  delete process.env.GH_TOKEN;
  process.env.GH_HOST = "ghe.example.com";
  try {
    await read();
  } finally {
    delete process.env.GH_HOST;
    if (keep !== undefined) process.env.GH_TOKEN = keep;
  }
  expect(gh.calls().map((call) => [call.via, call.tokenHash])).toEqual([["gh", undefined]]);
  expect(gh.refusals()).toBe(0);
});

test("a missing file, a missing key or invalid options read with gh's token and say nothing", async () => {
  const gh = await harness.install(AURORA);
  const cases: [string | null, Record<string, unknown>][] = [
    [null, {}],
    ["OTHER=1\n", {}],
    ["BOARD_TOKEN=" + FILE_TOKEN + "\n", { boardTokenKey: "not a key" }],
    ["BOARD_TOKEN=" + FILE_TOKEN + "\n", { boardEnvFile: "relative/.env" }],
  ];
  for (const [content, options] of cases) {
    resetBoardEnv();
    const { logged } = await boardSettings(content, options);
    expect(await read()).toMatchObject({ gh: "ok", login: "octo" });
    expect(logged.map((entry) => entry.code)).not.toContain("board.token_rejected");
  }
  expect(gh.refusals()).toBe(0);
  expect(gh.calls().every((call) => call.via === "http")).toBe(true);
  // No options at all, as on a host that never set them.
  resetBoardEnv();
  expect(await read()).toMatchObject({ gh: "ok" });
});

test("the token is in no log line, answer, error or stored reading", async () => {
  const gh = await harness.install({ ...AURORA, token: FILE_TOKEN });
  const { logged } = await boardSettings("BOARD_TOKEN=" + FILE_TOKEN + "\n");
  const storage = memoryStorage();
  const seen: unknown[] = [];
  seen.push(
    await readMine(boardDeps({ keep: storage }), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES),
  );
  seen.push(await readProject(boardDeps({ keep: storage }), { project: SAVED }));
  // A GitHub that fails, and one that echoes the token it was sent back in its error.
  gh.set({ ...AURORA, token: FILE_TOKEN, down: true });
  seen.push(await read());
  const echo = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      Response.json({ message: "bad " + request.headers.get("authorization") }, { status: 500 }),
  });
  try {
    process.env[GRAPHQL_URL_ENV] = new URL("/graphql", echo.url).href;
    const echoed = await read();
    expect(echoed.error).toContain("HTTP 500");
    seen.push(echoed);
  } finally {
    await echo.stop(true);
  }
  await Bun.sleep(0);
  const everything = JSON.stringify([seen, logged, [...storage.values]]);
  expect(everything).not.toContain(FILE_TOKEN);
  expect(everything).toContain("octo");
  expect(Object.values(process.env)).not.toContain(FILE_TOKEN);
});
