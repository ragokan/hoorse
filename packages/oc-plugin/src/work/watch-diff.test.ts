import { expect, test } from "bun:test";
import type { LinkKind, LinkState, WatchEvent } from "./shared";
import {
  diffSnapshots,
  hasChanges,
  limitChanges,
  mergeChanges,
  readingToSnapshot,
  stillTrue,
  type WatchChanges,
  type WatchSnapshot,
} from "./watch-diff";

const ALL: WatchEvent[] = ["checks", "review", "comment", "merge", "close"];

function snap(over: Partial<WatchSnapshot> = {}): WatchSnapshot {
  return {
    state: "open",
    checks: "pending",
    failed: [],
    review: "required",
    status: null,
    comments: 2,
    lastCommentBy: "alice",
    passed: 3,
    total: 9,
    ...over,
    thread: over.thread ?? thread(over.comments ?? 2, over.lastCommentBy),
  };
}

/** `count` comments as a reading lists them, the newest by `last`. */
function thread(count: number, last: string | null | undefined): WatchSnapshot["thread"] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${index}`,
    by: index + 1 === count && last !== undefined ? last : "alice",
    made: index + 1,
    at: index + 1,
  }));
}

function diff(
  prev: Partial<WatchSnapshot> | null,
  next: Partial<WatchSnapshot>,
  events: WatchEvent[] = ALL,
  viewer: string | null = "ragokan",
  since?: number,
) {
  return diffSnapshots(prev === null ? null : snap(prev), snap(next), events, viewer, since);
}

function reading(
  over: { kind?: LinkKind; state?: Partial<LinkState>; comments?: number; by?: string | null } = {},
) {
  return {
    kind: over.kind ?? "pr",
    state: {
      title: "t",
      url: "u",
      fetched: 0,
      stale: false,
      state: "open",
      ...over.state,
    } satisfies LinkState,
    comments: over.comments ?? 0,
    lastCommentBy: over.by ?? null,
  };
}

test("a reading maps to a snapshot: draft is open, failed names are kept, issues have no checks", () => {
  expect(
    readingToSnapshot(
      reading({
        state: {
          state: "draft",
          checks: { passed: 7, total: 9, state: "fail", failed: ["Build", "Lint"] },
          review: "changes",
        },
        comments: 4,
        by: "alice",
      }),
    ),
  ).toEqual({
    state: "open",
    checks: "fail",
    failed: ["Build", "Lint"],
    review: "changes",
    status: null,
    comments: 4,
    lastCommentBy: "alice",
    passed: 7,
    total: 9,
    pending: 2,
  });
  // The project Status travels on pull requests and issues alike.
  expect(
    readingToSnapshot(
      reading({ kind: "issue", state: { project: { status: "Ready for review" } } }),
    ).status,
  ).toBe("Ready for review");
  expect(
    readingToSnapshot(
      reading({ state: { project: { status: "Code Review", title: "Rendair v2" } } }),
    ).status,
  ).toBe("Code Review");
  expect(readingToSnapshot(reading({ state: { state: "merged" } }))).toMatchObject({
    state: "merged",
    checks: null,
    review: null,
    failed: [],
    passed: 0,
    total: 0,
  });
  expect(readingToSnapshot(reading({ state: { state: "closed" } })).state).toBe("closed");
  // An issue never carries checks or a review even if the reading had them.
  expect(
    readingToSnapshot(
      reading({
        kind: "issue",
        state: { checks: { passed: 1, total: 1, state: "pass" }, review: "approved" },
      }),
    ),
  ).toMatchObject({ checks: null, review: null, total: 0 });
  // Failed names only travel with a failing state and never exceed three.
  expect(
    readingToSnapshot(
      reading({
        state: { checks: { passed: 0, total: 5, state: "pending", failed: ["Stale"] } },
      }),
    ).failed,
  ).toEqual([]);
  expect(
    readingToSnapshot(
      reading({
        state: { checks: { passed: 0, total: 5, state: "fail", failed: ["a", "b", "c", "d"] } },
      }),
    ).failed,
  ).toEqual(["a", "b", "c"]);
  expect(readingToSnapshot(reading({ comments: -3 })).comments).toBe(0);
  expect(readingToSnapshot(reading({ comments: Number.NaN })).comments).toBe(0);
});

test("the first reading is a baseline: nothing is reported for what already was", () => {
  const result = diff(null, {
    checks: "fail",
    failed: ["Build"],
    review: "approved",
    comments: 9,
  });
  expect(result).toEqual({ changes: {}, terminal: null });
});

test("a baseline that is already merged or closed ends the watch without a message", () => {
  expect(diff(null, { state: "merged" })).toEqual({ changes: {}, terminal: "merged" });
  expect(diff(null, { state: "closed" })).toEqual({ changes: {}, terminal: "closed" });
});

test("nothing changed: no changes", () => {
  expect(diff({}, {})).toEqual({ changes: {}, terminal: null });
});

test("checks: becoming pass or fail from another state reports once, never pending", () => {
  expect(diff({ checks: "pending" }, { checks: "pass", passed: 9, total: 9 }).changes).toEqual({
    checks: { state: "pass", failed: [], passed: 9, total: 9 },
  });
  expect(
    diff({ checks: "pending" }, { checks: "fail", failed: ["Build", "Lint"], passed: 7, total: 9 })
      .changes,
  ).toEqual({ checks: { state: "fail", failed: ["Build", "Lint"], passed: 7, total: 9 } });
  expect(diff({ checks: "pass" }, { checks: "fail", failed: ["e2e"] }).changes.checks?.state).toBe(
    "fail",
  );
  expect(diff({ checks: "fail" }, { checks: "pass" }).changes.checks?.state).toBe("pass");
  // From no checks at all (the run had not started) to a result is a change too.
  expect(diff({ checks: null }, { checks: "pass" }).changes.checks?.state).toBe("pass");
  // Same state again, and every move to pending or to none, report nothing.
  expect(diff({ checks: "pass" }, { checks: "pass", passed: 8 }).changes).toEqual({});
  expect(diff({ checks: "fail" }, { checks: "fail", failed: ["Other"] }).changes).toEqual({});
  expect(diff({ checks: "pass" }, { checks: "pending" }).changes).toEqual({});
  expect(diff({ checks: "fail" }, { checks: "pending" }).changes).toEqual({});
  expect(diff({ checks: "pass" }, { checks: null }).changes).toEqual({});
  expect(diff({ checks: "pending" }, { checks: "pending" }).changes).toEqual({});
});

test("a failed list is cut to three names", () => {
  expect(
    diff({ checks: "pending" }, { checks: "fail", failed: ["a", "b", "c", "d", "e"] }).changes
      .checks?.failed,
  ).toEqual(["a", "b", "c"]);
});

test("review: only approved and changes requested report, and only when they are new", () => {
  expect(diff({ review: "required" }, { review: "approved" }).changes).toEqual({
    review: "approved",
  });
  expect(diff({ review: "required" }, { review: "changes" }).changes).toEqual({
    review: "changes",
  });
  expect(diff({ review: "changes" }, { review: "approved" }).changes).toEqual({
    review: "approved",
  });
  expect(diff({ review: null }, { review: "approved" }).changes).toEqual({ review: "approved" });
  expect(diff({ review: "approved" }, { review: "approved" }).changes).toEqual({});
  expect(diff({ review: "approved" }, { review: "required" }).changes).toEqual({});
  expect(diff({ review: "approved" }, { review: "none" }).changes).toEqual({});
  expect(diff({ review: "changes" }, { review: null }).changes).toEqual({});
});

test("project status: a move between two Statuses reports under review for a pull request and comment for an issue", () => {
  expect(diff({ status: "Todo" }, { status: "Code Review" }).changes).toEqual({
    status: "Code Review",
  });
  expect(diff({ status: "Todo" }, { status: "Code Review" }, ["review"]).changes).toEqual({
    status: "Code Review",
  });
  // An issue can only watch comment and close.
  expect(diff({ status: "Todo" }, { status: "Done" }, ["comment", "close"]).changes).toEqual({
    status: "Done",
  });
  // Neither subscribed: nothing.
  expect(
    diff({ status: "Todo" }, { status: "Done" }, ["checks", "merge", "close"]).changes,
  ).toEqual({});
});

test("project status: same, first seen or cleared reports nothing", () => {
  expect(diff({ status: "Todo" }, { status: "Todo" }).changes).toEqual({});
  // Added to a board, or the scope granted or lost between two reads, is not a move.
  expect(diff({ status: null }, { status: "Todo" }).changes).toEqual({});
  expect(diff({ status: "Todo" }, { status: null }).changes).toEqual({});
  expect(diff(null, { status: "Todo" }).changes).toEqual({});
});

test("comment: a rise by someone else reports the added count and the newest author", () => {
  expect(diff({ comments: 2 }, { comments: 3, lastCommentBy: "bob" }).changes).toEqual({
    comments: { added: 1, by: "bob" },
  });
  expect(diff({ comments: 2 }, { comments: 5, lastCommentBy: "carol" }).changes).toEqual({
    comments: { added: 3, by: "carol" },
  });
  // The author can be unknown (a deleted account): still a comment, by nobody we can name.
  expect(diff({ comments: 0 }, { comments: 1, lastCommentBy: null }).changes).toEqual({
    comments: { added: 1, by: null },
  });
});

test("comment: one by the viewer never wakes the agent, whatever the case", () => {
  expect(diff({ comments: 2 }, { comments: 3, lastCommentBy: "ragokan" }).changes).toEqual({});
  expect(diff({ comments: 2 }, { comments: 3, lastCommentBy: "RagoKan" }).changes).toEqual({});
  // No known viewer: nothing to exclude.
  expect(
    diff({ comments: 2 }, { comments: 3, lastCommentBy: "ragokan" }, ALL, null).changes.comments,
  ).toEqual({ added: 1, by: "ragokan" });
});

test("comment: a count that stays or drops (a deleted comment) reports nothing", () => {
  expect(diff({ comments: 4 }, { comments: 4, lastCommentBy: "bob" }).changes).toEqual({});
  expect(diff({ comments: 4 }, { comments: 3, lastCommentBy: "bob" }).changes).toEqual({});
});

test("merge and close: a pull request that merges or closes unmerged, an issue that closes", () => {
  expect(diff({}, { state: "merged" })).toEqual({ changes: { merged: true }, terminal: "merged" });
  expect(diff({}, { state: "closed" })).toEqual({ changes: { closed: true }, terminal: "closed" });
  // A merged pull request is not also "closed": the two events are different.
  expect(diff({}, { state: "merged" }, ["close"])).toEqual({ changes: {}, terminal: "merged" });
  expect(diff({}, { state: "closed" }, ["merge"])).toEqual({ changes: {}, terminal: "closed" });
});

test("several changes at once all come out of one diff, and the terminal state too", () => {
  const result = diff(
    { checks: "pending", review: "required", comments: 1 },
    {
      state: "merged",
      checks: "pass",
      review: "approved",
      comments: 3,
      lastCommentBy: "alice",
      passed: 9,
      total: 9,
    },
  );
  expect(result.changes).toEqual({
    checks: { state: "pass", failed: [], passed: 9, total: 9 },
    review: "approved",
    comments: { added: 2, by: "alice" },
    merged: true,
  });
  expect(result.terminal).toBe("merged");
});

test("unsubscribed events are ignored, but a terminal state still ends the watch", () => {
  const next = {
    state: "merged" as const,
    checks: "fail" as const,
    failed: ["Build"],
    review: "changes" as const,
    comments: 5,
    lastCommentBy: "alice",
  };
  expect(diff({}, next, ["comment"])).toEqual({
    changes: { comments: { added: 3, by: "alice" } },
    terminal: "merged",
  });
  expect(diff({}, next, ["checks"]).changes).toEqual({
    checks: { state: "fail", failed: ["Build"], passed: 3, total: 9 },
  });
  expect(diff({}, next, ["review"]).changes).toEqual({ review: "changes" });
  expect(diff({}, next, ["merge"]).changes).toEqual({ merged: true });
  expect(diff({}, next, ["close"])).toEqual({ changes: {}, terminal: "merged" });
  expect(diff({}, next, [])).toEqual({ changes: {}, terminal: "merged" });
});

test("an issue watches comment and close", () => {
  const events: WatchEvent[] = ["comment", "close"];
  const issue = { checks: null, review: null, passed: 0, total: 0 } as const;
  expect(
    diffSnapshots(
      snap({ ...issue, comments: 1 }),
      snap({ ...issue, comments: 2, lastCommentBy: "bob", state: "closed" }),
      events,
      "ragokan",
    ),
  ).toEqual({
    changes: { comments: { added: 1, by: "bob" }, closed: true },
    terminal: "closed",
  });
});

test("mergeChanges keeps the newest checks and review, adds comments, and keeps merged sticky", () => {
  const first = {
    checks: { state: "fail" as const, failed: ["Build"], passed: 1, total: 2 },
    review: "changes" as const,
    comments: { added: 1, by: "alice" },
  };
  const later = {
    checks: { state: "pass" as const, failed: [], passed: 2, total: 2 },
    review: "approved" as const,
    comments: { added: 2, by: "bob" },
    merged: true as const,
  };
  expect(mergeChanges(first, later)).toEqual({
    checks: { state: "pass", failed: [], passed: 2, total: 2 },
    review: "approved",
    comments: { added: 3, by: "bob" },
    merged: true,
  });
  expect(mergeChanges({}, later)).toEqual(later);
  expect(mergeChanges(first, {})).toEqual(first);
  expect(mergeChanges({ merged: true }, { comments: { added: 1, by: null } })).toEqual({
    merged: true,
    comments: { added: 1, by: null },
  });
  expect(mergeChanges({ closed: true }, {})).toEqual({ closed: true });
  expect(mergeChanges({ status: "Todo" }, { status: "Code Review" })).toEqual({
    status: "Code Review",
  });
  expect(mergeChanges({ comments: { added: 1, by: "a" } }, { gone: true })).toEqual({
    comments: { added: 1, by: "a" },
    gone: true,
  });
});

test("hasChanges and limitChanges", () => {
  expect(hasChanges({})).toBe(false);
  expect(hasChanges({ review: "approved" })).toBe(true);
  expect(hasChanges({ merged: true })).toBe(true);
  expect(hasChanges({ status: "Done" })).toBe(true);
  expect(hasChanges({ closed: true })).toBe(true);
  expect(hasChanges({ comments: { added: 1, by: null } })).toBe(true);
  const all = {
    checks: { state: "pass" as const, failed: [], passed: 1, total: 1 },
    review: "approved" as const,
    comments: { added: 1, by: "a" },
    merged: true as const,
  };
  expect(limitChanges(all, ["review", "merge"])).toEqual({ review: "approved", merged: true });
  expect(limitChanges(all, [])).toEqual({});
  expect(limitChanges({ status: "Done" }, ["review"])).toEqual({ status: "Done" });
  expect(limitChanges({ status: "Done" }, ["comment"])).toEqual({ status: "Done" });
  expect(limitChanges({ status: "Done" }, ["checks", "merge", "close"])).toEqual({});
  expect(limitChanges({ closed: true }, ["close"])).toEqual({ closed: true });
  expect(limitChanges({ closed: true }, ["merge"])).toEqual({});
  // The watch ending for good is told whatever was subscribed, and alone it is a change.
  expect(hasChanges({ gone: true })).toBe(true);
  expect(limitChanges({ gone: true, review: "approved" }, ["comment"])).toEqual({ gone: true });
});

// 7.1: a result is news again when the rest of the checks settle, and on every new head.
test("checks: the remaining checks settling after a reported failure reports the final result", () => {
  expect(
    diff(
      { head: "a", checks: "fail", failed: ["lint"], pending: 1 },
      { head: "a", checks: "fail", failed: ["lint", "test"], pending: 0, passed: 7, total: 9 },
    ).changes,
  ).toEqual({ checks: { state: "fail", failed: ["lint", "test"], passed: 7, total: 9 } });
  // Still running: the first failure was told, nothing more until the end.
  expect(
    diff(
      { head: "a", checks: "fail", failed: ["lint"], pending: 2 },
      { head: "a", checks: "fail", failed: ["lint"], pending: 1 },
    ).changes,
  ).toEqual({});
});

test("checks: a new head with a final result reports, even the same result as before", () => {
  for (const checks of ["pass", "fail"] as const)
    expect(
      diff(
        { head: "a", checks, pending: 0 },
        { head: "b", checks, pending: 0, passed: 9, total: 9 },
      ).changes.checks?.state,
    ).toBe(checks);
  // A new head whose checks still run, with the old state: told when they finish.
  expect(
    diff({ head: "a", checks: "fail", pending: 0 }, { head: "b", checks: "fail", pending: 3 })
      .changes,
  ).toEqual({});
  expect(diff({ head: "a", checks: "pass" }, { head: "b", checks: null }).changes).toEqual({});
});

test("checks: a result still waiting to be sent is dropped once it is about an older head", () => {
  const waiting: WatchChanges = {
    checks: { state: "fail", failed: ["lint"], passed: 1, total: 2 },
  };
  const prev = snap({ head: "a", checks: "fail", pending: 0 });
  expect(stillTrue(waiting, prev, snap({ head: "b", checks: "pending", pending: 2 }))).toEqual({});
  expect(stillTrue(waiting, prev, snap({ head: "b", checks: null }))).toEqual({});
  // The same head running again (a re-run) makes the waiting result stale too.
  expect(stillTrue(waiting, prev, snap({ head: "a", checks: "pending", pending: 2 }))).toEqual({});
  expect(stillTrue(waiting, prev, snap({ head: "a", checks: "fail", pending: 0 }))).toEqual(
    waiting,
  );
  // A snapshot saved before heads were kept cannot say the head moved.
  expect(stillTrue(waiting, snap(), snap({ head: "b", checks: "fail" }))).toEqual(waiting);
});

// Snapshots saved before the head and the pending count were kept: no false report on the first
// reading after the update, and no real change lost.
test("checks: an older snapshot without a head or pending count", () => {
  const next = { head: "b", pending: 0, passed: 9, total: 9 } as const;
  const since = 1_000_000;
  // The same result, and nothing ran since the last reading: quiet.
  expect(
    diff(
      { checks: "pass", passed: 9 },
      { ...next, checks: "pass", ran: since - 1 },
      ALL,
      "ragokan",
      since,
    ).changes,
  ).toEqual({});
  // Checks started after the last reading are a new result, though the state reads the same.
  expect(
    diff(
      { checks: "pass", passed: 9 },
      { ...next, checks: "pass", ran: since + 1 },
      ALL,
      "ragokan",
      since,
    ).changes.checks?.state,
  ).toBe("pass");
  // Fewer failed names than three: the rest of the total were still running.
  expect(
    diff(
      { checks: "fail", failed: ["lint"], passed: 1, total: 3 },
      { ...next, checks: "fail", failed: ["lint"], passed: 2, total: 3 },
      ALL,
      "ragokan",
      since,
    ).changes.checks?.state,
  ).toBe("fail");
  expect(
    diff(
      { checks: "fail", failed: ["lint"], passed: 2, total: 3 },
      { ...next, checks: "fail", failed: ["lint"], passed: 2, total: 3 },
      ALL,
      "ragokan",
      since,
    ).changes,
  ).toEqual({});
});
