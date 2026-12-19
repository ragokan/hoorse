// The Table's rules: group order, default folding, the flat rows under Mine and Team with each issue's pull requests
// under it, the row height and the pull request, checks and review cells.
//   nsh test src/features/board/project/table-model.test.ts
import { expect, test } from "nsh/test";
import type { BoardColumn, BoardDraft, BoardItem, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import {
  childPull,
  defaultFolded,
  diffCell,
  foldKey,
  pullBoardItem,
  reviewCell,
  rowPeople,
  rowPull,
  tableRowClass,
  tableRowHeight,
  tableRows,
  type TableRow,
} from "./table-model";
import { groupProject } from "./model";

const NOW = Date.parse("2026-12-18T10:00:00Z");
const HOUR = 60 * 60 * 1000;

function item(number: number, overrides: Partial<BoardItem> = {}): BoardItem {
  return {
    ref: `northwind/aurora#${number}`,
    kind: "issue",
    number,
    repo: "northwind/aurora",
    title: `Item ${number}`,
    url: `https://github.com/northwind/aurora/issues/${number}`,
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
    login: "mira",
    fetched: NOW,
    stale: false,
    scope: "ok",
    project: { id: "PVT_1", owner: "northwind", number: 1, title: "Aurora v2", url: "https://github.com/orgs/northwind/projects/1", statusField: "STATUS", canWrite: true },
    columns,
    items,
    total: items.length,
    truncated: false,
  };
}

const COLUMNS: BoardColumn[] = [
  { option: "triage", name: "Triage", color: "GRAY", count: 2, mine: 1 },
  { option: "todo", name: "Todo", color: "GRAY", count: 0, mine: 0 },
  { option: "review", name: "Code Review", color: "PURPLE", count: 2, mine: 1 },
  { option: "done", name: "Done", color: "GREEN", count: 2, mine: 1 },
  { option: null, name: "No Status", count: 1, mine: 0 },
];

const ITEMS = [
  entry("a", "review", item(691, { assignees: ["mira"] })),
  entry("b", "triage", item(702, { kind: "pr", author: "omar" })),
  entry("c", "review", item(688)),
  entry("d", "triage", item(387, { assignees: ["mira"] })),
  entry("e", "done", item(300, { state: "closed", assignees: ["mira"] })),
  entry("f", "done", item(301, { state: "closed" })),
  entry("g", null, item(12)),
];

const kinds = (rows: TableRow[]) =>
  rows.map((row) => (row.type === "group" ? `g:${row.name}` : row.type === "more" ? `m:${row.name}` : row.type === "pull" ? `p:${row.pull.ref}` : `i:${row.entry.id}`));

test("groups run in the Status field's order, the not-started options are one To Do group, and No Status comes last, even when the answer lists it early", () => {
  const shuffled = [COLUMNS[4]!, ...COLUMNS.slice(0, 4)];
  const rows = tableRows(response(shuffled, ITEMS), "team", new Map([["done", false]]));
  const groups = rows.filter((row) => row.type === "group").map((row) => (row as Extract<TableRow, { type: "group" }>).name);
  expect(groups).toEqual(["To Do", "Code Review", "Done", "No Status"]);
});

test("a No Status group with nothing in it is left out", () => {
  const columns = COLUMNS.map((column) => (column.option === null ? { ...column, count: 0, mine: 0 } : column));
  const rows = tableRows(response(columns, ITEMS.slice(0, 6)), "team", new Map());
  expect(rows.some((row) => row.type === "group" && row.option === null)).toBe(false);
});

test("a group starts folded when it is Done (any case) or every item in it is closed; an empty group stays open", () => {
  const grouped = groupProject(response(COLUMNS, ITEMS), "team", []);
  const folded = Object.fromEntries(grouped.map((column) => [column.column.name, defaultFolded(column)]));
  expect(folded).toEqual({ Triage: false, Todo: false, "Code Review": false, Done: true, "No Status": false });
  const shouting = groupProject(response([{ option: "x", name: "DONE", count: 1, mine: 0 }], [entry("x1", "x", item(1))]), "team", []);
  expect(defaultFolded(shouting[0]!)).toBe(true);
  const closed = groupProject(
    response([{ option: "shipped", name: "Shipped", count: 2, mine: 0 }], [entry("s1", "shipped", item(2, { state: "closed" })), entry("s2", "shipped", item(3, { state: "merged", kind: "pr" }))]),
    "team",
    [],
  );
  expect(defaultFolded(closed[0]!)).toBe(true);
  const mixed = groupProject(
    response([{ option: "m", name: "Shipping", count: 2, mine: 0 }], [entry("m1", "m", item(4, { state: "closed" })), entry("m2", "m", item(5))]),
    "team",
    [],
  );
  expect(defaultFolded(mixed[0]!)).toBe(false);
});

test("a folded group is its header alone; the user's fold wins over the default either way", () => {
  const rows = tableRows(response(COLUMNS, ITEMS), "team", new Map());
  expect(kinds(rows)).toEqual(["g:To Do", "i:b", "i:d", "g:Code Review", "i:a", "i:c", "g:Done", "g:No Status", "i:g"]);
  const open = tableRows(response(COLUMNS, ITEMS), "team", new Map([[foldKey("done"), false], [foldKey("triage"), true]]));
  expect(kinds(open)).toEqual(["g:To Do", "g:Code Review", "i:a", "i:c", "g:Done", "i:e", "i:f", "g:No Status", "i:g"]);
});

test("a group's count follows Mine and Team, and Show N more asks for the rest of what the answer cut", () => {
  const cut = [{ option: "review", name: "Code Review", color: "PURPLE", count: 53, mine: 4 }];
  const items = [entry("a", "review", item(1, { assignees: ["mira"] })), entry("b", "review", item(2))];
  const team = tableRows(response(cut, items), "team", new Map());
  expect(team[0]).toMatchObject({ type: "group", count: 53, folded: false });
  expect(team.at(-1)).toMatchObject({ type: "more", hidden: 51, expand: ["review"], name: "Code Review" });
  const mine = tableRows(response(cut, items), "mine", new Map());
  expect(mine[0]).toMatchObject({ type: "group", count: 4 });
  expect(kinds(mine)).toEqual(["g:Code Review", "i:a", "m:Code Review"]);
  expect(mine.at(-1)).toMatchObject({ hidden: 3 });
  // Whole: nothing more to ask for.
  const whole = tableRows(response([{ ...cut[0]!, count: 2 }], items), "team", new Map());
  expect(whole.some((row) => row.type === "more")).toBe(false);
});

test("your rows are marked in Team; every item row carries its group's name and colour", () => {
  const rows = tableRows(response(COLUMNS, ITEMS), "team", new Map());
  const items = rows.filter((row): row is Extract<TableRow, { type: "item" }> => row.type === "item");
  expect(items.map((row) => [row.entry.id, row.mine])).toEqual([["b", false], ["d", true], ["a", true], ["c", false], ["g", false]]);
  expect(items.find((row) => row.entry.id === "a")).toMatchObject({ status: "Code Review", color: "PURPLE" });
  // Under Mine the rows are all yours, and the model says so.
  const mine = tableRows(response(COLUMNS, ITEMS), "mine", new Map());
  expect(mine.filter((row) => row.type === "item").every((row) => (row as Extract<TableRow, { type: "item" }>).mine)).toBe(true);
});

test("the not-started options are one To Do group: each row keeps its own Status, newest first, and Show more reads each option the answer cut", () => {
  const columns: BoardColumn[] = [
    { option: "triage", name: "Triage", color: "GRAY", count: 4, mine: 1 },
    { option: "backlog", name: "Backlog", color: "RED", count: 60, mine: 2 },
    { option: "progress", name: "In Progress", color: "BLUE", count: 1, mine: 0 },
  ];
  const items = [
    entry("t1", "triage", item(1, { updated: NOW - 3 * HOUR })),
    entry("b1", "backlog", item(2, { updated: NOW - HOUR })),
    entry("i1", "progress", item(3)),
  ];
  const rows = tableRows(response(columns, items), "team", new Map());
  expect(kinds(rows)).toEqual(["g:To Do", "i:b1", "i:t1", "m:To Do", "g:In Progress", "i:i1"]);
  // The group's key and colour are the first option's; its count is the sum.
  expect(rows[0]).toMatchObject({ type: "group", key: "group:triage", option: "triage", name: "To Do", color: "GRAY", count: 64, folded: false });
  const statuses = rows.filter((row): row is Extract<TableRow, { type: "item" }> => row.type === "item").map((row) => [row.entry.id, row.status, row.color]);
  expect(statuses).toEqual([["b1", "Backlog", "RED"], ["t1", "Triage", "GRAY"], ["i1", "In Progress", "BLUE"]]);
  expect(rows[3]).toMatchObject({ type: "more", hidden: 62, expand: ["triage", "backlog"] });
  // The fold is kept by the group's first option, as the Board's To Do column is.
  expect(kinds(tableRows(response(columns, items), "team", new Map([[foldKey("triage"), true]])))).toEqual(["g:To Do", "g:In Progress", "i:i1"]);
});

test("a row is 40 pt at the default size (the primary line between the card's 10 pt padding) and grows with the Work card's text; touch never goes under 44", () => {
  expect(tableRowHeight(20, false)).toBe(40);
  expect(tableRowHeight(19.6, false)).toBe(40);
  expect(tableRowHeight(30, false)).toBe(50);
  expect(tableRowHeight(20, true)).toBe(44);
  expect(tableRowHeight(30, true)).toBe(50);
});

test("an issue's pull requests are rows under it, with its tint and their own cells; the issue's row has none and the count is cards", () => {
  const closers = [
    { ref: "northwind/aurora#640", state: "merged" as const, review: "approved" as const, author: "mira", title: "Plan upgrades, part 1" },
    {
      ref: "northwind/aurora#702",
      state: "open" as const,
      checks: { passed: 11, total: 12, state: "fail" as const, failed: ["build"] },
      review: "required" as const,
      title: "Move the product",
      added: 1351,
      removed: 30,
    },
  ];
  const issue = entry("i", "review", item(691, { assignees: ["mira"], closedBy: closers }));
  const pr = entry("p", "review", item(705, { kind: "pr", state: "open", checks: { passed: 3, total: 3, state: "pass" }, review: "approved", added: 4, removed: 1 }));
  const columns: BoardColumn[] = [{ option: "review", name: "Code Review", count: 2, mine: 1 }];
  const rows = tableRows(response(columns, [issue, pr]), "team", new Map());
  expect(rows.map((row) => (row.type === "pull" ? `p:${row.pull.ref}` : row.type === "item" ? `i:${row.entry.id}:${row.pulls}` : row.type))).toEqual([
    "group",
    "i:i:2",
    "p:northwind/aurora#640",
    "p:northwind/aurora#702",
    "i:p:0",
  ]);
  expect(rows[0]).toMatchObject({ type: "group", count: 2 });
  // A pull request follows its issue: tinted with it under Team, there with it under Mine.
  const pulls = rows.filter((row): row is Extract<TableRow, { type: "pull" }> => row.type === "pull");
  expect(pulls.map((row) => row.mine)).toEqual([true, true]);
  // A pull request's row knows its issue's page, which is on its host.
  expect(pulls.map((row) => row.issueUrl)).toEqual(Array(2).fill("https://github.com/northwind/aurora/issues/691"));
  expect(tableRows(response(columns, [issue, pr]), "mine", new Map()).filter((row) => row.type === "pull")).toHaveLength(2);
  // The cells: a pull request's own row and each child are their own; an issue's row and a draft's have none.
  expect(rowPull(pr)).toMatchObject({ ref: "northwind/aurora#705", state: "open", review: "approved", added: 4, removed: 1 });
  expect(rowPull(issue)).toBeNull();
  const draft: BoardDraft = { kind: "draft", title: "Spike", updated: NOW, assignees: [] };
  expect(rowPull(entry("d", "review", draft))).toBeNull();
  expect(childPull(closers[1]!)).toEqual({ ref: "northwind/aurora#702", state: "open", checks: closers[1]!.checks, review: "required", added: 1351, removed: 30 });
  expect(childPull(closers[0]!)).toEqual({ ref: "northwind/aurora#640", state: "merged", review: "approved" });
});
test("an issue's pull request has an item for its menu: the ref's repo and number, on its issue's host", () => {
  const pull = { ref: "northwind/aurora#702", state: "open" as const, author: "omar", title: "Move the product" };
  expect(pullBoardItem(pull, "https://github.com/northwind/aurora/issues/691")).toMatchObject({
    ref: "northwind/aurora#702",
    kind: "pr",
    number: 702,
    repo: "northwind/aurora",
    title: "Move the product",
    url: "https://github.com/northwind/aurora/pull/702",
    state: "open",
    author: "omar",
  });
  // Another host (GitHub Enterprise) and another repository; a plugin without titles shows the ref.
  expect(pullBoardItem({ ref: "northwind/api#9", state: "merged" }, "https://git.example.com/northwind/aurora/issues/691")).toMatchObject({
    number: 9,
    repo: "northwind/api",
    title: "northwind/api#9",
    url: "https://git.example.com/northwind/api/pull/9",
  });
  expect(pullBoardItem({ ref: "not a ref", state: "open" }, "https://github.com/a/b/issues/1")).toBeNull();
  expect(pullBoardItem(pull, "")).toBeNull();
});

test("the review cell: Draft, Approved (by you), Changes requested, Review required, No review; nothing once the pull request is finished", () => {
  const base = { ref: "northwind/aurora#702", number: null, state: "open" as const };
  expect(reviewCell({ ...base, state: "draft" })).toEqual({ label: "Draft", variant: "muted" });
  expect(reviewCell({ ...base, review: "approved" })).toEqual({ label: "Approved", variant: "success" });
  expect(reviewCell({ ...base, review: "approved", viewerReview: "approved" })).toEqual({ label: "Approved by you", variant: "success" });
  expect(reviewCell({ ...base, review: "changes" })).toEqual({ label: "Changes requested", variant: "error" });
  expect(reviewCell({ ...base, review: "required" })).toEqual({ label: "Review required", variant: "muted" });
  expect(reviewCell({ ...base, review: "none" })).toEqual({ label: "No review", variant: "muted" });
  expect(reviewCell(base)).toBeNull();
  expect(reviewCell({ ...base, state: "merged", review: "approved" })).toBeNull();
  expect(reviewCell({ ...base, state: "closed", review: "required" })).toBeNull();
});

test("the diff cell has thousands separators and a real minus, and is absent when the counts are unknown", () => {
  expect(diffCell({ added: 1351, removed: 30 })).toEqual({ added: "+1,351", removed: "−30" });
  expect(diffCell({ added: 12, removed: 1_234_567 })).toEqual({ added: "+12", removed: "−1,234,567" });
  expect(diffCell({ added: 5 })).toEqual({ added: "+5", removed: "−0" });
  expect(diffCell({})).toBeNull();
});

test("the assignee cell: the assignees, else a pull request's author, else nobody", () => {
  expect(rowPeople(entry("a", "x", item(1, { assignees: ["mira", "omar"] })))).toEqual(["mira", "omar"]);
  expect(rowPeople(entry("b", "x", item(2, { kind: "pr", author: "omar" })))).toEqual(["omar"]);
  expect(rowPeople(entry("c", "x", item(3, { author: "omar" })))).toEqual([]);
  expect(rowPeople(entry("d", "x", { kind: "draft", title: "Spike", updated: NOW, assignees: ["mira"] }))).toEqual(["mira"]);
});

test("a group sits on surface1, and your rows are tinted under Team (and take the next step under the pointer), with none tinted under Mine", () => {
  const group: TableRow = { type: "group", key: "group:review", option: "review", name: "Code Review", count: 1, folded: false };
  const yours: TableRow = { type: "item", key: "item:a", entry: entry("a", "review", item(1)), status: "Code Review", mine: true, pulls: 0 };
  const theirs: TableRow = { ...yours, key: "item:b", mine: false };
  const pull: TableRow = { type: "pull", key: "pull:a", pull: { ref: "northwind/aurora#702", state: "open" }, mine: true, issueUrl: "https://github.com/northwind/aurora/issues/691" };
  const more: TableRow = { type: "more", key: "more:review", name: "Code Review", hidden: 3, expand: ["review"] };
  // The tint is the hover fill the table gives every row (`interaction-highlight`), so a tinted row's own hover is surface2.
  const TINT = "bg-interaction-highlight hover:bg-surface2";
  expect([group, yours, theirs, pull, more].map((row) => tableRowClass(row, "team"))).toEqual(["bg-surface1", TINT, "", TINT, ""]);
  expect([group, yours, pull].map((row) => tableRowClass(row, "mine"))).toEqual(["bg-surface1", "", ""]);
  expect([yours, theirs].map((row) => tableRowClass(row, "unassigned"))).toEqual([TINT, ""]);
});
