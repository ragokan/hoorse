import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearWorkCache } from "../work/cache";
import { resetProjectScope } from "../work/graphql";
import { boardDeps, boardItem, fakeGhHarness, issueNode, memoryStorage, prNode } from "./fixtures";
import { groupMine, repoCount, type MineLists } from "./mine";
import { mineKey, readMine } from "./mine-read";
import { boardSettings, cleanupBoardSettings } from "./settings-fixture";
import { DEFAULT_BOARD_SOURCES, type BoardItem, type MineGroup, type MineReason } from "./shared";

const pr = (over: Partial<BoardItem> = {}) =>
  boardItem({
    kind: "pr",
    url: "https://github.com/acme/widget/pull/1",
    review: "required",
    merge: "review",
    ...over,
  });

/** The one entry of a lone item in `alias`: its group and reason. */
function placed(alias: keyof MineLists, item: BoardItem) {
  const entries = groupMine({ [alias]: [item] });
  expect(entries).toHaveLength(1);
  const { group, reason, waitsOn } = entries[0]!;
  return { group, reason, ...(waitsOn ? { waitsOn } : {}) };
}

// One case per row of the plan's table (§1.4), top to bottom.
const rules: {
  name: string;
  alias: keyof MineLists;
  item: BoardItem;
  group: MineGroup;
  reason: MineReason;
}[] = [
  {
    name: "1 a pending review request",
    alias: "requested",
    item: pr({ author: "sam" }),
    group: "needs",
    reason: "review-requested",
  },
  {
    name: "2 changes requested on your open pull request",
    alias: "authored",
    item: pr({ review: "changes" }),
    group: "needs",
    reason: "changes-requested",
  },
  {
    name: "3 a failing check",
    alias: "authored",
    item: pr({ checks: { passed: 3, total: 4, state: "fail", failing: 1, failed: ["Vercel"] } }),
    group: "needs",
    reason: "checks-failing",
  },
  {
    name: "4 unresolved review threads",
    alias: "authored",
    item: pr({ unresolved: 2, checks: { passed: 4, total: 4, state: "pass" } }),
    group: "needs",
    reason: "unresolved",
  },
  {
    name: "5 approved, checks pass, ready to merge",
    alias: "authored",
    item: pr({
      review: "approved",
      merge: "ready",
      checks: { passed: 4, total: 4, state: "pass" },
    }),
    group: "needs",
    reason: "ready",
  },
  {
    name: "5 a repository without checks is ready too",
    alias: "authored",
    item: pr({ review: "approved", merge: "ready" }),
    group: "needs",
    reason: "ready",
  },
  {
    name: "6 an assigned issue no open pull request closes",
    alias: "assigned",
    item: boardItem({ assignees: ["me"] }),
    group: "needs",
    reason: "assigned",
  },
  {
    name: "6 an issue whose only closing pull request is closed",
    alias: "assigned",
    item: boardItem({ closedBy: [{ ref: "acme/widget#9", state: "closed" }] }),
    group: "needs",
    reason: "assigned",
  },
  {
    name: "7 an assigned issue an open pull request closes",
    alias: "assigned",
    item: boardItem({
      closedBy: [
        { ref: "acme/widget#9", state: "closed" },
        { ref: "acme/widget#10", state: "open" },
      ],
    }),
    group: "waiting",
    reason: "waits-on",
  },
  {
    name: "8 checks running",
    alias: "authored",
    item: pr({ checks: { passed: 1, total: 3, state: "pending" } }),
    group: "waiting",
    reason: "checks-running",
  },
  {
    name: "9 a draft",
    alias: "authored",
    item: pr({ state: "draft", review: "none" }),
    group: "waiting",
    reason: "draft",
  },
  {
    name: "10 anything else of yours",
    alias: "authored",
    item: pr({ requested: ["sam"] }),
    group: "waiting",
    reason: "in-review",
  },
  {
    name: "11 approved by you, not merged",
    alias: "reviewed",
    item: pr({ author: "sam", viewerReview: "approved" }),
    group: "approved",
    reason: "approved-by-you",
  },
  {
    name: "12 closed as completed",
    alias: "done",
    item: boardItem({ state: "closed", closed: 5_000 }),
    group: "shipped",
    reason: "done",
  },
  {
    name: "13 merged",
    alias: "merged",
    item: pr({ state: "merged", closed: 5_000 }),
    group: "shipped",
    reason: "merged",
  },
];

for (const rule of rules) {
  test(`rule ${rule.name}`, () => {
    const result = placed(rule.alias, rule.item);
    expect(result).toMatchObject({ group: rule.group, reason: rule.reason });
    if (rule.reason === "waits-on") expect(result.waitsOn).toBe("acme/widget#10");
  });
}

test("what no rule matches is left out", () => {
  // Commented, not approved; changes you asked for on someone else's pull request; a closed unmerged pull request.
  expect(
    groupMine({
      reviewed: [pr({ viewerReview: "commented" }), pr({ number: 2, viewerReview: "changes" })],
    }),
  ).toEqual([]);
  expect(groupMine({ authored: [pr({ state: "closed" })] })).toEqual([]);
  expect(groupMine({ assigned: [boardItem({ state: "closed" })] })).toEqual([]);
});

test("a pull request assigned to you that no rule placed needs you, after the review rules", () => {
  expect(placed("assigned", pr({ author: "sam" }))).toMatchObject({
    group: "needs",
    reason: "assigned",
  });
  // Assigned and approved by you: the approved rule comes first.
  const both = groupMine({
    assigned: [pr({ author: "sam", viewerReview: "approved" })],
    reviewed: [pr({ author: "sam", viewerReview: "approved" })],
  });
  expect(both).toMatchObject([{ group: "approved", reason: "approved-by-you" }]);
});

test("an item goes in one group, the first rule's: a review request beats the rest", () => {
  const item = pr({
    author: "sam",
    review: "changes",
    checks: { passed: 0, total: 1, state: "fail" },
  });
  const entries = groupMine({ requested: [item], reviewed: [item], assigned: [item] });
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ group: "needs", reason: "review-requested" });
});

test("the dedupe priority inside your own pull request: changes, failing checks, unresolved, ready", () => {
  const checks = { passed: 0, total: 1, state: "fail" as const };
  const mine = (over: Partial<BoardItem>) => placed("authored", pr(over));
  expect(mine({ review: "changes", checks, unresolved: 1 }).reason).toBe("changes-requested");
  expect(mine({ checks, unresolved: 1 }).reason).toBe("checks-failing");
  expect(mine({ unresolved: 1, review: "approved", merge: "ready" }).reason).toBe("unresolved");
  // A draft isn't "changes requested" or "ready", but its failing checks still need you.
  expect(mine({ state: "draft", review: "changes" }).reason).toBe("draft");
  expect(mine({ state: "draft", checks }).reason).toBe("checks-failing");
  // Approved but a check is pending: waiting for it, not ready.
  expect(
    mine({ review: "approved", merge: "ready", checks: { passed: 1, total: 2, state: "pending" } })
      .reason,
  ).toBe("checks-running");
});

test("your pull request that also appears under assigned is yours once", () => {
  const item = pr({ checks: { passed: 1, total: 1, state: "pass" } });
  const entries = groupMine({ assigned: [item], authored: [item] });
  expect(entries).toMatchObject([{ group: "waiting", reason: "in-review" }]);
});

test("toggling 'your pull requests' off: your own pull request that is assigned to you is just assigned", () => {
  expect(groupMine({ assigned: [pr()] })).toMatchObject([{ group: "needs", reason: "assigned" }]);
});

test("each group is newest update first; groups come in the plan's order", () => {
  const entries = groupMine({
    assigned: [
      boardItem({ number: 1, updated: 10 }),
      boardItem({ number: 2, updated: 30 }),
      boardItem({ number: 3, updated: 20 }),
    ],
    authored: [pr({ number: 4, updated: 5 }), pr({ number: 5, updated: 50 })],
    reviewed: [
      pr({ number: 6, updated: 7, viewerReview: "approved" }),
      pr({ number: 7, updated: 9, viewerReview: "approved" }),
    ],
    done: [boardItem({ number: 8, state: "closed", closed: 100, updated: 1 })],
  });
  expect(entries.map((entry) => [entry.group, entry.item.number])).toEqual([
    ["needs", 2],
    ["needs", 3],
    ["needs", 1],
    ["waiting", 5],
    ["waiting", 4],
    ["approved", 7],
    ["approved", 6],
    ["shipped", 8],
  ]);
});

test("shipped is by the time it shipped, and a merged pull request nests under the issue it closes", () => {
  const entries = groupMine({
    done: [
      boardItem({ number: 675, state: "closed", closed: 300, updated: 1 }),
      boardItem({ number: 600, state: "closed", closed: 100, updated: 999 }),
    ],
    merged: [
      pr({ number: 680, state: "merged", closed: 290, closes: ["Acme/Widget#675"] }),
      pr({ number: 679, state: "merged", closed: 295, closes: ["acme/widget#675"] }),
      pr({ number: 650, state: "merged", closed: 200, closes: ["acme/widget#1"] }),
      pr({ number: 640, state: "merged", closed: 400 }),
    ],
  });
  expect(entries.map((entry) => [entry.item.number, entry.parent ?? null])).toEqual([
    [640, null],
    [675, null],
    [679, "acme/widget#675"],
    [680, "acme/widget#675"],
    [650, null],
    [600, null],
  ]);
  expect(entries.every((entry) => entry.group === "shipped")).toBe(true);
});

test("repoCount counts distinct repositories, ignoring case", () => {
  const entries = groupMine({
    assigned: [
      boardItem({ number: 1, repo: "Acme/Widget" }),
      boardItem({ number: 2, repo: "acme/widget" }),
      boardItem({ number: 3, repo: "other/repo" }),
    ],
  });
  expect(repoCount(entries)).toBe(2);
});

// ---- only the listed owners' items ----

const harness = fakeGhHarness();
beforeEach(() => {
  clearWorkCache();
  resetProjectScope();
});
afterEach(async () => {
  await cleanupBoardSettings();
  await harness.cleanup();
});

const MIDNIGHT = Date.UTC(2026, 11, 16, 21, 0, 0);
const closedAt = "2026-12-17T08:00:00Z";
// Items of two owners in every search, so every group and the Today rail have both.
const BOTH = {
  login: "octo",
  mine: {
    assigned: [
      issueNode({ number: 1, repo: "northwind/web", assignees: ["octo"] }),
      issueNode({ number: 2, repo: "harbor/api", assignees: ["octo"] }),
    ],
    authored: [
      prNode({
        number: 3,
        repo: "northwind/web",
        author: "octo",
        checks: [{ name: "ci", conclusion: "FAILURE" }],
      }),
      prNode({
        number: 4,
        repo: "harbor/api",
        author: "octo",
        checks: [{ name: "ci", conclusion: "FAILURE" }],
      }),
    ],
    requested: [
      prNode({ number: 5, repo: "harbor/api", author: "sam" }),
      prNode({ number: 6, repo: "northwind/web", author: "sam" }),
    ],
    merged: [
      prNode({ number: 7, repo: "harbor/api", author: "octo", state: "MERGED" }),
      prNode({ number: 8, repo: "northwind/web", author: "octo", state: "MERGED" }),
    ],
    done: [
      issueNode({ number: 9, repo: "harbor/api", state: "CLOSED", closedAt, assignees: ["octo"] }),
      issueNode({
        number: 10,
        repo: "northwind/web",
        state: "CLOSED",
        closedAt,
        assignees: ["octo"],
      }),
    ],
  },
};
const ownersOf = (answer: { entries: { item: { repo: string } }[] }) => [
  ...new Set(answer.entries.map((entry) => entry.item.repo.split("/")[0])),
];

test("with the owners unset both owners' items are in every group; set to one, only that owner's are", async () => {
  const gh = await harness.install(BOTH);
  const all = await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(ownersOf(all).toSorted()).toEqual(["harbor", "northwind"]);
  expect(all.entries.map((entry) => entry.item.number).toSorted((a, b) => a - b)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
  ]);
  expect(all.repos).toBe(2);
  expect(gh.calls()[0]!.query).not.toContain("user:");

  await boardSettings("BOARD_OWNERS=northwind\n");
  const limited = await readMine(boardDeps(), { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  // Every group, the Today rail's shipped items and the count: northwind's alone.
  expect(ownersOf(limited)).toEqual(["northwind"]);
  expect(limited.entries.map((entry) => entry.item.number).toSorted((a, b) => a - b)).toEqual([
    1, 3, 6, 8, 10,
  ]);
  expect(new Set(limited.entries.map((entry) => entry.group))).toEqual(
    new Set(all.entries.map((entry) => entry.group)),
  );
  expect(limited.repos).toBe(1);
  // GitHub does the filtering: each of the six searches carries the qualifier.
  const query = gh.calls()[1]!.query;
  expect(query.match(/ user:northwind"/g)).toHaveLength(6);
});

test("the owners are part of the reading's key: a file change is answered by the new list once it is looked at", async () => {
  const gh = await harness.install(BOTH);
  const settings = await boardSettings("BOARD_OWNERS=northwind\n");
  const deps = boardDeps({ now: () => settings.clock.t });
  const read = () => readMine(deps, { since: MIDNIGHT }, DEFAULT_BOARD_SOURCES);
  expect(ownersOf(await read())).toEqual(["northwind"]);
  // Inside the minute: the cached reading, no new call.
  expect(ownersOf(await read())).toEqual(["northwind"]);
  expect(gh.ops()).toEqual(["BoardMine"]);
  await settings.change("BOARD_OWNERS=harbor\n");
  expect(ownersOf(await read())).toEqual(["harbor"]);
  await settings.change("");
  expect(ownersOf(await read()).toSorted()).toEqual(["harbor", "northwind"]);
  expect(gh.ops()).toEqual(["BoardMine", "BoardMine", "BoardMine"]);
  // Unset is v1's key exactly; a list is its own, in any order.
  expect(mineKey(MIDNIGHT, 3)).toBe("board:mine:" + MIDNIGHT + ":3");
  expect(mineKey(MIDNIGHT, 3, [])).toBe(mineKey(MIDNIGHT, 3));
  expect(mineKey(MIDNIGHT, 3, ["northwind"])).not.toBe(mineKey(MIDNIGHT, 3, ["harbor"]));
  expect(mineKey(MIDNIGHT, 3, ["northwind", "harbor"])).toBe(
    mineKey(MIDNIGHT, 3, ["harbor", "northwind"]),
  );
});

test("a kept reading is answered only for the owners it was read under", async () => {
  await harness.install(BOTH);
  const storage = memoryStorage();
  const settings = await boardSettings("BOARD_OWNERS=northwind\n");
  const first = await readMine(
    boardDeps({ now: () => settings.clock.t, keep: storage }),
    { since: MIDNIGHT },
    DEFAULT_BOARD_SOURCES,
  );
  await Bun.sleep(0);
  expect(ownersOf(first)).toEqual(["northwind"]);
  // A restart under the same owners shows the kept reading at once; under other owners it waits for GitHub.
  const same = await readMine(
    boardDeps({ now: () => settings.clock.t + 120_000, keep: storage }),
    { since: MIDNIGHT },
    DEFAULT_BOARD_SOURCES,
  );
  expect(same.stale).toBe(true);
  await settings.change("BOARD_OWNERS=harbor\n");
  const other = await readMine(
    boardDeps({ now: () => settings.clock.t, keep: storage }),
    { since: MIDNIGHT },
    DEFAULT_BOARD_SOURCES,
  );
  expect(other.stale).toBe(false);
  expect(ownersOf(other)).toEqual(["harbor"]);
});
