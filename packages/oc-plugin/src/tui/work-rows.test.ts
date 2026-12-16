import { expect, test } from "bun:test";
import { ageText, displayWidth, workSections, type Section } from "./work-rows";
import type { WorkRecord, WorkStateResponse } from "../work/shared";

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const lines = (sections: Section[]) =>
  sections.flatMap((section) => [
    section.title,
    ...section.rows.map((row) => row.segments.map((segment) => segment.text).join("")),
  ]);

function record(over: Partial<WorkRecord> = {}): WorkRecord {
  return { v: 1, sessionID: "ses_1", rev: 1, links: [], needs: [], ...over };
}

test("ages read now, minutes, hours and days", () => {
  expect(ageText(NOW, NOW)).toBe("now");
  expect(ageText(NOW - 59_000, NOW)).toBe("now");
  expect(ageText(NOW - 2 * 60_000, NOW)).toBe("2m");
  expect(ageText(NOW - 12 * 60_000, NOW)).toBe("12m");
  expect(ageText(NOW - 3 * 3600_000, NOW)).toBe("3h");
  expect(ageText(NOW - 2 * 86400_000, NOW)).toBe("2d");
});

test("display width counts CJK and emoji as two columns", () => {
  expect(displayWidth("abc")).toBe(3);
  expect(displayWidth("中文")).toBe(4);
  expect(displayWidth("😀")).toBe(2);
});

test("a full sidebar lays out Needs you, Links and Repositories in 36 columns", () => {
  const rec = record({
    needs: [
      {
        id: "need_1",
        title: "Pick the admin route slug",
        messageID: "m1",
        callID: "c1",
        created: NOW - 12 * 60_000,
      },
      {
        id: "need_2",
        title: "Permission · Review PR 2 of 3",
        messageID: "m2",
        callID: "c2",
        created: NOW - 2 * 60_000,
      },
    ],
    links: [
      { ref: "o/r#675", kind: "issue", title: "Better Auth reads", added: NOW },
      {
        ref: "o/r#677",
        kind: "pr",
        parent: "o/r#675",
        title: "Better Auth reads: The shared checks",
        added: NOW,
      },
      {
        ref: "o/r#679",
        kind: "pr",
        parent: "o/r#675",
        title: "Better Auth reads: The common kinds",
        added: NOW,
      },
      {
        ref: "o/r#680",
        kind: "pr",
        parent: "o/r#675",
        title: "Better Auth reads: Sign-in and admin search",
        added: NOW,
      },
    ],
  });
  const state: WorkStateResponse = {
    gh: "ok",
    links: {
      "o/r#675": {
        title: "Better Auth reads",
        state: "open",
        url: "https://x/675",
        fetched: NOW,
        stale: false,
      },
      "o/r#677": {
        title: "The shared checks",
        state: "open",
        url: "https://x/677",
        fetched: NOW,
        stale: false,
        checks: { passed: 9, total: 9, state: "pass" },
      },
      "o/r#679": {
        title: "The common kinds",
        state: "open",
        url: "https://x/679",
        fetched: NOW,
        stale: false,
        checks: { passed: 6, total: 9, state: "pending" },
      },
      "o/r#680": {
        title: "Sign-in and admin search",
        state: "open",
        url: "https://x/680",
        fetched: NOW,
        stale: false,
        checks: { passed: 8, total: 9, state: "fail" },
      },
    },
    repo: {
      kind: "checkouts",
      root: "rendair",
      shown: [
        {
          path: "/rendair/rendair-next-v1",
          name: "rendair-next-v1",
          rel: "rendair-next-v1",
          branch: "perf/x",
          upstream: null,
          ahead: 2,
          behind: 0,
          files: 6,
          added: 18,
          removed: 6,
        },
      ],
      others: [
        { path: "/rendair/a", name: "a", rel: "a", branch: null },
        { path: "/rendair/b", name: "b", rel: "b", branch: null },
        { path: "/rendair/c", name: "c", rel: "c", branch: null },
        { path: "/rendair/d", name: "d", rel: "d", branch: null },
        { path: "/rendair/e", name: "e", rel: "e", branch: null },
        { path: "/rendair/f", name: "f", rel: "f", branch: null },
      ],
    },
  };
  const out = lines(workSections({ sessionID: "ses_1", record: rec, state, now: NOW }));
  expect(out).toEqual([
    "Needs you",
    "● Pick the admin route slug      12m",
    "● Permission · Review PR 2 of 3   2m",
    "Links",
    "#675 Better Auth reads           0/3",
    "  #677 The shared checks       ● 9/9",
    "  #679 The common kinds        ◌ 6/9",
    "  #680 Sign-in and admin sear… ● 8/9",
    "Repositories in rendair",
    "rendair-next-v1 ↑2            +18 −6",
    "6 more",
  ]);
  for (const line of out) expect(displayWidth(line)).toBeLessThanOrEqual(36);
});

test('a checkout that lists worktrees gets a count row, the first three and "N more"; old data has none', () => {
  const base = {
    path: "/c/hoorse",
    name: "hoorse",
    rel: "hoorse",
    branch: "main",
    upstream: null,
    ahead: 0,
    behind: 0,
    files: 0,
    added: 0,
    removed: 0,
  };
  const wt = (name: string, ahead: number, files: number) => ({
    path: `/c/wt/${name}`,
    name,
    branch: name,
    ahead,
    files,
  });
  const draw = (shown: (typeof base)[]) =>
    lines(
      workSections({
        sessionID: "ses_1",
        record: null,
        state: {
          links: {},
          gh: "ok",
          repo: { kind: "checkouts", root: "coding", shown, others: [] },
        },
        now: NOW,
      }),
    );
  const out = draw([
    {
      ...base,
      worktrees: 46,
      worktreeList: [
        wt("font-weight", 0, 39),
        wt("bun-15", 4, 2),
        wt("tidy", 0, 0),
        wt("fourth", 0, 0),
      ],
    } as (typeof base)[number],
  ]);
  expect(out).toEqual([
    "Repositories in coding",
    "hoorse",
    "  46 worktrees",
    "  font-weight               39 files",
    "  bun-15                2 files · ↑4",
    "  tidy",
    "  43 more",
  ]);
  for (const line of out) expect(displayWidth(line)).toBeLessThanOrEqual(36);
  // An older plugin's answer has no worktree fields: one row, as before.
  expect(draw([base])).toEqual(["Repositories in coding", "hoorse"]);
});

test("a single repository lists its other worktrees under its rows", () => {
  const checkout = {
    path: "/c/hoorse",
    name: "hoorse",
    rel: ".",
    branch: "main",
    upstream: null,
    ahead: 0,
    behind: 0,
    files: 0,
    added: 0,
    removed: 0,
    worktrees: 1,
    worktreeList: [{ path: "/c/wt/a", name: "a", branch: "a", ahead: 1, files: 0 }],
  };
  const out = lines(
    workSections({
      sessionID: "ses_1",
      record: null,
      state: { links: {}, gh: "ok", repo: { kind: "tree", checkout } },
      now: NOW,
    }),
  );
  expect(out.slice(-2)).toEqual(["  1 other worktree", "  a                               ↑1"]);
});
