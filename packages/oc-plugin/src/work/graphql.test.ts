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
  mapReview,
  parseRepoResponse,
  readLiveState,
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

test("buildWorkQuery puts every ref and the branch lookup in one repository query", () => {
  const query = buildWorkQuery({ repo: "acme/widget", numbers: [680, 675], branch: "feat/x" });
  expect(query).toContain('repository(owner: "acme", name: "widget")');
  expect(query).toContain("r0: issueOrPullRequest(number: 680)");
  expect(query).toContain("r1: issueOrPullRequest(number: 675)");
  expect(query).toContain(
    'pr: pullRequests(headRefName: "feat/x", first: 1, states: [OPEN, MERGED]',
  );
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
    checks: {
      passed: 2,
      total: 5,
      state: "fail",
      failed: ["unit", "e2e"],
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
  ).toEqual({ passed: 0, total: 5, state: "fail", failed: ["b", "c", "d"] });
  // StatusContext failures count too.
  expect(
    summarizeChecks([{ __typename: "StatusContext", context: "ci/x", state: "ERROR" }]),
  ).toEqual({ passed: 0, total: 1, state: "fail", failed: ["ci/x"] });
  expect(summarizeChecks([])).toBeUndefined();
  expect(summarizeChecks(undefined)).toBeUndefined();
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

test("the branch lookup returns the first pull request, with its number, state and checks", () => {
  const body = recorded({
    pr: {
      nodes: [
        {
          number: 681,
          title: "Branch PR",
          url: "https://github.com/Acme/Widget/pull/681",
          state: "OPEN",
          isDraft: false,
          merged: false,
          reviewDecision: "APPROVED",
          mergeStateStatus: "CLEAN",
          mergeable: "MERGEABLE",
          baseRefName: "main",
          headRefName: "feat/x",
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  __typename: "CheckRun",
                  name: "lint",
                  status: "COMPLETED",
                  conclusion: "SUCCESS",
                },
              ],
            },
          },
        },
      ],
    },
  });
  const reading = parseRepoResponse(
    body,
    { repo: "acme/widget", numbers: [], branch: "feat/x" },
    99,
  )!;
  expect(reading.branchPr).toEqual({
    ref: "Acme/Widget#681",
    number: 681,
    state: "open",
    url: "https://github.com/Acme/Widget/pull/681",
    title: "Branch PR",
    checks: { passed: 1, total: 1, state: "pass" },
  });
  expect(
    parseRepoResponse(recorded({ pr: { nodes: [] } }), { repo: "acme/widget", numbers: [] }, 1)!
      .branchPr,
  ).toBeNull();
});

test("a branch pull request's title is cut to the link title limit and absent when GitHub gave none", () => {
  const node = (title: unknown) => ({
    number: 7,
    title,
    url: "https://github.com/Acme/Widget/pull/7",
    state: "OPEN",
    isDraft: false,
    merged: false,
    baseRefName: "main",
    headRefName: "feat/x",
  });
  const read = (title: unknown) =>
    parseRepoResponse(
      recorded({ pr: { nodes: [node(title)] } }),
      { repo: "acme/widget", numbers: [], branch: "feat/x" },
      1,
    )!.branchPr;
  const long = read("x".repeat(200))!.title!;
  expect(Array.from(long)).toHaveLength(120);
  expect(long.endsWith("…")).toBe(true);
  expect(read("  Short title  ")!.title).toBe("Short title");
  expect(read("   ")).not.toHaveProperty("title");
  expect(read(null)).not.toHaveProperty("title");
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
  expect(fake.calls()[1]![0]).toBe("api");
  expect(fake.calls()[1]![1]).toBe("graphql");
  const query = fake.calls()[1]!.find((arg) => arg.startsWith("query=")) ?? "";
  expect(query).toContain("issueOrPullRequest(number: 680)");
  expect(query).toContain("issueOrPullRequest(number: 675)");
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
