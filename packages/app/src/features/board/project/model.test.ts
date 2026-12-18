// Project view model: grouping items into Status columns, the Mine filter and the counts under each filter.
//   nsh test src/features/board/project/model.test.ts
import { expect, test } from "nsh/test";
import type { BoardColumn, BoardItem, BoardDraft, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import { columnMenu, expandValue, filterTotal, groupProject, isMine, isQuiet, linkedCloser, mergedClosers, QUIET_AFTER_MS } from "./model";

const NOW = Date.parse("2026-12-17T19:06:00Z");

function item(number: number, overrides: Partial<BoardItem> = {}): BoardItem {
  return {
    ref: `rendair-ai/rendair-next-v1#${number}`,
    kind: "issue",
    number,
    repo: "rendair-ai/rendair-next-v1",
    title: `Item ${number}`,
    url: `https://github.com/rendair-ai/rendair-next-v1/issues/${number}`,
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: NOW - 60_000,
    ...overrides,
  };
}

function entry(id: string, option: string | null, value: BoardItem | BoardDraft): BoardProjectItem {
  return { id, option, item: value };
}

function response(columns: BoardColumn[], items: BoardProjectItem[]): BoardProjectResponse {
  return {
    gh: "ok",
    login: "ragokan",
    fetched: NOW,
    stale: false,
    scope: "ok",
    project: {
      id: "PVT_1",
      owner: "rendair-ai",
      number: 1,
      title: "Rendair v2",
      url: "https://github.com/orgs/rendair-ai/projects/1",
      statusField: "STATUS",
      canWrite: true,
    },
    columns,
    items,
    total: 5,
    truncated: false,
  };
}

const COLUMNS: BoardColumn[] = [
  { option: "triage", name: "Triage", color: "GRAY", count: 2, mine: 1 },
  { option: "todo", name: "Todo", color: "GRAY", count: 0, mine: 0 },
  { option: "review", name: "Code Review", color: "PURPLE", count: 3, mine: 1 },
];

test("grouping puts each item in its Status column in the field's order and keeps item order", () => {
  const items = [
    entry("a", "review", item(691, { assignees: ["ragokan"] })),
    entry("b", "triage", item(702, { kind: "pr", author: "omernury" })),
    entry("c", "review", item(688)),
    entry("d", "triage", item(387)),
  ];
  const grouped = groupProject(response(COLUMNS, items), false, null);
  expect(grouped.map((c) => c.column.name)).toEqual(["Triage", "Todo", "Code Review"]);
  expect(grouped[0]!.items.map((e) => e.id)).toEqual(["b", "d"]);
  expect(grouped[1]!.items).toEqual([]);
  expect(grouped[2]!.items.map((e) => e.id)).toEqual(["a", "c"]);
  // Team counts come from the server columns; hidden is what the slice did not return.
  expect(grouped.map((c) => c.count)).toEqual([2, 0, 3]);
  expect(grouped[0]!.hidden).toBe(0);
  expect(grouped[2]!.hidden).toBe(1);
});

test("an expanded column returns whole: its hidden count is zero and it is marked expanded", () => {
  const done: BoardColumn[] = [{ option: "done", name: "Done", count: 5, mine: 2 }];
  const items = [1, 2, 3, 4, 5].map((n) => entry(`d${n}`, "done", item(n, { state: "closed", assignees: n === 1 ? ["ragokan"] : [] })));
  const grouped = groupProject(response(done, items), false, expandValue("done"));
  expect(grouped[0]!.expanded).toBe(true);
  expect(grouped[0]!.hidden).toBe(0);
  expect(grouped[0]!.items).toHaveLength(5);
});

test("No Status is a column with a null option and expands as the empty string", () => {
  const columns: BoardColumn[] = [
    { option: null, name: "No Status", count: 1, mine: 0 },
    { option: "done", name: "Done", count: 0, mine: 0 },
  ];
  const items = [entry("n1", null, item(5))];
  expect(expandValue(null)).toBe("");
  const grouped = groupProject(response(columns, items), false, expandValue(null));
  expect(grouped[0]!.column.option).toBeNull();
  expect(grouped[0]!.items.map((e) => e.id)).toEqual(["n1"]);
  expect(grouped[0]!.expanded).toBe(true);
  expect(grouped[1]!.expanded).toBe(false);
});

test("Mine keeps your assigned items and the PRs you authored with no assignees; counts follow Mine", () => {
  const items = [
    entry("assigned", "review", item(691, { assignees: ["ragokan"] })),
    entry("assigned-other", "review", item(640, { author: "ragokan", assignees: ["vitor-rendair"] })),
    entry("authored-pr", "triage", item(702, { kind: "pr", author: "Ragokan", assignees: [] })),
    entry("authored-issue", "review", item(584, { kind: "issue", author: "ragokan", assignees: [] })),
    entry("other", "review", item(433, { assignees: ["miller-rendair"], author: "miller-rendair" })),
    entry("draft-mine", "triage", { kind: "draft", title: "Draft", updated: NOW, assignees: ["ragokan"] }),
    entry("draft-other", "triage", { kind: "draft", title: "Other draft", updated: NOW, assignees: [] }),
  ];
  const grouped = groupProject(response(COLUMNS, items), true, null);
  expect(grouped[0]!.items.map((e) => e.id)).toEqual(["authored-pr", "draft-mine"]);
  expect(grouped[1]!.items).toEqual([]);
  expect(grouped[2]!.items.map((e) => e.id)).toEqual(["assigned"]);
  // Mine counts come from the server's column.mine, not from counting the sliced items.
  expect(grouped.map((c) => c.count)).toEqual([1, 0, 1]);
  expect(grouped[2]!.hidden).toBe(0);
  expect(isMine(entry("x", "review", item(1, { assignees: ["Ragokan"] })), "ragokan")).toBe(true);
  expect(isMine(entry("x", "review", item(1, { kind: "pr", author: "ragokan", assignees: [] })), null)).toBe(false);
});

test("filter totals sum the Team or Mine counts across columns", () => {
  expect(filterTotal(COLUMNS, false)).toBe(5);
  expect(filterTotal(COLUMNS, true)).toBe(2);
});

test("quiet marks items updated more than 14 days ago", () => {
  expect(isQuiet(NOW, NOW)).toBe(false);
  expect(isQuiet(NOW - QUIET_AFTER_MS, NOW)).toBe(false);
  expect(isQuiet(NOW - QUIET_AFTER_MS - 1, NOW)).toBe(true);
  expect(isQuiet(NOW - 15 * 24 * 60 * 60 * 1000, NOW)).toBe(true);
});
test("a Done card names only the closing PRs that merged; an open issue's line prefers an open closing PR", () => {
  const merged = { ref: "northwind/aurora#686", state: "merged" as const };
  const closed = { ref: "northwind/aurora#685", state: "closed" as const };
  const open = { ref: "northwind/aurora#687", state: "open" as const };
  expect(mergedClosers(item(671, { state: "closed", closedBy: [merged, closed] })).map((pr) => pr.ref)).toEqual([merged.ref]);
  expect(mergedClosers(item(672, { state: "closed", closedBy: [closed] }))).toEqual([]);
  expect(mergedClosers(item(673, { state: "closed" }))).toEqual([]);
  expect(linkedCloser(item(674, { closedBy: [closed, open, merged] }))?.ref).toBe(open.ref);
  expect(linkedCloser(item(675, { closedBy: [closed, merged] }))?.ref).toBe(merged.ref);
  expect(linkedCloser(item(676))).toBeUndefined();
});

test("a column's … menu: Show all N only while some are hidden, and Open on GitHub", () => {
  const grouped = groupProject(response(COLUMNS, [entry("a", "review", item(691))]), false, null);
  const review = grouped[2]!;
  expect(columnMenu(review)).toEqual([
    { id: "show-all", label: "Show all 3" },
    { id: "github", label: "Open on GitHub" },
  ]);
  expect(columnMenu(grouped[1]!)).toEqual([{ id: "github", label: "Open on GitHub" }]);
  expect(columnMenu({ ...review, expanded: true, hidden: 0 })).toEqual([{ id: "github", label: "Open on GitHub" }]);
});
