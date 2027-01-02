import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeGh } from "./fake-gh";
import { clearWorkCache, createWorkCache } from "./cache";
import {
  buildWorkQuery,
  linkCacheKey,
  mapMerge,
  isProjectScopeError,
  mapReview,
  parseRepoResponse,
  PROJECT_DENIED_MS,
  PROJECT_FIELDS,
  queryRepository,
  readLiveState,
  resetProjectScope,
  summarizeChecks,
  withBases,
  type LinkReading,
} from "./graphql";
import { LINK_CACHE_MS } from "./shared";

let dir: string;
const savedPath = process.env.PATH;
const statusKey = Symbol.for("opencode-improved.work.gh-status.v1");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "work-graphql-"));
  clearWorkCache();
  resetProjectScope();
  delete (globalThis as Record<symbol, unknown>)[statusKey];
});

afterEach(async () => {
  process.env.PATH = savedPath;
  clearWorkCache();
  await rm(dir, { recursive: true, force: true });
});

/** A recorded `repository(owner:, name:)` answer, with the aliases the query builder emits. */
function recorded(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      repository: {
        nameWithOwner: "Acme/Widget",
        r0: {
          __typename: "PullRequest",
          title: "Add the card",
          url: "https://github.com/Acme/Widget/pull/680",
          state: "OPEN",
          isDraft: false,
          merged: false,
          reviewDecision: "REVIEW_REQUIRED",
          mergeStateStatus: "BLOCKED",
          mergeable: "MERGEABLE",
          baseRefName: "feat/common-kinds",
          headRefName: "feat/link-details",
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  __typename: "CheckRun",
                  name: "lint",
                  status: "COMPLETED",
                  conclusion: "SUCCESS",
                },
                {
                  __typename: "CheckRun",
                  name: "unit",
                  status: "COMPLETED",
                  conclusion: "FAILURE",
                },
                {
                  __typename: "CheckRun",
                  name: "e2e",
                  status: "COMPLETED",
                  conclusion: "TIMED_OUT",
                },
                { __typename: "CheckRun", name: "fmt", status: "IN_PROGRESS", conclusion: null },
                { __typename: "StatusContext", context: "deploy", state: "SUCCESS" },
              ],
            },
          },
        },
        r1: {
          __typename: "Issue",
          title: "Better Auth reads",
          url: "https://github.com/Acme/Widget/issues/675",
          state: "OPEN",
        },
        r2: {
          __typename: "PullRequest",
          title: "Merged one",
          url: "https://github.com/Acme/Widget/pull/12",
          state: "MERGED",
          isDraft: false,
          merged: true,
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeable: "MERGEABLE",
          baseRefName: "main",
          headRefName: "feat/common-kinds",
          statusCheckRollup: { contexts: { nodes: [] } },
        },
        ...overrides,
      },
    },
  };
}

const target = { repo: "acme/widget", numbers: [680, 675, 12] };

test("buildWorkQuery puts every ref in one repository query and looks no branch up", () => {
  const query = buildWorkQuery({ repo: "acme/widget", numbers: [680, 675] });
  expect(query).toContain('repository(owner: "acme", name: "widget")');
  expect(query).toContain("r0: issueOrPullRequest(number: 680)");
  expect(query).toContain("r1: issueOrPullRequest(number: 675)");
  expect(query).not.toContain("pullRequests(");
  expect(query).toContain("statusCheckRollup");
  expect(query).toContain("reviewDecision");
  expect(query).toContain("mergeStateStatus");
  expect(query).toContain("nameWithOwner");
});

test("parseRepoResponse maps pull request fields to LinkState exactly", () => {
  const reading = parseRepoResponse(recorded(), target, 1_700_000_000_000);
  expect(reading).not.toBeNull();
  const pr = reading!.links.find((link) => link.ref === "Acme/Widget#680")!;
  expect(pr.kind).toBe("pr");
  expect(pr.headBranch).toBe("feat/link-details");
  expect(pr.baseBranch).toBe("feat/common-kinds");
  expect(pr.state).toEqual({
    title: "Add the card",
    state: "open",
    url: "https://github.com/Acme/Widget/pull/680",
    review: "required",
    merge: "review",
    base: "feat/common-kinds",
    head: "feat/link-details",
    checks: {
      passed: 2,
      total: 5,
      state: "fail",
      failed: ["unit", "e2e"],
      failing: 2,
    },
    fetched: 1_700_000_000_000,
    stale: false,
  });
});

test("issues carry only title, state, url, fetched and stale", () => {
  const reading = parseRepoResponse(recorded(), target, 42)!;
  const issue = reading.links.find((link) => link.ref === "Acme/Widget#675")!;
  expect(issue.kind).toBe("issue");
  expect(issue.state).toEqual({
    title: "Better Auth reads",
    state: "open",
    url: "https://github.com/Acme/Widget/issues/675",
    fetched: 42,
    stale: false,
  });
});

test("a merged pull request with no checks has no checks summary and maps its state", () => {
  const reading = parseRepoResponse(recorded(), target, 7)!;
  const merged = reading.links.find((link) => link.ref === "Acme/Widget#12")!;
  expect(merged.state.state).toBe("merged");
  expect(merged.state.review).toBe("approved");
  expect(merged.state.merge).toBe("ready");
  expect(merged.state.checks).toBeUndefined();
  expect(merged.state.base).toBe("main");
});

test("summarizeChecks: passed, pending, failed and the three-name cap", () => {
  expect(
    summarizeChecks([
      { __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "SUCCESS" },
      { __typename: "CheckRun", name: "b", status: "COMPLETED", conclusion: "NEUTRAL" },
      { __typename: "CheckRun", name: "c", status: "COMPLETED", conclusion: "SKIPPED" },
      { __typename: "StatusContext", context: "d", state: "SUCCESS" },
    ]),
  ).toEqual({ passed: 4, total: 4, state: "pass" });
  expect(
    summarizeChecks([
      { __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "SUCCESS" },
      { __typename: "CheckRun", name: "b", status: "QUEUED", conclusion: null },
      { __typename: "StatusContext", context: "c", state: "PENDING" },
    ]),
  ).toEqual({ passed: 1, total: 3, state: "pending" });
  // A failure outranks a pending check; at most 3 failed names are kept.
  expect(
    summarizeChecks([
      { __typename: "CheckRun", name: "a", status: "IN_PROGRESS", conclusion: null },
      { __typename: "CheckRun", name: "b", status: "COMPLETED", conclusion: "FAILURE" },
      { __typename: "CheckRun", name: "c", status: "COMPLETED", conclusion: "ERROR" },
      { __typename: "CheckRun", name: "d", status: "COMPLETED", conclusion: "CANCELLED" },
      { __typename: "CheckRun", name: "e", status: "COMPLETED", conclusion: "ACTION_REQUIRED" },
    ]),
  ).toEqual({ passed: 0, total: 5, state: "fail", failed: ["b", "c", "d"], failing: 4 });
  // StatusContext failures count too.
  expect(
    summarizeChecks([{ __typename: "StatusContext", context: "ci/x", state: "ERROR" }]),
  ).toEqual({ passed: 0, total: 1, state: "fail", failed: ["ci/x"], failing: 1 });
  expect(summarizeChecks([])).toBeUndefined();
  expect(summarizeChecks(undefined)).toBeUndefined();
});

/** One check run as the answer holds it. */
function run(name: string, conclusion: string | null, startedAt: string | null, workflow = "CI") {
  return {
    __typename: "CheckRun",
    name,
    status: conclusion === null ? "QUEUED" : "COMPLETED",
    conclusion,
    startedAt,
    checkSuite: { workflowRun: { event: "pull_request", workflow: { name: workflow } } },
  };
}

test("summarizeChecks: a run that a newer one replaced does not count", () => {
  const cancelled = run("test", "CANCELLED", "2026-12-20T10:00:00Z");
  const passed = run("test", "SUCCESS", "2026-12-20T10:05:00Z");
  for (const nodes of [
    [cancelled, passed],
    [passed, cancelled],
  ])
    expect(summarizeChecks(nodes)).toEqual({ passed: 1, total: 1, state: "pass" });
  // A queued replacement has not started: it is the newest all the same.
  expect(summarizeChecks([cancelled, run("test", null, null)])).toEqual({
    passed: 0,
    total: 1,
    state: "pending",
  });
  // The same job name in another workflow, or under another event, is another check.
  const push = run("test", "FAILURE", "2026-12-20T09:00:00Z");
  push.checkSuite.workflowRun.event = "push";
  expect(
    summarizeChecks([push, passed, run("test", "FAILURE", "2026-12-20T09:00:00Z", "Nightly")]),
  ).toMatchObject({ passed: 1, total: 3, failing: 2 });
});

test("a pull request with over a hundred checks is read to the end", async () => {
  const page = (nodes: unknown[], cursor: string | null) => ({
    pageInfo: { hasNextPage: cursor !== null, endCursor: cursor },
    nodes,
  });
  const first = Array.from({ length: 100 }, (_, index) => run(`ok ${index}`, "SUCCESS", null));
  const gh = installFakeGh(dir, {
    "api graphql": [
      {
        when: "MoreChecks",
        stdout: JSON.stringify({
          data: {
            p0: {
              statusCheckRollup: { contexts: page([run("late", "FAILURE", null)], null) },
            },
          },
        }),
      },
      {
        stdout: JSON.stringify({
          data: {
            repository: {
              nameWithOwner: "acme/widget",
              r0: {
                __typename: "PullRequest",
                id: "PR_1",
                title: "Big",
                url: "https://github.com/acme/widget/pull/1",
                state: "OPEN",
                statusCheckRollup: { contexts: page(first, "c1") },
              },
            },
          },
        }),
      },
    ],
  });
  process.env.PATH = gh.env.PATH;
  const read = await readLiveState({ refs: ["acme/widget#1"] });
  expect(read.links.get(linkCacheKey("acme/widget#1")!)?.value.state.checks).toEqual({
    passed: 100,
    total: 101,
    state: "fail",
    failing: 1,
    failed: ["late"],
  });
  expect(gh.calls()).toHaveLength(2);
  expect(gh.calls()[1]?.join(" ")).toContain('node(id: "PR_1")');
  expect(gh.calls()[1]?.join(" ")).toContain('after: "c1"');
});

test("a closed draft pull request reads as closed, a merged one as merged", () => {
  const node = (state: string, merged: boolean) => ({
    __typename: "PullRequest",
    title: "Draft",
    url: "https://github.com/a/b/pull/1",
    state,
    merged,
    isDraft: true,
  });
  const read = (value: unknown) =>
    parseRepoResponse({ data: { repository: { r0: value } } }, { repo: "a/b", numbers: [1] }, 0)!
      .links[0]?.state.state;
  expect(read(node("CLOSED", false))).toBe("closed");
  expect(read(node("MERGED", true))).toBe("merged");
  expect(read(node("OPEN", false))).toBe("draft");
});

test("reviewDecision mapping covers every value and falls back to none", () => {
  expect(mapReview("APPROVED")).toBe("approved");
  expect(mapReview("CHANGES_REQUESTED")).toBe("changes");
  expect(mapReview("REVIEW_REQUIRED")).toBe("required");
  expect(mapReview("")).toBe("none");
  expect(mapReview(null)).toBe("none");
  expect(mapReview("SOMETHING_ELSE")).toBe("none");
});

test("mergeStateStatus mapping: clean, blocked, dirty, behind, draft, unstable, unknown", () => {
  expect(mapMerge("CLEAN", "MERGEABLE", "none")).toBe("ready");
  expect(mapMerge("BLOCKED", "MERGEABLE", "required")).toBe("review");
  expect(mapMerge("BLOCKED", "MERGEABLE", "changes")).toBe("review");
  expect(mapMerge("BLOCKED", "MERGEABLE", "approved")).toBe("checks");
  expect(mapMerge("BLOCKED", "MERGEABLE", "none")).toBe("checks");
  expect(mapMerge("DIRTY", "CONFLICTING", "none")).toBe("conflicts");
  expect(mapMerge("BEHIND", "MERGEABLE", "none")).toBe("behind");
  expect(mapMerge("DRAFT", "UNKNOWN", "none")).toBe("draft");
  expect(mapMerge("UNSTABLE", "MERGEABLE", "none")).toBe("checks");
  expect(mapMerge(null, "CONFLICTING", "none")).toBe("conflicts");
  expect(mapMerge(null, "MERGEABLE", "none")).toBe("unknown");
  expect(mapMerge("UNKNOWN", "CONFLICTING", "none")).toBe("unknown");
  expect(mapMerge(null, "UNKNOWN", "none")).toBe("unknown");
  expect(mapMerge("WHATEVER", "UNKNOWN", "none")).toBe("unknown");
});

test("a GraphQL response with a missing repository alias is null, not a crash", () => {
  expect(parseRepoResponse({ data: { repository: null } }, target, 1)).toBeNull();
  expect(parseRepoResponse({ errors: [{ message: "boom" }] }, target, 1)).toBeNull();
  expect(parseRepoResponse("junk", target, 1)).toBeNull();
  // One null alias omits only that link.
  const reading = parseRepoResponse(recorded({ r1: null }), target, 1)!;
  expect(reading.links.map((link) => link.ref)).toEqual(["Acme/Widget#680", "Acme/Widget#12"]);
});

test("withBases resolves a base branch to a linked PR in the same repository and keeps branch names otherwise", () => {
  const reading = parseRepoResponse(recorded(), target, 5)!;
  const map = withBases(reading.links);
  // #680's base is feat/common-kinds, the head of linked #12 in the same repo.
  expect(map.get("Acme/Widget#680")?.base).toBe("Acme/Widget#12");
  // #12's base is main: no linked PR has that head, so the branch name stays.
  expect(map.get("Acme/Widget#12")?.base).toBe("main");
  // An issue has no base.
  expect(map.get("Acme/Widget#675")?.base).toBeUndefined();
  // Another repository with the same branch name never matches cross-repository.
  const foreign: LinkReading = {
    ref: "Other/Repo#5",
    kind: "pr",
    state: {
      title: "Other",
      state: "open",
      url: "https://github.com/Other/Repo/pull/5",
      fetched: 1,
      stale: false,
    },
    headBranch: "feat/common-kinds",
    baseBranch: "main",
  };
  const map2 = withBases([...reading.links, foreign]);
  expect(map2.get("Acme/Widget#680")?.base).toBe("Acme/Widget#12");
});

/** Swap the process-wide cache's clock so TTL tests do not sleep. */
function useCacheClock(clock: { now: () => number }) {
  clearWorkCache();
  (globalThis as Record<symbol, unknown>)[Symbol.for("opencode-improved.work.cache.v1")] =
    createWorkCache({ now: clock.now, ttlMs: () => LINK_CACHE_MS });
}

test("readLiveState makes one gh query per repository and reuses the cache for 60 s", async () => {
  let now = 1_000_000;
  useCacheClock({ now: () => now });
  const fake = installFakeGh(join(dir, "bin"), {
    "api graphql": { stdout: JSON.stringify(recorded()) },
  });
  process.env.PATH = fake.env.PATH;
  const first = await readLiveState(
    { refs: ["Acme/Widget#680", "acme/widget#675", "Acme/Widget#12"] },
    { now: () => now },
  );
  expect(fake.calls()).toHaveLength(1);
  expect(first.links.get(linkCacheKey("acme/widget#680")!)?.value.state.title).toBe("Add the card");
  expect(first.links.get(linkCacheKey("acme/widget#680")!)?.value.state.checks?.failed).toEqual([
    "unit",
    "e2e",
  ]);
  // Fresh within LINK_CACHE_MS: no second gh process.
  now += LINK_CACHE_MS - 1;
  await readLiveState({ refs: ["Acme/Widget#680"] }, { now: () => now });
  expect(fake.calls()).toHaveLength(1);
  // After the TTL: one more query, carrying only the due ref number.
  now += 1;
  await readLiveState({ refs: ["Acme/Widget#680", "Acme/Widget#675"] }, { now: () => now });
  expect(fake.calls()).toHaveLength(2);
  expect(fake.calls()[1][0]).toBe("api");
  expect(fake.calls()[1][1]).toBe("graphql");
  const query = fake.calls()[1].find((arg) => arg.startsWith("query=")) ?? "";
  expect(query).toContain("issueOrPullRequest(number: 680)");
  expect(query).toContain("issueOrPullRequest(number: 675)");
});

test("a repository answer with errors fails the whole read, partial data and all", async () => {
  const message = "Could not resolve to an issue or pull request with the number of 999.";
  const errors = [{ type: "NOT_FOUND", path: ["repository", "r1"], message }];
  const fake = installFakeGh(join(dir, "bin"), {
    "api graphql": {
      stdout: JSON.stringify({ ...recorded(), errors }),
      stderr: `gh: ${message}\n`,
      code: 1,
    },
  });
  process.env.PATH = fake.env.PATH;
  expect(await queryRepository({ repo: "acme/widget", numbers: [680, 999] })).toMatchObject({
    ok: false,
    reason: "not-found",
  });
});

test("a failed refresh keeps the last good link value as stale", async () => {
  let now = 1_000_000;
  useCacheClock({ now: () => now });
  const fakeDir = join(dir, "bin");
  const fake = installFakeGh(fakeDir, {
    "api graphql": { stdout: JSON.stringify(recorded()) },
  });
  process.env.PATH = fake.env.PATH;
  const first = await readLiveState({ refs: ["Acme/Widget#680"] }, { now: () => now });
  expect(first.links.get(linkCacheKey("Acme/Widget#680")!)?.stale).toBe(false);
  // Replace gh with one that fails.
  installFakeGh(fakeDir, { "api graphql": { stderr: "HTTP 500: boom\n", code: 1 } });
  now += LINK_CACHE_MS;
  const second = await readLiveState({ refs: ["Acme/Widget#680"] }, { now: () => now });
  const cached = second.links.get(linkCacheKey("Acme/Widget#680")!);
  expect(cached?.stale).toBe(true);
  expect(cached?.value.state.title).toBe("Add the card");
  // A ref never read stays absent after a failure.
  const missing = await readLiveState({ refs: ["Acme/Widget#999"] }, { now: () => now });
  expect(missing.links.size).toBe(0);
});

// ---- link status: the project board's Status, the pull request's review and failing checks ----

const issueNode = (projectItems: unknown) => ({
  __typename: "Issue",
  title: "repository: the product moves into apps/app",
  url: "https://github.com/Acme/Widget/issues/691",
  state: "OPEN",
  ...(projectItems === undefined ? {} : { projectItems }),
});

const answerOf = (node: unknown) => ({
  data: { repository: { nameWithOwner: "Acme/Widget", r0: node } },
});

const one = { repo: "acme/widget", numbers: [691] };

test("a Status reads its option's colour for the Board; the Work card's state is otherwise unchanged", () => {
  const body = answerOf(
    issueNode({
      nodes: [
        {
          project: { title: "Aurora v2" },
          fieldValueByName: { name: "In Progress", color: "BLUE" },
        },
      ],
    }),
  );
  expect(parseRepoResponse(body, one, 5)!.links[0].state.project).toEqual({
    status: "In Progress",
    title: "Aurora v2",
    color: "BLUE",
  });
  expect(PROJECT_FIELDS).toContain("ProjectV2ItemFieldSingleSelectValue { name color }");
});

test("an issue on no board, or on one with no Status, keeps today's state", () => {
  const plain = {
    title: "repository: the product moves into apps/app",
    state: "open" as const,
    url: "https://github.com/Acme/Widget/issues/691",
    fetched: 5,
    stale: false,
  };
  for (const items of [
    undefined,
    { nodes: [] },
    // An item whose board has no Status field answers null; one with the field unset too.
    { nodes: [{ project: { title: "Notes" }, fieldValueByName: null }] },
    { nodes: [{ project: { title: "Notes" }, fieldValueByName: {} }] },
  ]) {
    const issue = parseRepoResponse(answerOf(issueNode(items)), one, 5)!.links[0];
    expect(issue.state).toEqual(plain);
  }
});

test("the first board with a Status wins, and a Status is one clipped line", () => {
  const body = answerOf(
    issueNode({
      nodes: [
        { project: { title: "Empty" }, fieldValueByName: null },
        { project: { title: "Rendair v2" }, fieldValueByName: { name: " In\nreview  now " } },
        { project: { title: "Other" }, fieldValueByName: { name: "Done" } },
      ],
    }),
  );
  expect(parseRepoResponse(body, one, 5)!.links[0].state.project).toEqual({
    status: "In review now",
    title: "Rendair v2",
  });
  const long = answerOf(
    issueNode({ nodes: [{ project: null, fieldValueByName: { name: "x".repeat(80) } }] }),
  );
  const status = parseRepoResponse(long, one, 5)!.links[0].state.project!.status;
  expect(Array.from(status)).toHaveLength(60);
  expect(status.endsWith("…")).toBe(true);
});

test("the query asks for the project Status unless told not to", () => {
  expect(buildWorkQuery(one)).toContain('fieldValueByName(name: "Status")');
  expect(buildWorkQuery(one, { projects: false })).not.toContain("projectItems");
});

test("isProjectScopeError recognises GitHub refusing the project scope and nothing else", () => {
  const scope = {
    errors: [
      {
        type: "INSUFFICIENT_SCOPES",
        path: ["repository", "r0", "projectItems"],
        message:
          "Your token has not been granted the required scopes to execute this query. The 'projectItems' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['repo'] scopes.",
      },
    ],
  };
  expect(isProjectScopeError(scope)).toBe(true);
  expect(
    isProjectScopeError({ errors: [{ type: "NOT_FOUND", message: "Could not resolve" }] }),
  ).toBe(false);
  expect(isProjectScopeError({ errors: [{ message: "Resource protected by SAML" }] })).toBe(false);
  expect(isProjectScopeError({ data: {} })).toBe(false);
  expect(isProjectScopeError(null)).toBe(false);
});

test("a token without read:project falls back to today's reading and stops asking for ten minutes", async () => {
  let now = 1_000_000;
  useCacheClock({ now: () => now });
  const refused = JSON.stringify({
    data: { repository: { nameWithOwner: "Acme/Widget", r0: null } },
    errors: [
      {
        type: "INSUFFICIENT_SCOPES",
        path: ["repository", "r0", "projectItems"],
        message: "The 'projectItems' field requires one of the following scopes: ['read:project']",
      },
    ],
  });
  const fake = installFakeGh(join(dir, "bin"), {
    "api graphql": [
      { when: "projectItems", stdout: refused, code: 1 },
      { stdout: JSON.stringify(answerOf(issueNode(undefined))) },
    ],
  });
  process.env.PATH = fake.env.PATH;
  const key = linkCacheKey("Acme/Widget#691")!;
  const queryOf = (call: string[] | undefined) =>
    call?.find((arg) => arg.startsWith("query=")) ?? "";

  // The first read is refused once and read again without the board: the link still has its state.
  const first = await readLiveState({ refs: ["Acme/Widget#691"] }, { now: () => now });
  expect(fake.calls()).toHaveLength(2);
  expect(queryOf(fake.calls()[0])).toContain("projectItems");
  expect(queryOf(fake.calls()[1])).not.toContain("projectItems");
  const reading = first.links.get(key)!;
  expect(reading.stale).toBe(false);
  expect(reading.value.state.title).toBe("repository: the product moves into apps/app");
  expect(reading.value.state.project).toBeUndefined();

  // Later reads inside ten minutes ask for no board: one query each, as before.
  now += LINK_CACHE_MS;
  await readLiveState({ refs: ["Acme/Widget#691"] }, { now: () => now });
  expect(fake.calls()).toHaveLength(3);
  expect(queryOf(fake.calls()[2])).not.toContain("projectItems");

  // After the ten minutes it asks once more, in case the user has granted the scope since.
  now += PROJECT_DENIED_MS;
  await readLiveState({ refs: ["Acme/Widget#691"] }, { now: () => now });
  expect(queryOf(fake.calls()[3])).toContain("projectItems");
});

test("a granted token reads the board in the same one query", async () => {
  let now = 1_000_000;
  useCacheClock({ now: () => now });
  const fake = installFakeGh(join(dir, "bin"), {
    "api graphql": {
      stdout: JSON.stringify(
        answerOf(
          issueNode({
            nodes: [
              { project: { title: "Rendair v2" }, fieldValueByName: { name: "Ready for review" } },
            ],
          }),
        ),
      ),
    },
  });
  process.env.PATH = fake.env.PATH;
  const live = await readLiveState({ refs: ["Acme/Widget#691"] }, { now: () => now });
  expect(fake.calls()).toHaveLength(1);
  expect(live.links.get(linkCacheKey("Acme/Widget#691")!)?.value.state.project).toEqual({
    status: "Ready for review",
    title: "Rendair v2",
  });
});
