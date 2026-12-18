// What needs you on the device: promotion of linked items with open needs, the count's words and local midnight.
//   nsh test src/features/board/mine.test.ts
import { expect, test } from "nsh/test";
import type { BoardItem, MineEntry } from "@hoorse/protocol/board";
import { localMidnight, needsCount, needsYouText, promoteNeeds } from "./mine";
import { boardNavLabel } from "./nav-count";
import type { BoardSession } from "./sessions";

const NOW = Date.parse("2026-12-17T19:06:00Z");
const MIN = 60_000;

function item(ref: string, patch: Partial<BoardItem> = {}): BoardItem {
  const number = Number(ref.split("#")[1]);
  return {
    ref,
    kind: "pr",
    number,
    repo: ref.split("#")[0]!,
    title: `Item ${number}`,
    url: `https://github.com/${ref.replace("#", "/pull/")}`,
    state: "open",
    assignees: [],
    labels: [],
    comments: 0,
    updated: NOW - number * MIN,
    ...patch,
  };
}

const R = "rendair-ai/rendair-next-v1";
const entries: MineEntry[] = [
  { item: item(`${R}#702`, { updated: NOW - 42 * MIN, checks: { passed: 14, total: 15, state: "fail", failed: ["Vercel – rendair-next-v1"] } }), group: "needs", reason: "checks-failing" },
  { item: item(`${R}#691`, { kind: "issue", updated: NOW - 60 * MIN }), group: "waiting", reason: "waits-on", waitsOn: `${R}#702` },
  { item: item("godwit-email/godwit#1078", { updated: NOW - 3 * 24 * 60 * MIN }), group: "waiting", reason: "in-review" },
  { item: item(`${R}#701`, { author: "omernury" }), group: "approved", reason: "approved-by-you" },
  { item: item(`${R}#675`, { kind: "issue", state: "closed", closed: NOW - 7 * MIN }), group: "shipped", reason: "done" },
  { item: item(`${R}#680`, { state: "merged", closed: NOW - 100 * MIN }), group: "shipped", reason: "merged", parent: `${R}#675` },
  { item: item(`${R}#677`, { state: "merged", closed: NOW - 300 * MIN }), group: "shipped", reason: "merged", parent: `${R}#675` },
  { item: item(`${R}#676`, { state: "merged", closed: NOW - 200 * MIN }), group: "shipped", reason: "merged" },
];

function session(needs: { title: string; created: number }[]): BoardSession {
  return {
    hostId: "local",
    sessionId: "ses_691",
    title: "Rendair #671 - Move product into apps/app",
    folder: "/Users/me/rendair",
    running: false,
    updated: NOW,
    needs: needs.map((need, at) => ({ id: `need_${at}`, title: need.title, created: need.created, messageID: "m", callID: "c" })),
  };
}

test("an item a session links with open needs moves to Needs you, keeping its reason, with the newest need", () => {
  const linked = session([
    { title: "Older need", created: NOW - 90 * MIN },
    { title: "Set the Vercel project's Root Directory to apps/app", created: NOW - 35 * MIN },
  ]);
  // Refs match case-insensitively (the index is lower-cased).
  const index = new Map([[`${R}#691`.toLowerCase(), [linked]]]);
  const items = promoteNeeds(entries, index);
  const promoted = items.find((entry) => entry.entry.item.number === 691)!;
  expect(promoted.entry.group).toBe("needs");
  expect(promoted.entry.reason).toBe("waits-on");
  expect(promoted.need?.title).toBe("Set the Vercel project's Root Directory to apps/app");
  expect(needsCount(items)).toBe(2);
  // A session without open needs promotes nothing.
  expect(needsCount(promoteNeeds(entries, new Map([[`${R}#691`.toLowerCase(), [session([])]]])))).toBe(1);
});

test("one needs you, two need you: the words and the nav label say it alike", () => {
  expect(needsYouText(1)).toBe("1 needs you");
  expect(needsYouText(2)).toBe("2 need you");
  expect(boardNavLabel("Board", 1)).toBe("Board · 1 needs you");
  expect(boardNavLabel("Board", 4)).toBe("Board · 4 need you");
  expect(boardNavLabel("Board", 0)).toBe("Board");
  expect(boardNavLabel("Board", null)).toBe("Board");
});

test("local midnight is today's start", () => {
  const midnight = new Date(localMidnight(NOW));
  expect([midnight.getHours(), midnight.getMinutes()]).toEqual([0, 0]);
  expect(NOW - midnight.getTime() < 24 * 60 * MIN).toBe(true);
});
