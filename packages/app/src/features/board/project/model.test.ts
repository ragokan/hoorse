// Project view model: grouping items into Status columns, folding the not-started ones into To Do, the Mine filter and
// the counts under each filter.
//   nsh test src/features/board/project/model.test.ts
import { expect, test } from "nsh/test";
import type { BoardColumn, BoardItem, BoardDraft, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import { columnMenu, expandValue, filterTotal, foldTodo, groupProject, isMine, isQuiet, isUnassigned, mergeExpanded, projectWho, QUIET_AFTER_MS, TODO_NAME, whoPref } from "./model";

const NOW = Date.parse("2026-12-17T19:06:00Z");
const HOUR = 60 * 60 * 1000;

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
  const grouped = groupProject(response(COLUMNS, items), "team", []);
  expect(grouped.map((c) => c.column.name)).toEqual(["Triage", "Todo", "Code Review"]);
  expect(grouped[0]!.items.map((e) => e.id)).toEqual(["b", "d"]);
  expect(grouped[1]!.items).toEqual([]);
  expect(grouped[2]!.items.map((e) => e.id)).toEqual(["a", "c"]);
  // Team counts come from the server columns; hidden is what the slice did not return.
  expect(grouped.map((c) => c.count)).toEqual([2, 0, 3]);
  expect(grouped[0]!.hidden).toBe(0);
  expect(grouped[2]!.hidden).toBe(1);
  // Show more asks for the options the response cut, and only those.
  expect(grouped.map((c) => c.expand)).toEqual([[], [], ["review"]]);
});

test("an expanded column returns whole: its hidden count is zero and it is marked expanded", () => {
  const done: BoardColumn[] = [{ option: "done", name: "Done", count: 5, mine: 2 }];
  const items = [1, 2, 3, 4, 5].map((n) => entry(`d${n}`, "done", item(n, { state: "closed", assignees: n === 1 ? ["ragokan"] : [] })));
  const grouped = groupProject(response(done, items), "team", [expandValue("done")]);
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
  const grouped = groupProject(response(columns, items), "team", [expandValue(null)]);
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
  const grouped = groupProject(response(COLUMNS, items), "mine", []);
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
  expect(filterTotal(COLUMNS, "team")).toBe(5);
  expect(filterTotal(COLUMNS, "mine")).toBe(2);
  // A plugin before the Not assigned count answers none, so there is no total to show.
  expect(filterTotal(COLUMNS, "unassigned")).toBeNull();
  expect(filterTotal(COUNTED, "unassigned")).toBe(8);
});

const COUNTED: BoardColumn[] = [
  { option: "triage", name: "Triage", color: "GRAY", count: 2, mine: 1, unassigned: 1 },
  { option: "todo", name: "Todo", color: "GRAY", count: 0, mine: 0, unassigned: 0 },
  { option: "review", name: "Code Review", color: "PURPLE", count: 9, mine: 1, unassigned: 7 },
];
const UNASSIGNED_ITEMS = [
  entry("assigned", "review", item(691, { assignees: ["ragokan"] })),
  entry("issue", "review", item(584, { author: "ragokan", assignees: [] })),
  entry("my-pr", "triage", item(702, { kind: "pr", author: "ragokan", assignees: [] })),
  entry("other", "triage", item(433, { assignees: ["miller-rendair"] })),
  entry("draft", "review", { kind: "draft", title: "Draft", updated: NOW, assignees: [] }),
];

test("Not assigned keeps the cards with no assignee (an issue's card follows the issue) and takes the server's counts", () => {
  const grouped = groupProject(response(COUNTED, UNASSIGNED_ITEMS), "unassigned", []);
  expect(grouped.map((c) => c.items.map((e) => e.id))).toEqual([["my-pr"], [], ["issue", "draft"]]);
  // The server's count, not the loaded cards': Code Review has 5 more than it sent.
  expect(grouped.map((c) => c.count)).toEqual([1, 0, 7]);
  expect(grouped[2]!.hidden).toBe(5);
  expect(isUnassigned(UNASSIGNED_ITEMS[0]!)).toBe(false);
  // To Do sums the options' unassigned counts, as it does Team and Mine.
  const todo = foldTodo(grouped)[0]!;
  expect(todo.column).toMatchObject({ name: TODO_NAME, unassigned: 1 });
});

test("from a plugin without the count, Not assigned counts the loaded cards and offers no Show more", () => {
  const grouped = groupProject(response(COLUMNS, UNASSIGNED_ITEMS), "unassigned", []);
  expect(grouped.map((c) => c.count)).toEqual([1, 0, 2]);
  expect(grouped.every((c) => c.hidden === 0)).toBe(true);
  expect("unassigned" in foldTodo(grouped)[0]!.column).toBe(false);
});

test("the saved filter: true is Mine, false Team, \"unassigned\" Not assigned, and each saves back as it was", () => {
  expect(projectWho(true)).toBe("mine");
  expect(projectWho(false)).toBe("team");
  expect(projectWho("unassigned")).toBe("unassigned");
  for (const who of ["mine", "team", "unassigned"] as const) expect(projectWho(whoPref(who))).toBe(who);
  expect(whoPref("mine")).toBe(true);
  expect(whoPref("team")).toBe(false);
});

test("quiet marks items updated more than 14 days ago", () => {
  expect(isQuiet(NOW, NOW)).toBe(false);
  expect(isQuiet(NOW - QUIET_AFTER_MS, NOW)).toBe(false);
  expect(isQuiet(NOW - QUIET_AFTER_MS - 1, NOW)).toBe(true);
  expect(isQuiet(NOW - 15 * 24 * 60 * 60 * 1000, NOW)).toBe(true);
});
test("a column's … menu: Show all N only while some are hidden, and Open on GitHub", () => {
  const grouped = groupProject(response(COLUMNS, [entry("a", "review", item(691))]), "team", []);
  const review = grouped[2]!;
  expect(columnMenu(review)).toEqual([
    { id: "show-all", label: "Show all 3" },
    { id: "github", label: "Open on GitHub" },
  ]);
  expect(columnMenu(grouped[1]!)).toEqual([{ id: "github", label: "Open on GitHub" }]);
  expect(columnMenu({ ...review, expanded: true, hidden: 0 })).toEqual([{ id: "github", label: "Open on GitHub" }]);
});

// A team's project: four not-started options, then the work, then No Status.
const TEAM: BoardColumn[] = [
  { option: "triage", name: "Triage", color: "GRAY", count: 4, mine: 1 },
  { option: "backlog", name: "Backlog", color: "RED", count: 60, mine: 2 },
  { option: "planning", name: "Next Sprint Planning", color: "YELLOW", count: 1, mine: 0 },
  { option: "todo", name: "Todo", color: "GRAY", count: 0, mine: 0 },
  { option: "progress", name: "In Progress", color: "BLUE", count: 2, mine: 1 },
  { option: "review", name: "Code Review", color: "PURPLE", count: 3, mine: 1 },
  { option: "done", name: "Done", color: "GREEN", count: 5, mine: 2 },
  { option: null, name: "No Status", count: 1, mine: 0 },
];

/** The slice an answer returns: Triage's two newest of four, Backlog's one of sixty, and the rest. */
const SLICE = [
  entry("t1", "triage", item(1, { updated: NOW - 3 * HOUR, assignees: ["ragokan"] })),
  entry("t2", "triage", item(2, { updated: NOW - 5 * HOUR })),
  entry("b1", "backlog", item(3, { updated: NOW - 1 * HOUR, assignees: ["ragokan"] })),
  entry("p1", "planning", item(4, { updated: NOW - 2 * HOUR })),
  entry("i1", "progress", item(5)),
];

const names = (columns: ReturnType<typeof foldTodo>) => columns.map((c) => c.column.name);

test("the not-started options fold into one To Do column where the first stood, newest card first, counts summed", () => {
  const folded = foldTodo(groupProject(response(TEAM, SLICE), "team", []));
  expect(names(folded)).toEqual([TODO_NAME, "In Progress", "Code Review", "Done", "No Status"]);
  const todo = folded[0]!;
  expect(todo.items.map((e) => e.id)).toEqual(["b1", "p1", "t1", "t2"]);
  // Team: 4 + 60 + 1 + 0 cards, 4 of them in hand; the column keeps the first option's id and colour.
  expect([todo.count, todo.hidden]).toEqual([65, 61]);
  expect(todo.column).toMatchObject({ option: "triage", name: "To Do", color: "GRAY", count: 65, mine: 3 });
  expect(todo.folded!.map((c) => c.name)).toEqual(["Triage", "Backlog", "Next Sprint Planning", "Todo"]);
  // The other columns are the same models.
  expect(folded.slice(1).map((c) => c.items.map((e) => e.id))).toEqual([["i1"], [], [], []]);
  expect(folded.slice(1).every((c) => c.folded === undefined)).toBe(true);
  // Mine: the server's Mine counts, summed (1 + 2 + 0 + 0), over your two cards.
  const mine = foldTodo(groupProject(response(TEAM, SLICE), "mine", []))[0]!;
  expect(mine.items.map((e) => e.id)).toEqual(["b1", "t1"]);
  expect([mine.count, mine.hidden]).toEqual([3, 1]);
  expect(columnMenu(todo)).toEqual([
    { id: "show-all", label: "Show all 65" },
    { id: "github", label: "Open on GitHub" },
  ]);
});

test("Show more on To Do reads each folded option the response cut, and nothing is left hidden once it did", () => {
  const folded = foldTodo(groupProject(response(TEAM, SLICE), "team", []))[0]!;
  // Triage (2 of 4) and Backlog (1 of 60) were cut; Next Sprint Planning (1 of 1) and Todo (0) were not.
  expect(folded.expand).toEqual(["triage", "backlog"]);
  // One request per value, each returning its own column whole beside the others' slices.
  const triage = response(TEAM, [
    entry("t1", "triage", item(1, { updated: NOW - 3 * HOUR })),
    entry("t2", "triage", item(2, { updated: NOW - 5 * HOUR })),
    entry("t3", "triage", item(6, { updated: NOW - 6 * HOUR })),
    entry("t4", "triage", item(7, { updated: NOW - 7 * HOUR })),
    entry("b1", "backlog", item(3, { updated: NOW - 1 * HOUR })),
    entry("p1", "planning", item(4, { updated: NOW - 2 * HOUR })),
    entry("i1", "progress", item(5)),
  ]);
  const backlog = response(TEAM, [
    entry("t1", "triage", item(1, { updated: NOW - 3 * HOUR })),
    entry("t2", "triage", item(2, { updated: NOW - 5 * HOUR })),
    ...Array.from({ length: 60 }, (_, at) => entry(`b${at + 1}`, "backlog", item(100 + at, { updated: NOW - (1 + at) * HOUR }))),
    entry("p1", "planning", item(4, { updated: NOW - 2 * HOUR })),
    entry("i1", "progress", item(5)),
  ]);
  const merged = mergeExpanded([triage, backlog], ["triage", "backlog"]);
  const whole = foldTodo(groupProject(merged, "team", ["triage", "backlog"]));
  expect(names(whole)).toEqual([TODO_NAME, "In Progress", "Code Review", "Done", "No Status"]);
  expect(whole[0]!.items).toHaveLength(65);
  expect([whole[0]!.hidden, whole[0]!.expand]).toEqual([0, []]);
  expect(whole[0]!.expanded).toBe(true);
  // The other columns come from the first answer, once.
  expect(whole[1]!.items.map((e) => e.id)).toEqual(["i1"]);
  expect(columnMenu(whole[0]!)).toEqual([{ id: "github", label: "Open on GitHub" }]);
  // One answer is the answer.
  expect(mergeExpanded([triage], ["triage"])).toBe(triage);
  expect(mergeExpanded([triage], [])).toBe(triage);
});

test("which options fold: those before the first one that says work has begun, else the ones that say not started", () => {
  const folds = (...options: (string | null)[]) =>
    names(
      foldTodo(
        groupProject(
          response(
            options.map((name, at) => ({ option: name === null ? null : `o${at}`, name: name ?? "No Status", count: 0, mine: 0 })),
            [],
          ),
          "team",
          [],
        ),
      ),
    );
  // The team's own: everything before In Progress.
  expect(folds("Triage", "Backlog", "Next Sprint Planning", "Todo", "In Progress", "Done")).toEqual(["To Do", "In Progress", "Done"]);
  // Whatever they are called, as long as work hasn't begun.
  expect(folds("Ideas", "Ready", "Doing", "Done")).toEqual(["To Do", "Doing", "Done"]);
  expect(folds("Backlog", "Todo", "Code Review", "Done")).toEqual(["To Do", "Code Review", "Done"]);
  expect(folds("Not started", "Planned", "In progress", "Done")).toEqual(["To Do", "In progress", "Done"]);
  // With nothing that says work has begun, only the names that say not started.
  expect(folds("Icebox", "Backlog", "To do", "Shipped")).toEqual(["Icebox", "To Do", "Shipped"]);
  // A single option keeps its own name, and a project that starts at work has nothing to fold.
  expect(folds("Todo", "In Progress", "Done")).toEqual(["Todo", "In Progress", "Done"]);
  expect(folds("Backlog", "Shipped")).toEqual(["Backlog", "Shipped"]);
  expect(folds("In Progress", "Todo", "Backlog", "Done")).toEqual(["In Progress", "Todo", "Backlog", "Done"]);
  // No Status stays apart, wherever the answer lists it.
  expect(folds(null, "Triage", "Todo", "In Progress", "Done")).toEqual(["No Status", "To Do", "In Progress", "Done"]);
  expect(folds("Triage", "Todo", "In Progress", "Done", null)).toEqual(["To Do", "In Progress", "Done", "No Status"]);
});
