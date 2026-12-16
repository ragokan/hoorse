import type { WorkStateResponse } from "../../shared";

const fetched = 1_700_000_000_000;

const prChecks = { passed: 9, total: 9, state: "pass" as const };
const failingChecks = {
  passed: 7,
  total: 9,
  state: "fail" as const,
  failed: ["e2e (chromium)", "lint", "unit"],
};

const minimalTree = {
  path: "/tmp/plain-tree",
  name: "plain-tree",
  rel: ".",
  branch: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  files: 0,
  added: 0,
  removed: 0,
  pr: null,
};

const maximalCheckout = {
  path: "/Users/example/rendair/rendair-next-v1",
  name: "rendair-next-v1",
  rel: "rendair-next-v1",
  branch: "perf/next-675-rare",
  upstream: "origin/perf/next-675-rare",
  ahead: 2,
  behind: 1,
  files: 3,
  added: 18,
  removed: 6,
  last: { sha: "8789c9c", subject: "Tighten the card rows", at: fetched },
  pr: {
    ref: "acme/widget#681",
    number: 681,
    state: "open" as const,
    url: "https://github.com/acme/widget/pull/681",
    title: "Tighten the card rows",
    checks: prChecks,
  },
  remote: "acme/widget",
  worktrees: 2,
  worktreeList: [
    { path: "/tmp/repo-maximal-wt", name: "repo-maximal-wt", branch: "wip", ahead: 1, files: 2 },
    { path: "/tmp/repo-maximal-main", name: "repo-maximal-main", branch: null, ahead: 0, files: 0 },
  ],
};

/**
 * Every response shape `work.state` may answer with: optional link fields and checks, a tree
 * checkout with a last commit, a branch PR and a remote, a checkouts state with `shown` and
 * `others`, a minimal checkout with no optional fields, and every enum value the schema declares.
 * The schema-probe plugin returns these by `sessionID`; the e2e test asserts they round-trip.
 */
export const schemaProbeResponses: Record<string, WorkStateResponse> = {
  ses_tree_maximal: {
    links: {
      // Pull request: all optional fields, failing checks with the maximum three names.
      "acme/widget#680": {
        title: "Sign-in and admin search",
        state: "open",
        url: "https://github.com/acme/widget/pull/680",
        checks: failingChecks,
        review: "changes",
        merge: "review",
        base: "acme/widget#679",
        fetched,
        stale: true,
      },
      "acme/widget#675": {
        title: "Better Auth reads",
        state: "closed",
        url: "https://github.com/acme/widget/issues/675",
        fetched,
        stale: false,
      },
      "acme/widget#677": {
        title: "The shared checks",
        state: "merged",
        url: "https://github.com/acme/widget/pull/677",
        checks: { passed: 9, total: 9, state: "pass" },
        review: "approved",
        merge: "ready",
        base: "main",
        fetched,
        stale: false,
      },
      "acme/widget#678": {
        title: "Draft kinds",
        state: "draft",
        url: "https://github.com/acme/widget/pull/678",
        checks: { passed: 0, total: 3, state: "pending" },
        review: "required",
        merge: "draft",
        base: "main",
        fetched,
        stale: false,
      },
      "acme/widget#679": {
        title: "The common kinds",
        state: "open",
        url: "https://github.com/acme/widget/pull/679",
        review: "none",
        merge: "checks",
        base: "main",
        fetched,
        stale: false,
      },
      "acme/widget#682": {
        title: "Conflicting change",
        state: "open",
        url: "https://github.com/acme/widget/pull/682",
        merge: "conflicts",
        base: "main",
        fetched,
        stale: false,
      },
      "acme/widget#683": {
        title: "Behind the base",
        state: "open",
        url: "https://github.com/acme/widget/pull/683",
        merge: "behind",
        base: "main",
        fetched,
        stale: false,
      },
      "acme/widget#684": {
        title: "Unknown merge state",
        state: "open",
        url: "https://github.com/acme/widget/pull/684",
        merge: "unknown",
        base: "main",
        fetched,
        stale: false,
      },
    },
    repo: {
      kind: "tree",
      checkout: {
        path: "/Users/example/rendair",
        name: "rendair",
        rel: ".",
        branch: "perf/next-675-rare",
        upstream: "origin/perf/next-675-rare",
        ahead: 8,
        behind: 0,
        files: 3,
        added: 46,
        removed: 12,
        last: { sha: "8789c9c", subject: "Tighten the card rows", at: fetched },
        pr: {
          ref: "acme/widget#681",
          number: 681,
          state: "open",
          url: "https://github.com/acme/widget/pull/681",
          title: "Tighten the card rows",
          checks: prChecks,
        },
        remote: "acme/widget",
      },
    },
    gh: "ok",
  },
  ses_checkouts_maximal: {
    links: {
      "acme/widget#680": {
        title: "Sign-in and admin search",
        state: "open",
        url: "https://github.com/acme/widget/pull/680",
        checks: failingChecks,
        review: "approved",
        merge: "ready",
        base: "main",
        fetched,
        stale: false,
      },
    },
    repo: {
      kind: "checkouts",
      root: "rendair",
      shown: [
        maximalCheckout,
        {
          path: "/tmp/repo-minimal",
          name: "repo-minimal",
          rel: "group/minimal",
          branch: null,
          upstream: null,
          ahead: 0,
          behind: 0,
          files: 0,
          added: 0,
          removed: 0,
          worktrees: 3,
          worktreeList: [
            {
              path: "/tmp/repo-minimal-a",
              name: "repo-minimal-a",
              branch: "a",
              ahead: 2,
              files: 4,
            },
            {
              path: "/tmp/repo-minimal-b",
              name: "repo-minimal-b",
              branch: null,
              ahead: 0,
              files: 1,
            },
            {
              path: "/tmp/repo-minimal-c",
              name: "repo-minimal-c",
              branch: "c",
              ahead: 0,
              files: 0,
            },
          ],
        },
      ],
      others: [
        {
          path: "/Users/example/rendair/delta",
          name: "delta",
          rel: "group/delta",
          branch: "main",
          worktrees: 12,
        },
        { path: "/Users/example/rendair/old", name: "old", rel: "old", branch: null },
      ],
    },
    gh: "ok",
  },
  ses_tree_minimal: {
    links: {},
    repo: { kind: "tree", checkout: minimalTree },
    gh: "signed-out",
  },
  ses_none: { links: {}, repo: null, gh: "missing" },
};
