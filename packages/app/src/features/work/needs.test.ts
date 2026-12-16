// Pure tests of the Needs you collector: order, the sources, the subagent family, dismissal and keys.
//   nsh test src/features/work/needs.test.ts
import { expect, test } from "nsh/test";
import { WORK_KEY } from "@hoorse/protocol/work";
import type { FormInfo, PermissionRequest, SessionInfo } from "../../core";
import { testSession } from "../../core/fixtures/test-helpers";
import { collectNeeds, isDismissible, type Need, type NeedSession } from "./needs";

const MIN = 60_000;
/** A fixed "now": 12m ago is older than 2m ago. */
const NOW = 1_800_000_000_000;

function work(sessionID: string, needs: { id: string; title: string; detail?: string; messageID: string; callID: string; created: number }[], links: unknown[] = []) {
  return { [WORK_KEY]: { v: 1, sessionID, rev: 1, links, needs } };
}

function member(session: SessionInfo, extra: Partial<NeedSession> = {}): NeedSession {
  return { session, ...extra };
}

function family(): NeedSession[] {
  const parent = testSession("ses_parent", {
    title: "Better Auth reads (#675)",
    time: { created: NOW, updated: NOW - 10 * MIN, busy: NOW - 5 * MIN, idle: NOW - 2 * MIN },
    metadata: work("ses_parent", [
      { id: "need_slug", title: "Pick the admin route slug", detail: "Which route?", messageID: "msg_1", callID: "call_1", created: NOW - 12 * MIN },
    ]),
  });
  const child = testSession("ses_child", {
    parentID: "ses_parent",
    title: "Review PR 2 of 3",
    time: { created: NOW, updated: NOW - 8 * MIN, busy: NOW - 4 * MIN, idle: NOW - 1 * MIN },
    metadata: work("ses_child", [
      { id: "need_review", title: "Run gh pr review 679", messageID: "msg_2", callID: "call_2", created: NOW - 2 * MIN },
    ]),
  });
  const grandchild = testSession("ses_grand", {
    parentID: "ses_child",
    title: "Check the API",
    time: { created: NOW, updated: NOW - 8 * MIN, busy: NOW - 3 * MIN, idle: NOW - 1 * MIN },
  });
  const permission: PermissionRequest = {
    id: "per_1",
    sessionID: "ses_parent",
    action: "shell",
    resources: ["psql -f migrations/0042.sql"],
    metadata: { command: "psql -f migrations/0042.sql" },
  };
  const question: FormInfo = {
    id: "frm_1",
    sessionID: "ses_parent",
    title: "Caching strategy",
    metadata: { kind: "question" },
    fields: [{ key: "q0", type: "string", title: "Which cache should search results use?" }],
  };
  const form: FormInfo = {
    id: "frm_2",
    sessionID: "ses_child",
    title: "Deployment target",
    fields: [],
  };
  return [
    member(parent, { permissions: [permission], forms: [question] }),
    member(child, { forms: [form] }),
    member(grandchild),
  ];
}

test("collects the three sources oldest first with stable keys", () => {
  const needs = collectNeeds({ sessionID: "ses_parent", members: family() });
  expect(needs.map((need) => need.key)).toEqual([
    "needs_user:ses_parent:need_slug",
    "permission:ses_parent:per_1",
    "question:ses_parent:frm_1",
    "form:ses_child:frm_2",
    "needs_user:ses_child:need_review",
  ]);
  expect(needs.map((need) => need.kind)).toEqual(["needs_user", "permission", "question", "form", "needs_user"]);
  // Same input, same order and keys; ties (the pending inputs share the session's busy time) break by key.
  const again = collectNeeds({ sessionID: "ses_parent", members: family() });
  expect(again.map((need) => need.key)).toEqual(needs.map((need) => need.key));
  expect(needs[0]!.since).toBe(NOW - 12 * MIN);
  expect(needs[4]!.since).toBe(NOW - 2 * MIN);
  // Pending inputs anchor on their session's busy time.
  expect(needs[1]!.since).toBe(NOW - 5 * MIN);
  expect(needs[3]!.since).toBe(NOW - 4 * MIN);
});

test("titles, details, sources and jump targets", () => {
  const needs = collectNeeds({ sessionID: "ses_parent", members: family() });
  const [slug, permission, question, form, review] = needs as [Need, Need, Need, Need, Need];
  expect(slug.title).toBe("Pick the admin route slug");
  expect(slug.detail).toBe("Which route?");
  expect(slug.source).toBeUndefined();
  expect(slug.needID).toBe("need_slug");
  expect(slug.jump).toEqual({ kind: "message", sessionID: "ses_parent", messageID: "msg_1", callID: "call_1" });
  // Permission: the command from metadata; this session's own pending input jumps to the dock.
  expect(permission.title).toBe("psql -f migrations/0042.sql");
  expect(permission.source).toBeUndefined();
  expect(permission.jump).toEqual({ kind: "dock" });
  expect(permission.needID).toBeUndefined();
  // Question: the first question (field title) over the form title.
  expect(question.title).toBe("Which cache should search results use?");
  expect(question.jump).toEqual({ kind: "dock" });
  // A descendant's form: the subagent's title is the source, and it opens that session.
  expect(form.title).toBe("Deployment target");
  expect(form.source).toBe("Review PR 2 of 3");
  expect(form.jump).toEqual({ kind: "session", sessionID: "ses_child" });
  expect(review.source).toBe("Review PR 2 of 3");
  expect(review.needID).toBe("need_review");
});

test("only needs_user items are dismissible", () => {
  const needs = collectNeeds({ sessionID: "ses_parent", members: family() });
  expect(needs.filter(isDismissible).map((need) => need.needID)).toEqual(["need_slug", "need_review"]);
  expect(needs.filter((need) => need.kind !== "needs_user").every((need) => !isDismissible(need))).toBe(true);
});

test("a record copied from another session reads as empty, and error needs are one line", () => {
  const copied = testSession("ses_other", { metadata: work("ses_parent", [{ id: "n", title: "Not mine", messageID: "m", callID: "c", created: 1 }]) });
  const failed = testSession("ses_failed", { outcome: "failed" });
  const needs = collectNeeds({
    sessionID: "ses_failed",
    members: [
      member(copied),
      member(failed, { error: { message: "The model stopped\nunexpectedly.", messageID: "msg_idle", since: NOW - 50 * MIN } }),
    ],
  });
  expect(needs).toHaveLength(1);
  expect(needs[0]).toMatchObject({ kind: "error", sessionID: "ses_failed", title: "The model stopped unexpectedly.", since: NOW - 50 * MIN });
  expect(needs[0]!.jump).toEqual({ kind: "message", sessionID: "ses_failed", messageID: "msg_idle" });
});

test("empty members collect nothing; a permission without metadata uses its first resource", () => {
  expect(collectNeeds({ sessionID: "ses_none", members: [] })).toEqual([]);
  const session = testSession("ses_p");
  const request: PermissionRequest = { id: "per_r", sessionID: "ses_p", action: "edit", resources: ["src/a.ts", "src/b.ts"] };
  const needs = collectNeeds({ sessionID: "ses_p", members: [member(session, { permissions: [request] })] });
  expect(needs.map((need) => [need.kind, need.title])).toEqual([["permission", "src/a.ts"]]);
});
