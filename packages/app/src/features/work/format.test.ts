// Pure tests of the Work card's display helpers.
//   nsh test src/features/work/format.test.ts
import { expect, test } from "nsh/test";
import type { LinkState, WorkLink } from "@hoorse/protocol/work";
import { branchPrStatus, linkStatus, prStatus, pullWords, statusText, watchLabel } from "./format";

test("an unwatched link has no Watching value", () => {
  expect(watchLabel(undefined)).toBeNull();
  expect(watchLabel([])).toBeNull();
});

test("the watch set reads in WATCH_EVENTS order, lower case, with comment as comments", () => {
  expect(watchLabel(["checks", "review", "merge"])).toBe("checks, review, merge");
  expect(watchLabel(["merge", "review", "checks"])).toBe("checks, review, merge");
  expect(watchLabel(["close", "comment"])).toBe("comments, close");
  expect(watchLabel(["close", "merge", "comment", "review", "checks"])).toBe("checks, review, comments, merge, close");
});

// The Links row's status: an issue's project Status, a pull request's state, review and failing checks (rendair-shaped data).
const base = { title: "t", url: "u", fetched: 0, stale: false } as const;
const pull = (over: Partial<LinkState>): LinkState => ({ ...base, state: "open", ...over });
const issue: WorkLink = { ref: "rendair/rendair#691", kind: "issue", title: "Billing", added: 0 };
const child: WorkLink = { ref: "rendair/rendair#702", kind: "pr", title: "Billing (#691)", added: 0, parent: issue.ref };
const states = (overrides: Record<string, LinkState>) => overrides;

test("a pull request reads its state: Draft, Ready, Review required, Changes requested, Approved, Merged, Closed", () => {
  expect(pullWords({ state: "draft" })).toBe("Draft");
  expect(pullWords({ state: "open" })).toBe("Ready");
  expect(pullWords({ state: "open", review: "none" })).toBe("Ready");
  expect(pullWords({ state: "open", review: "required" })).toBe("Review required");
  expect(pullWords({ state: "open", review: "changes" })).toBe("Changes requested");
  expect(pullWords({ state: "open", review: "approved" })).toBe("Approved");
  expect(pullWords({ state: "merged", review: "approved" })).toBe("Merged");
  expect(pullWords({ state: "closed", review: "changes" })).toBe("Closed");
});

test("failing checks join the words in a count; passing and pending ones do not, and a finished pull request has none", () => {
  const failing = { passed: 14, total: 15, state: "fail" as const, failed: ["Vercel"], failing: 1 };
  expect(pullWords({ state: "open", review: "changes", checks: failing })).toBe("Changes requested · 1 failing");
  expect(pullWords({ state: "draft", checks: { ...failing, failing: 4, failed: ["a", "b", "c"] } })).toBe("Draft · 4 failing");
  // An older plugin sends no count: the named checks, else one.
  expect(pullWords({ state: "open", checks: { passed: 0, total: 2, state: "fail", failed: ["a", "b"] } })).toBe("Ready · 2 failing");
  expect(pullWords({ state: "open", checks: { passed: 0, total: 2, state: "fail" } })).toBe("Ready · 1 failing");
  expect(pullWords({ state: "open", review: "approved", checks: { passed: 9, total: 9, state: "pass" } })).toBe("Approved");
  expect(pullWords({ state: "open", checks: { passed: 3, total: 9, state: "pending" } })).toBe("Ready");
  expect(pullWords({ state: "merged", checks: failing })).toBe("Merged");
});

test("a pull request row keeps the checks dot and count next to its words", () => {
  const status = prStatus(pull({ review: "changes", checks: { passed: 14, total: 15, state: "fail", failed: ["Vercel"], failing: 1 } }));
  expect(status).toEqual({ kind: "status", words: "Changes requested · 1 failing", brief: "Changes requested", count: null, checks: { state: "fail", label: "14/15" }, merged: false });
  expect(statusText(status)).toBe("Changes requested · 1 failing · checks 14/15");
  expect(prStatus(pull({ state: "merged", checks: { passed: 9, total: 9, state: "pass" } }))).toMatchObject({ words: "Merged", checks: null, merged: true });
  // Without failing checks the words are the brief: nothing to leave out.
  expect(prStatus(pull({ review: "approved" }))).toEqual({ kind: "status", words: "Approved", count: null, checks: null, merged: false });
  expect(prStatus(undefined)).toEqual({ kind: "none" });
  // The Repository PR row takes its review from the linked pull request.
  expect(branchPrStatus({ ref: "a/b#1", number: 1, state: "open", url: "u" }, pull({ review: "required" }))).toMatchObject({ words: "Review required" });
});

test("an issue with a project Status shows it, with its children's count after", () => {
  const board = pull({ project: { status: "Ready for review", title: "Rendair v2" } });
  const all = states({ [issue.ref]: board, [child.ref]: pull({}) });
  expect(linkStatus(issue, [issue, child], all)).toEqual({ kind: "status", words: "Ready for review", count: { merged: 0, total: 1 }, checks: null, merged: false });
  expect(statusText(linkStatus(issue, [issue, child], all))).toBe("Ready for review · 0 of 1 merged");
  expect(linkStatus(issue, [issue], states({ [issue.ref]: board }))).toEqual({ kind: "status", words: "Ready for review", count: null, checks: null, merged: false });
});

test("an issue on no board keeps today's display: the count with children, nothing alone, Closed when closed", () => {
  const plain = pull({});
  expect(linkStatus(issue, [issue, child], states({ [issue.ref]: plain, [child.ref]: pull({ state: "merged" }) }))).toEqual({
    kind: "status",
    words: null,
    count: { merged: 1, total: 1 },
    checks: null,
    merged: false,
  });
  expect(linkStatus(issue, [issue], states({ [issue.ref]: plain }))).toEqual({ kind: "none" });
  expect(linkStatus(issue, [issue], states({}))).toEqual({ kind: "none" });
  expect(linkStatus(issue, [issue], states({ [issue.ref]: pull({ state: "closed", project: { status: "Done" } }) }))).toEqual({ kind: "closed" });
});
