import { expect, test } from "bun:test";
import { closingRef, detail, issueNode, prNode } from "./fixtures";
import {
  clipUtf8,
  countedChecks,
  parseCheckRuns,
  parseDetail,
  parseDraft,
  parseItem,
  parseReviews,
  projectKeyOf,
  projectKeys,
} from "./parse";

test("a pull request node maps to the Board's item, field by field", () => {
  const node = prNode({
    number: 702,
    repo: "Acme/Widget",
    title: "Add the board",
    author: "octo",
    assignees: ["octo", "sam"],
    labels: ["ui", "p1"],
    comments: 4,
    reviewDecision: "CHANGES_REQUESTED",
    mergeState: "BLOCKED",
    checks: [
      { name: "lint" },
      { name: "Vercel – acme", conclusion: "FAILURE" },
      { name: "e2e", conclusion: null, status: "IN_PROGRESS" },
    ],
    threads: [true, false, false],
    requested: [{ login: "sam" }, { slug: "core-team", combinedSlug: "northwind/core-team" }],
    latestReviews: [
      { login: "Me", state: "APPROVED" },
      { login: "sam", state: "CHANGES_REQUESTED" },
    ],
    closes: ["Acme/Widget#691", "other/repo#2"],
    additions: 120,
    deletions: 7,
    projects: [{ project: "acme/projects/3", status: "Code Review" }],
  });
  expect(parseItem(node, "me")).toEqual({
    ref: "Acme/Widget#702",
    kind: "pr",
    number: 702,
    repo: "Acme/Widget",
    title: "Add the board",
    url: "https://github.com/Acme/Widget/pull/702",
    state: "open",
    author: "octo",
    assignees: ["octo", "sam"],
    labels: ["ui", "p1"],
    comments: 4,
    updated: Date.UTC(2026, 11, 1, 0, 0, 702),
    checks: { passed: 1, total: 3, state: "fail", failing: 1, failed: ["Vercel – acme"] },
    review: "changes",
    merge: "review",
    added: 120,
    removed: 7,
    requested: ["sam", "northwind/core-team"],
    viewerReview: "approved",
    unresolved: 2,
    closes: ["Acme/Widget#691", "other/repo#2"],
    project: { status: "Code Review", title: "Project 3" },
    reviews: [
      { author: "Me", bot: false, state: "approved", submitted: Date.UTC(2026, 11, 2) },
      { author: "sam", bot: false, state: "changes", submitted: Date.UTC(2026, 11, 2) },
    ],
  });
});

test("a pull request carries each reviewer's latest review, newest last, bots marked; an issue has none", () => {
  const pr = parseItem(
    prNode({
      latestReviews: [
        { login: "sam", state: "CHANGES_REQUESTED", at: "2026-12-03T10:00:00Z" },
        { login: "mira", state: "APPROVED", at: "2026-12-02T10:00:00Z" },
        { login: "copilot", state: "COMMENTED", at: "2026-12-04T00:00:00Z", bot: true },
        { login: "me", state: "PENDING" },
      ],
    }),
    "me",
  )!;
  expect(pr.reviews).toEqual([
    { author: "mira", bot: false, state: "approved", submitted: Date.UTC(2026, 11, 2, 10) },
    { author: "sam", bot: false, state: "changes", submitted: Date.UTC(2026, 11, 3, 10) },
    { author: "copilot", bot: true, state: "commented", submitted: Date.UTC(2026, 11, 4) },
  ]);
  expect(parseItem(prNode({}), "me")!.reviews).toBeUndefined();
  expect(parseItem(issueNode(), "me")!.reviews).toBeUndefined();
});

test("a merged pull request is closed at mergedAt; a closed issue at closedAt; drafts say draft", () => {
  const merged = parseItem(prNode({ state: "MERGED", mergedAt: "2026-12-10T10:00:00Z" }), "me")!;
  expect(merged).toMatchObject({ state: "merged", closed: Date.UTC(2026, 11, 10, 10) });
  const closed = parseItem(issueNode({ state: "CLOSED", closedAt: "2026-12-11T10:00:00Z" }), "me")!;
  expect(closed).toMatchObject({
    kind: "issue",
    state: "closed",
    closed: Date.UTC(2026, 11, 11, 10),
  });
  expect(parseItem(prNode({ draft: true }), "me")!.state).toBe("draft");
  expect(parseItem(issueNode(), "me")!.closed).toBeUndefined();
});

test("an issue carries the pull requests that close it, with their titles, sizes and checks by count", () => {
  const issue = parseItem(
    issueNode({
      number: 691,
      closedBy: [
        closingRef({
          number: 702,
          review: "REVIEW_REQUIRED",
          counts: {
            checkRuns: [
              { state: "SUCCESS", count: 12 },
              { state: "FAILURE", count: 1 },
            ],
            statuses: [{ state: "SUCCESS", count: 2 }],
          },
        }),
        closingRef({ number: 5, repo: "other/repo", state: "MERGED", draft: false, author: "sam" }),
      ],
    }),
    "me",
  )!;
  expect(issue.closedBy).toEqual([
    {
      ref: "acme/widget#702",
      state: "open",
      review: "required",
      author: "octo",
      checks: { passed: 14, total: 15, state: "fail", failing: 1 },
      title: "Pull request 702",
      added: 10,
      removed: 2,
    },
    {
      ref: "other/repo#5",
      state: "merged",
      author: "sam",
      title: "Pull request 5",
      added: 10,
      removed: 2,
    },
  ]);
  expect(issue.review).toBeUndefined();
});

test("check counts: running checks are pending, skipped and neutral pass, nothing is no summary", () => {
  const counted = (
    checkRuns: { state: string; count: number }[],
    statuses: { state: string; count: number }[] = [],
  ) =>
    countedChecks({
      statusCheckRollup: {
        contexts: { checkRunCountsByState: checkRuns, statusContextCountsByState: statuses },
      },
    });
  expect(
    counted([
      { state: "SUCCESS", count: 2 },
      { state: "SKIPPED", count: 1 },
      { state: "NEUTRAL", count: 1 },
    ]),
  ).toEqual({ passed: 4, total: 4, state: "pass" });
  expect(
    counted([
      { state: "SUCCESS", count: 2 },
      { state: "IN_PROGRESS", count: 1 },
      { state: "QUEUED", count: 1 },
    ]),
  ).toEqual({ passed: 2, total: 4, state: "pending" });
  expect(
    counted(
      [
        { state: "TIMED_OUT", count: 1 },
        { state: "IN_PROGRESS", count: 1 },
      ],
      [{ state: "ERROR", count: 1 }],
    ),
  ).toEqual({ passed: 0, total: 3, state: "fail", failing: 2 });
  expect(counted([], [{ state: "PENDING", count: 1 }])).toEqual({
    passed: 0,
    total: 1,
    state: "pending",
  });
  expect(counted([])).toBeUndefined();
  expect(countedChecks({})).toBeUndefined();
});

test("an item page lists only the newest of a check that was run again", () => {
  const at = (conclusion: string, startedAt: string) => ({
    __typename: "CheckRun",
    name: "Build",
    status: "COMPLETED",
    conclusion,
    startedAt,
    checkSuite: { workflowRun: { event: "pull_request", workflow: { name: "CI" } } },
  });
  const node = {
    statusCheckRollup: {
      contexts: {
        nodes: [at("CANCELLED", "2026-12-20T10:00:00Z"), at("SUCCESS", "2026-12-20T10:01:00Z")],
      },
    },
  };
  expect(parseCheckRuns(node)).toEqual([{ name: "Build", state: "pass" }]);
});

test("a read that doesn't ask for the merge state leaves it out instead of saying unknown", () => {
  const node = prNode();
  delete node.mergeStateStatus;
  delete node.mergeable;
  expect(parseItem(node, "me")!.merge).toBeUndefined();
  expect(parseItem(prNode({ mergeState: "CLEAN" }), "me")!.merge).toBe("ready");
});

test("nodes that aren't an issue or pull request, or lack what a row needs, are null", () => {
  expect(parseItem(null, "me")).toBeNull();
  expect(parseItem({ __typename: "Repository" }, "me")).toBeNull();
  expect(parseItem({ __typename: "Issue", title: "No number" }, "me")).toBeNull();
  expect(
    parseDraft({
      __typename: "DraftIssue",
      title: "Plan",
      updatedAt: "2026-12-01T00:00:00Z",
      assignees: { nodes: [{ login: "sam" }] },
    }),
  ).toEqual({
    kind: "draft",
    title: "Plan",
    updated: Date.UTC(2026, 11, 1),
    assignees: ["sam"],
  });
  expect(parseDraft(issueNode())).toBeNull();
});

test("projects are named by their URL, one per project", () => {
  expect(projectKeyOf("https://github.com/orgs/acme-co/projects/1")).toBe("acme-co/projects/1");
  expect(projectKeyOf("https://github.com/users/octo/projects/12/views/3")).toBe(
    "octo/projects/12",
  );
  expect(projectKeyOf("https://example.com/orgs/a/projects/1")).toBeNull();
  const node = issueNode({
    projects: [
      { project: "a/projects/1" },
      { project: "a/projects/1" },
      { project: "b/projects/2" },
    ],
  });
  expect(projectKeys(node)).toEqual(["a/projects/1", "b/projects/2"]);
});

test("the body is clipped on a UTF-8 character boundary, never inside one", () => {
  expect(clipUtf8("héllo", 100)).toEqual({ text: "héllo", clipped: false });
  // "é" is two bytes: a cut at 2 would split it, so the clip stops before it.
  expect(clipUtf8("héllo", 2)).toEqual({ text: "h", clipped: true });
  expect(clipUtf8("héllo", 3)).toEqual({ text: "hé", clipped: true });
  const emoji = "a😀b";
  expect(clipUtf8(emoji, 3)).toEqual({ text: "a", clipped: true });
  expect(clipUtf8(emoji, 5)).toEqual({ text: "a😀", clipped: true });
  const big = "é".repeat(40_000);
  const clipped = clipUtf8(big, 64 * 1024);
  expect(clipped.clipped).toBe(true);
  expect(new TextEncoder().encode(clipped.text).length).toBeLessThanOrEqual(64 * 1024);
  expect(clipped.text).not.toContain("\uFFFD");
});

test("detail: bots are marked, the thread is bounded, projects carry their Status options", () => {
  const node = detail(prNode({ number: 9 }), {
    id: "PR_9",
    body: "Hello",
    subscription: "SUBSCRIBED",
    canUpdate: false,
    comments: [
      { login: "octo", body: "a", at: "2026-12-01T00:00:00Z" },
      { login: "vercel", body: "deployed", at: "2026-12-01T01:00:00Z", bot: true },
    ],
    project: {
      id: "PVT_1",
      itemId: "PVTI_1",
      title: "Acme v2",
      url: "https://github.com/orgs/a/projects/1",
      option: "opt_todo",
      canWrite: false,
    },
  });
  const parsed = parseDetail(node, "me")!;
  expect(parsed).toMatchObject({
    id: "PR_9",
    body: "Hello",
    bodyClipped: false,
    subscription: "subscribed",
    canSubscribe: true,
    canUpdate: false,
  });
  expect(parsed.thread.map((comment) => [comment.author, comment.bot])).toEqual([
    ["octo", false],
    ["vercel", true],
  ]);
  expect(parsed.projects).toEqual([
    {
      projectId: "PVT_1",
      itemId: "PVTI_1",
      title: "Acme v2",
      url: "https://github.com/orgs/a/projects/1",
      statusField: "F_status",
      option: "opt_todo",
      options: [
        { id: "opt_todo", name: "Todo", color: "YELLOW" },
        { id: "opt_done", name: "Done", color: "GREEN" },
      ],
      canWrite: false,
    },
  ]);
  expect(parseDetail(detail(prNode(), { subscription: null }), "me")!.subscription).toBeNull();
  expect(parseDetail(prNode(), "me")).toBeNull();
});

test("check runs map conclusions, durations and links; reviews drop pending ones", () => {
  const node = prNode({
    checks: [
      { name: "lint" },
      { name: "unit", conclusion: "FAILURE" },
      { name: "docs", conclusion: "SKIPPED" },
      { name: "e2e", conclusion: null, status: "IN_PROGRESS" },
      { name: "flaky", conclusion: "TIMED_OUT" },
    ],
    latestReviews: [
      { login: "a", state: "APPROVED" },
      { login: "b", state: "PENDING" },
      { login: "copilot", state: "COMMENTED", bot: true },
      { login: "c", state: "DISMISSED" },
    ],
  });
  expect(parseCheckRuns(node).map((run) => [run.name, run.state])).toEqual([
    ["lint", "pass"],
    ["unit", "fail"],
    ["docs", "skipped"],
    ["e2e", "pending"],
    ["flaky", "fail"],
  ]);
  expect(parseCheckRuns(node)[0]).toEqual({
    name: "lint",
    state: "pass",
    seconds: 90,
    url: "https://ci.example/lint",
  });
  expect(parseReviews(node).map((review) => [review.author, review.state, review.bot])).toEqual([
    ["a", "approved", false],
    ["copilot", "commented", true],
    ["c", "dismissed", false],
  ]);
});
