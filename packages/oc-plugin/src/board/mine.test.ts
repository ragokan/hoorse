import { expect, test } from "bun:test";
import { boardItem } from "./fixtures";
import { groupMine, repoCount, type MineLists } from "./mine";
import type { BoardItem, MineGroup, MineReason } from "./shared";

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
