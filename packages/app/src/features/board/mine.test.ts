// My work on the device: promotion of linked items with open needs, the group order and nesting, and the Today rail.
//   nsh test src/features/board/mine.test.ts
import { expect, test } from "nsh/test";
import type { BoardItem, MineEntry } from "@hoorse/protocol/board";
import { localMidnight, mineRows, needsCount, needsYouText, promoteNeeds, rowReviewer, reasonText, todayEvents, todayTally, type MineItem, type TodayEvent } from "./mine";
import { boardNavLabel } from "./nav-count";
import type { BoardSession } from "./sessions";

const NOW = Date.parse("2026-12-17T19:06:00Z");
const MIN = 60_000;
/** "Today" starts 12 h before NOW, so the cases hold in any time zone. */
const SINCE = NOW - 12 * 60 * MIN;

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

test("groups come in order with counts; needs and waiting newest first; shipped PRs nest under the issue they close", () => {
  const rows = mineRows(promoteNeeds(entries, new Map()));
  const shape = rows.map((row) => (row.type === "header" ? `[${row.group} ${row.count}]` : `${row.nested ? "  " : ""}#${row.item.entry.item.number}`));
  expect(shape).toEqual([
    "[needs 1]",
    "#702",
    "[waiting 2]",
    "#691",
    "#1078",
    "[approved 1]",
    "#701",
    "[shipped 4]",
    "#675",
    "  #680",
    "  #677",
    "#676",
  ]);
  const waiting = rows.find((row) => row.type === "header" && row.group === "waiting");
  expect(waiting?.type === "header" ? waiting.oldest : 0).toBe(NOW - 3 * 24 * 60 * MIN);
  // An empty group has no header.
  expect(mineRows(promoteNeeds(entries.slice(0, 1), new Map())).map((row) => row.key)).toEqual(["header:needs", `item:${R}#702`]);
});

test("one needs you, two need you: the sidebar section, the rail's tally and the nav label say it alike", () => {
  expect(needsYouText(1)).toBe("1 needs you");
  expect(needsYouText(2)).toBe("2 need you");
  expect(boardNavLabel("Board", 1)).toBe("Board · 1 needs you");
  expect(boardNavLabel("Board", 4)).toBe("Board · 4 need you");
  expect(boardNavLabel("Board", 0)).toBe("Board");
  expect(boardNavLabel("Board", null)).toBe("Board");
});

test("a row's reviewer is the first user asked: a team (org/team) first in the list is skipped", () => {
  expect(rowReviewer({ requested: ["northwind/core-team", "sam"] })).toBe("sam");
  expect(rowReviewer({ requested: ["mira"] })).toBe("mira");
  expect(rowReviewer({ requested: ["northwind/core-team"] })).toBeUndefined();
  expect(rowReviewer({})).toBeUndefined();
});

test("reason words follow the plan's table", () => {
  expect(reasonText(entries[0]!)).toBe("Vercel – rendair-next-v1 failed");
  expect(reasonText(entries[2]!)).toBe("no review yet");
  expect(reasonText({ ...entries[2]!, item: { ...entries[2]!.item, requested: ["omernury"] } })).toBe("review required · requested from omernury");
  expect(reasonText({ ...entries[0]!, reason: "unresolved", item: { ...entries[0]!.item, unresolved: 2 } })).toBe("2 unresolved review threads");
  expect(reasonText(entries[3]!)).toBe("by omernury · you approved, not merged");
});

test("local midnight is today's start", () => {
  const midnight = new Date(localMidnight(NOW));
  expect([midnight.getHours(), midnight.getMinutes()]).toEqual([0, 0]);
  expect(NOW - midnight.getTime() < 24 * 60 * MIN).toBe(true);
});

test("the Today rail: merged, done and failing events and today's updates newest first, and the tally", () => {
  const items = promoteNeeds(entries, new Map());
  const events = todayEvents(items, SINCE);
  // #691 and #701 changed today with no other event: each gets a plain "updated".
  expect(events.map((event) => `${event.kind} #${event.number}`)).toEqual([
    "done #675",
    "failing #702",
    "updated #691",
    "merged #680",
    "merged #676",
    "merged #677",
    "updated #701",
  ]);
  expect(events[1]!.text).toBe("Vercel – rendair-next-v1 failed");
  expect(todayTally(items, SINCE)).toEqual({ merged: 3, done: 1, needs: 1 });
  // Nothing shipped before midnight counts.
  expect(todayTally(items, NOW)).toEqual({ merged: 0, done: 0, needs: 1 });
});
const NW = "northwind/aurora";
const ME = "demo-dev";
const line = (event: TodayEvent) => [event.lead, `#${event.number}`, event.text].filter(Boolean).join(" ");

test("the rail: reviews of your PRs since midnight, who merged, the project of a done item, and updates", () => {
  const items: MineItem[] = [
    {
      entry: {
        item: item(`${NW}#702`, {
          author: ME,
          updated: NOW - 30 * MIN,
          reviews: [
            { author: "tomas", bot: false, state: "approved", submitted: NOW - 20 * 60 * MIN },
            { author: "mira", bot: false, state: "commented", submitted: NOW - 60 * MIN },
          ],
        }),
        group: "waiting",
        reason: "in-review",
      },
    },
    {
      entry: {
        item: item(`${NW}#701`, {
          author: "mira",
          updated: NOW - 10 * MIN,
          viewerReview: "approved",
          reviews: [{ author: ME, bot: false, state: "approved", submitted: NOW - 90 * MIN }],
        }),
        group: "approved",
        reason: "approved-by-you",
      },
    },
    { entry: { item: item(`${NW}#691`, { kind: "issue", updated: NOW - 50 * MIN }), group: "needs", reason: "assigned" } },
    { entry: { item: item(`${NW}#640`, { kind: "issue", updated: NOW - 20 * 60 * MIN }), group: "needs", reason: "assigned" } },
    { entry: { item: item(`${NW}#680`, { author: ME, state: "merged", closed: NOW - 100 * MIN }), group: "shipped", reason: "merged" } },
    { entry: { item: item(`${NW}#679`, { author: "mira", state: "merged", closed: NOW - 110 * MIN }), group: "shipped", reason: "merged" } },
    {
      entry: {
        item: item(`${NW}#675`, { kind: "issue", state: "closed", closed: NOW - 7 * MIN, project: { status: "Done", title: "Aurora v2" } }),
        group: "shipped",
        reason: "done",
      },
    },
  ];
  const events = todayEvents(items, SINCE, ME);
  expect(events.map(line)).toEqual([
    "#675 moved to Done · Aurora v2",
    "mira updated #701 after you approved it",
    "#691 updated",
    "mira reviewed #702",
    "You merged #680",
    "#679 merged",
  ]);
  // A review before midnight, your own review and a PR that isn't yours give no review event.
  expect(events.some((event) => event.lead === "tomas reviewed")).toBe(false);
  expect(events.some((event) => event.lead === `${ME} reviewed`)).toBe(false);
});

test("the rail lists at most five plain updates, the newest", () => {
  const many: MineItem[] = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    entry: { item: item(`${NW}#${n}`, { kind: "issue", updated: NOW - n * MIN }), group: "needs", reason: "assigned" },
  }));
  expect(todayEvents(many, SINCE, ME).map((event) => event.number)).toEqual([1, 2, 3, 4, 5]);
});

test("a shipped issue counts its merged pull requests; your PR says so", () => {
  const issue = (closedBy: BoardItem["closedBy"]): MineEntry => ({ item: item(`${NW}#675`, { kind: "issue", state: "closed", closedBy }), group: "shipped", reason: "done" });
  const pr = (number: number, state: BoardItem["state"]) => ({ ref: `${NW}#${number}`, state });
  expect(reasonText(issue([pr(680, "merged"), pr(679, "merged"), pr(677, "merged")]))).toBe("3 of 3 pull requests merged");
  expect(reasonText(issue([pr(680, "merged"), pr(679, "closed")]))).toBe("1 of 2 pull requests merged");
  expect(reasonText(issue(undefined))).toBe("done");
  const mine: MineEntry = { item: item(`${NW}#688`, { author: ME, requested: ["tomas"] }), group: "waiting", reason: "in-review" };
  expect(reasonText(mine, ME)).toBe("your PR · review required · requested from tomas");
  expect(reasonText(mine, "someone")).toBe("review required · requested from tomas");
});
