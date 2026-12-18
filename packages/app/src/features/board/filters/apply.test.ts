// The device's filtering: My work (including a shipped pull request whose issue was filtered out), an older host's
// Project answer, and the Sessions board's and the pipeline's search.
//   nsh test src/features/board/filters/apply.test.ts
import { expect, test } from "nsh/test";
import type { BoardColumn, BoardDraft, BoardItem, BoardProjectItem, BoardProjectResponse, MineEntry } from "@hoorse/protocol/board";
import { mineRows, type MineItem } from "../mine";
import { filterMine, filterProject, filterPulls, filterSessions, trimFilter, type SessionSearch } from "./apply";

const NOW = Date.parse("2026-12-17T19:06:00Z");
const AURORA = "northwind/aurora";
const HARBOR = "northwind/harbor-api";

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

const mine = (entry: MineEntry): MineItem => ({ entry });

test("a read sends only the parts of the filter that ask for something", () => {
  expect(trimFilter({})).toEqual({});
  expect(trimFilter({ text: "  ", labels: [], assignees: [] })).toEqual({});
  expect(trimFilter({ text: " billing ", labels: [], assignees: ["@none"] })).toEqual({ text: "billing", assignees: ["@none"] });
  expect(trimFilter({ labels: ["bug"] })).toEqual({ labels: ["bug"] });
});

test("My work: the filter keeps the items that pass, and groups and counts follow it", () => {
  const items = [
    mine({ item: item(`${AURORA}#702`, { title: "Checkout totals", labels: ["bug"] }), group: "needs", reason: "checks-failing" }),
    mine({ item: item(`${AURORA}#691`, { kind: "issue", title: "Repository moves", labels: ["chore"] }), group: "waiting", reason: "waits-on" }),
    mine({ item: item(`${HARBOR}#1078`, { title: "Search debounce", labels: ["bug"], assignees: ["mira"] }), group: "waiting", reason: "checks-running" }),
  ];
  const rows = (filter: Parameters<typeof filterMine>[1]) => mineRows(filterMine(items, filter)).map((row) => (row.type === "header" ? `${row.group} ${row.count}` : row.item.entry.item.ref));
  expect(rows({})).toEqual(["needs 1", `${AURORA}#702`, "waiting 2", `${AURORA}#691`, `${HARBOR}#1078`]);
  expect(rows({ labels: ["BUG"] })).toEqual(["needs 1", `${AURORA}#702`, "waiting 1", `${HARBOR}#1078`]);
  expect(rows({ text: "harbor" })).toEqual(["waiting 1", `${HARBOR}#1078`]);
  expect(rows({ assignees: ["@none"], text: "#691" })).toEqual(["waiting 1", `${AURORA}#691`]);
  expect(rows({ text: "nothing like this" })).toEqual([]);
});

test("My work: a shipped pull request whose issue is filtered out shows at the top level, not nested", () => {
  const items = [
    mine({ item: item(`${AURORA}#675`, { kind: "issue", state: "closed", title: "Auth reads", closed: NOW - 60_000, labels: ["auth"] }), group: "shipped", reason: "done" }),
    mine({ item: item(`${AURORA}#680`, { state: "merged", title: "Auth reads, part 3", closed: NOW - 120_000, labels: ["bug"] }), group: "shipped", reason: "merged", parent: `${AURORA}#675` }),
  ];
  const nested = (filter: Parameters<typeof filterMine>[1]) => mineRows(filterMine(items, filter)).flatMap((row) => (row.type === "item" ? [[row.item.entry.item.number, row.nested]] : []));
  expect(nested({})).toEqual([[675, false], [680, true]]);
  expect(nested({ labels: ["bug"] })).toEqual([[680, false]]);
  expect(nested({ labels: ["auth"] })).toEqual([[675, false]]);
});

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

const card = (title: string, folder: string, links: SessionSearch["links"]): SessionSearch => ({ session: { title, folder }, links });

test("Sessions: every word matches the session title, its folder's name, or a link's ref or title; #n matches a link number", () => {
  const cards = [
    card("Move the product into apps/web", "/work/aurora", [{ ref: `${AURORA}#691`, title: "repository: the product moves", item: { title: "Repository moves into apps/web" } }]),
    card("Fix upload resume", "/work/harbor-api", [{ ref: `${HARBOR}#1129`, title: "Upload resume", item: null }]),
    card("Scratch", "/work/notes", []),
  ];
  const titles = (text: string) => filterSessions(cards, text).map((entry) => entry.session.title);
  expect(titles("")).toEqual(["Move the product into apps/web", "Fix upload resume", "Scratch"]);
  expect(titles("UPLOAD")).toEqual(["Fix upload resume"]);
  expect(titles("harbor-api")).toEqual(["Fix upload resume"]);
  expect(titles("aurora#691")).toEqual(["Move the product into apps/web"]);
  expect(titles("repository moves")).toEqual(["Move the product into apps/web"]);
  expect(titles("notes")).toEqual(["Scratch"]);
  expect(titles("#691")).toEqual(["Move the product into apps/web"]);
  expect(titles("#69")).toEqual([]);
  expect(titles("upload nothing")).toEqual([]);
});

test("Pull requests: the items' rule over each pull request's item", () => {
  const pulls = [
    { item: item(`${AURORA}#702`, { title: "Checkout totals", author: "mira" }), stage: "review" },
    { item: item(`${HARBOR}#1129`, { title: "Upload resume", labels: ["storage"] }), stage: "failing" },
  ];
  expect(filterPulls(pulls, "").length).toBe(2);
  expect(filterPulls(pulls, "mira").map((pull) => pull.item.number)).toEqual([702]);
  expect(filterPulls(pulls, "storage resume").map((pull) => pull.item.number)).toEqual([1129]);
  expect(filterPulls(pulls, "#702 totals").map((pull) => pull.item.number)).toEqual([702]);
  expect(filterPulls(pulls, "#1")).toEqual([]);
});
