// The device's filtering: what a read sends, and an older host's Project answer.
//   nsh test src/features/board/filters/apply.test.ts
import { expect, test } from "nsh/test";
import type { BoardColumn, BoardDraft, BoardItem, BoardProjectItem, BoardProjectResponse } from "@hoorse/protocol/board";
import { filterProject, trimFilter } from "./apply";

const NOW = Date.parse("2026-12-17T19:06:00Z");
const AURORA = "northwind/aurora";

function item(ref: string, patch: Partial<BoardItem> = {}): BoardItem {
  const number = Number(ref.split("#")[1]);
  const repo = ref.split("#")[0]!;
  return {
    ref,
    kind: "pr",
    number,
    repo,
    title: `Item ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: NOW - number * 60_000,
    ...patch,
  };
}

function project(): BoardProjectResponse {
  const placed = (id: string, option: string | null, value: BoardItem | BoardDraft): BoardProjectItem => ({ id, option, item: value });
  const columns: BoardColumn[] = [
    { option: "todo", name: "Todo", count: 40, mine: 3 },
    { option: "done", name: "Done", count: 200, mine: 1 },
  ];
  return {
    gh: "ok",
    login: "octo",
    fetched: NOW,
    stale: false,
    scope: "ok",
    project: null,
    columns,
    items: [
      placed("a", "todo", item(`${AURORA}#1`, { kind: "issue", title: "Checkout totals", labels: ["bug"], assignees: ["octo"] })),
      placed("b", "todo", item(`${AURORA}#2`, { kind: "issue", title: "Refund flow", labels: ["feature"] })),
      placed("c", "done", item(`${AURORA}#3`, { kind: "issue", title: "Checkout redesign", labels: ["bug"], assignees: ["sam"] })),
      placed("d", "done", { kind: "draft", title: "Plan the checkout launch", updated: NOW, assignees: [] }),
    ],
    total: 240,
    truncated: false,
  };
}

test("a read sends only the parts of the filter that ask for something", () => {
  expect(trimFilter({})).toEqual({});
  expect(trimFilter({ text: "  ", labels: [], assignees: [] })).toEqual({});
  expect(trimFilter({ text: " billing ", labels: [], assignees: ["@none"] })).toEqual({ text: "billing", assignees: ["@none"] });
  expect(trimFilter({ labels: ["bug"] })).toEqual({ labels: ["bug"] });
});

test("an older host's Project answer is filtered on the device: items, column counts, mine and matched", () => {
  const answer = project();
  expect(filterProject(answer, {})).toBe(answer);
  const some = filterProject(answer, { text: "checkout" });
  expect(some.items.map((entry) => entry.id)).toEqual(["a", "c", "d"]);
  expect(some.columns.map((column) => [column.name, column.count, column.mine])).toEqual([["Todo", 1, 1], ["Done", 2, 0]]);
  expect(some.matched).toBe(3);
  expect(some.total).toBe(240);
  const labelled = filterProject(answer, { labels: ["bug"], assignees: ["sam"] });
  expect(labelled.items.map((entry) => entry.id)).toEqual(["c"]);
  expect(filterProject(answer, { text: "zzz" })).toMatchObject({ items: [], matched: 0 });
});
