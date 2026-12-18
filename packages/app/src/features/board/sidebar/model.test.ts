// The sidebar section's rows, summary and visibility rule (PLAN-v2 §1.8): pure.
//   nsh test src/features/board/sidebar/model.test.ts
import { expect, test } from "nsh/test";
import type { BoardItem, BoardMineResponse, MineEntry, MineGroup, MineReason } from "@hoorse/protocol/board";
import type { BoardReading } from "../store";
import type { BoardSession } from "../sessions";
import { promoteNeeds } from "../mine";
import { sidebarModel, sidebarReason, sidebarSummary } from "./model";

const NOW = Date.parse("2026-12-17T19:06:00Z");
const MIN = 60_000;
const AURORA = "northwind/aurora";

function entry(number: number, group: MineGroup, reason: MineReason, ageMin = number, patch: Partial<BoardItem> = {}): MineEntry {
  return {
    group,
    reason,
    item: {
      ref: `${AURORA}#${number}`,
      kind: "pr",
      number,
      repo: AURORA,
      title: `Item ${number}`,
      url: `https://github.com/${AURORA}/pull/${number}`,
      state: "open",
      assignees: [],
      labels: [],
      comments: 0,
      updated: NOW - ageMin * MIN,
      ...patch,
    },
  };
}

function reading(entries: MineEntry[], patch: Partial<BoardMineResponse> = {}, failure: BoardReading<BoardMineResponse>["failure"] = null): BoardReading<BoardMineResponse> {
  return { hostId: "local", value: { gh: "ok", login: "demo-dev", fetched: NOW, stale: false, entries, repos: 1, ...patch }, failure, at: NOW, loading: false };
}

const NONE = new Map<string, readonly BoardSession[]>();
const model = (entries: MineEntry[], index = NONE) => sidebarModel(reading(entries), index);

test("hidden at 0, while unknown, outdated or unreadable", () => {
  expect(model([entry(1, "waiting", "in-review"), entry(2, "shipped", "merged")])).toBeNull();
  expect(sidebarModel(null, NONE)).toBeNull();
  expect(sidebarModel({ ...reading([entry(1, "needs", "checks-failing")]), value: null }, NONE)).toBeNull();
  expect(sidebarModel(reading([entry(1, "needs", "checks-failing")], { gh: "signed-out" }), NONE)).toBeNull();
  expect(sidebarModel(reading([entry(1, "needs", "checks-failing")], {}, { kind: "outdated" }), NONE)).toBeNull();
  // A failed refresh keeps showing the last reading.
  expect(sidebarModel(reading([entry(1, "needs", "checks-failing")], {}, { kind: "error", message: "502" }), NONE)?.total).toBe(1);
});

test("at most three rows, newest update first, and the rest counted", () => {
  const shown = model([1, 2, 3, 4, 5].map((number) => entry(number, "needs", "review-requested", 10 - number)))!;
  expect(shown.total).toBe(5);
  // Item 5 updated 5 minutes ago, item 1 nine.
  expect(shown.rows.map((row) => row.entry.item.number)).toEqual([5, 4, 3]);
  expect(shown.more).toBe(2);
  expect(sidebarSummary(shown)).toBe("2 more need you");
});

test("a linked session's open need moves its item to Needs you", () => {
  const session: BoardSession = { hostId: "local", sessionId: "ses_1", title: "Fix the redirect", folder: "/code/aurora", running: false, updated: NOW, needs: [{ id: "need_1", title: "Which API?", messageID: "msg_1", callID: "call_1", created: NOW - MIN }] };
  const index = new Map([[`${AURORA}#7`.toLowerCase(), [session]]]);
  const shown = model([entry(7, "waiting", "waits-on", 7, { kind: "issue" }), entry(8, "waiting", "in-review")], index)!;
  expect(shown.total).toBe(1);
  expect(shown.rows[0]!.entry.item.number).toBe(7);
  // What is left in Waiting counts there.
  expect(shown.waiting).toBe(1);
});

test("the summary names more, waiting and shipped, and leaves out the zero parts", () => {
  const entries = [
    ...[1, 2, 3, 4].map((number) => entry(number, "needs", "checks-failing")),
    ...[10, 11, 12].map((number) => entry(number, "waiting", "in-review")),
    entry(13, "approved", "approved-by-you"),
    ...[20, 21, 22, 23, 24].map((number) => entry(number, "shipped", "merged")),
  ];
  expect(sidebarSummary(model(entries)!)).toBe("1 more needs you · 4 waiting · 5 shipped today");
  expect(sidebarSummary(model(entries.slice(1))!)).toBe("4 waiting · 5 shipped today");
  expect(sidebarSummary(model(entries.slice(0, 2))!)).toBeNull();
  expect(sidebarSummary(model([entry(1, "needs", "checks-failing"), entry(2, "shipped", "done")])!)).toBe("1 shipped today");
});

test("the reason: GitHub's own words, red only for failing checks, and a session's need says so", () => {
  const failing = entry(1, "needs", "checks-failing", 1, { checks: { passed: 11, total: 12, state: "fail", failed: ["Deploy – aurora-web"] } });
  expect(sidebarReason({ entry: failing })).toEqual({ text: "Deploy – aurora-web failed", danger: true });
  expect(sidebarReason({ entry: entry(2, "needs", "review-requested") })).toEqual({ text: "review requested", danger: false });
  expect(sidebarReason({ entry: entry(3, "needs", "changes-requested") })).toEqual({ text: "changes requested", danger: false });
  const promoted = { entry: entry(4, "needs", "waits-on"), need: { title: "Which API?", created: NOW, session: {} as BoardSession } };
  expect(sidebarReason(promoted)).toEqual({ text: "session needs you", danger: false });
  // An item that is in Needs you by itself keeps its own reason when a session also waits on it.
  expect(sidebarReason({ ...promoted, entry: failing })).toEqual({ text: "Deploy – aurora-web failed", danger: true });
});

test("promoteNeeds is the one place a session's need moves an item", () => {
  expect(promoteNeeds([entry(1, "waiting", "in-review")], NONE)[0]!.entry.group).toBe("waiting");
});
