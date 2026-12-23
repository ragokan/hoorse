// Pure tests of the Attention collector: order, the sources, dismissal and keys. A card holds its own
// session's needs and its subagents' pending permissions and forms.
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

function card(): NeedSession {
  const session = testSession("ses_parent", {
    title: "Better Auth reads (#675)",
    time: { created: NOW, updated: NOW - 10 * MIN, busy: NOW - 5 * MIN, idle: NOW - 2 * MIN },
    metadata: work("ses_parent", [
      { id: "need_slug", title: "Pick the admin route slug", detail: "Which route?", messageID: "msg_1", callID: "call_1", created: NOW - 12 * MIN },
      { id: "need_review", title: "Run gh pr review 679", messageID: "msg_2", callID: "call_2", created: NOW - 2 * MIN },
    ]),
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
  return member(session, { permissions: [permission], forms: [question] });
}

test("collects the three sources oldest first with stable keys", () => {
  const needs = collectNeeds(card());
  expect(needs.map((need) => need.key)).toEqual([
    "needs_user:ses_parent:need_slug",
    "permission:ses_parent:per_1",
    "question:ses_parent:frm_1",
    "needs_user:ses_parent:need_review",
  ]);
  expect(needs.map((need) => need.kind)).toEqual(["needs_user", "permission", "question", "needs_user"]);
  // Same input, same order and keys; ties (the pending inputs share the session's busy time) break by key.
  const again = collectNeeds(card());
  expect(again.map((need) => need.key)).toEqual(needs.map((need) => need.key));
  expect(needs[0]!.since).toBe(NOW - 12 * MIN);
  expect(needs[3]!.since).toBe(NOW - 2 * MIN);
  // Pending inputs anchor on their session's busy time.
  expect(needs[1]!.since).toBe(NOW - 5 * MIN);
  expect(needs[2]!.since).toBe(NOW - 5 * MIN);
});

test("titles, details and jump targets", () => {
  const [slug, permission, question, review] = collectNeeds(card()) as [Need, Need, Need, Need];
  expect(slug.title).toBe("Pick the admin route slug");
  expect(slug.detail).toBe("Which route?");
  expect(slug.needID).toBe("need_slug");
  expect(slug.jump).toEqual({ kind: "message", sessionID: "ses_parent", messageID: "msg_1", callID: "call_1" });
  // Permission: the command from metadata; the session's pending input jumps to the dock.
  expect(permission.title).toBe("psql -f migrations/0042.sql");
  expect(permission.jump).toEqual({ kind: "dock" });
  expect(permission.needID).toBeUndefined();
  // Question: the first question (field title) over the form title.
  expect(question.title).toBe("Which cache should search results use?");
  expect(question.jump).toEqual({ kind: "dock" });
  expect(review.needID).toBe("need_review");
});

test("a record copied from another session reads as empty, and error needs are one line", () => {
  const copied = testSession("ses_other", { metadata: work("ses_parent", [{ id: "n", title: "Not mine", messageID: "m", callID: "c", created: 1 }]) });
  expect(collectNeeds(member(copied))).toEqual([]);
  const failed = testSession("ses_failed", { outcome: "failed" });
  const needs = collectNeeds(member(failed, { error: { message: "The model stopped\nunexpectedly.", messageID: "msg_idle", since: NOW - 50 * MIN } }));
  expect(needs).toHaveLength(1);
  expect(needs[0]).toMatchObject({ kind: "error", sessionID: "ses_failed", title: "The model stopped unexpectedly.", since: NOW - 50 * MIN });
  expect(needs[0]!.jump).toEqual({ kind: "message", sessionID: "ses_failed", messageID: "msg_idle" });
});

test("a session with nothing pending collects nothing; a permission without metadata uses its first resource", () => {
  expect(collectNeeds(member(testSession("ses_none")))).toEqual([]);
  const session = testSession("ses_p");
  const request: PermissionRequest = { id: "per_r", sessionID: "ses_p", action: "edit", resources: ["src/a.ts", "src/b.ts"] };
  const needs = collectNeeds(member(session, { permissions: [request] }));
  expect(needs.map((need) => [need.kind, need.title])).toEqual([["permission", "src/a.ts"]]);
});

function subagent(): NeedSession {
  const session = testSession("ses_child", {
    parentID: "ses_parent",
    title: "Review PR 2 of 3",
    time: { created: NOW, updated: NOW - 8 * MIN, busy: NOW - 4 * MIN, idle: NOW - 1 * MIN },
    // A needs_user item it filed before subagents lost the tool.
    metadata: work("ses_child", [{ id: "need_child", title: "Approve the staging deploy", messageID: "msg_9", callID: "call_9", created: NOW - 3 * MIN }]),
  });
  const permission: PermissionRequest = { id: "per_child", sessionID: "ses_child", action: "edit", resources: ["src/auth/session.ts"] };
  const form: FormInfo = { id: "frm_child", sessionID: "ses_child", title: "Deployment target", fields: [] };
  return member(session, { permissions: [permission], forms: [form], error: { message: "The model stopped", messageID: "msg_idle", since: NOW - 1 * MIN } });
}

test("a subagent's pending permission and form are listed under its title and open it; its needs_user item and failed run are not", () => {
  const needs = collectNeeds(card(), [subagent()]);
  expect(needs.map((need) => need.key)).toEqual([
    "needs_user:ses_parent:need_slug",
    "permission:ses_parent:per_1",
    "question:ses_parent:frm_1",
    "form:ses_child:frm_child",
    "permission:ses_child:per_child",
    "needs_user:ses_parent:need_review",
  ]);
  const [form, permission] = needs.slice(3, 5) as [Need, Need];
  expect(permission.title).toBe("src/auth/session.ts");
  expect(permission.source).toBe("Review PR 2 of 3");
  expect(permission.jump).toEqual({ kind: "session", sessionID: "ses_child" });
  expect(form.title).toBe("Deployment target");
  expect(form.source).toBe("Review PR 2 of 3");
  expect(form.jump).toEqual({ kind: "session", sessionID: "ses_child" });
  // Pending inputs anchor on the subagent's own busy time; the card's own needs have no source.
  expect(permission.since).toBe(NOW - 4 * MIN);
  expect(needs.filter((need) => need.sessionID === "ses_parent").every((need) => need.source === undefined)).toBe(true);
  expect(needs.some((need) => need.needID === "need_child" || need.kind === "error")).toBe(false);
  // Nothing of a subagent's is dismissible from the card.
  expect(needs.filter(isDismissible).map((need) => need.needID)).toEqual(["need_slug", "need_review"]);
});

test("a need's message is one line: a needs_user detail, a permission's message and the description of the question's field; an error has none", () => {
  const session = testSession("ses_d", {
    metadata: work("ses_d", [
      { id: "n1", title: "Long one", detail: "  Line one.\n\nLine   two.  ", messageID: "m1", callID: "c1", created: NOW - 3 * MIN },
      { id: "n2", title: "Bare", detail: "   ", messageID: "m2", callID: "c2", created: NOW - 2 * MIN },
      { id: "n3", title: "Command", detail: "Run this:\n\n```bash\nbun run release\n```\nThen tell me.", messageID: "m3", callID: "c3", created: NOW - 4 * MIN },
      { id: "n4", title: "One-line fence", detail: "Run this:\n```bun run release```\nThen tell me.", messageID: "m4", callID: "c4", created: NOW - 5 * MIN },
    ]),
    time: { created: NOW, updated: NOW, busy: NOW - 1 * MIN },
    outcome: "failed",
  });
  const request: PermissionRequest = { id: "per_d", sessionID: "ses_d", action: "shell", resources: ["bun test"], message: "Runs the suite.\nTakes ten minutes." };
  const bare: PermissionRequest = { id: "per_e", sessionID: "ses_d", action: "shell", resources: ["bun lint"] };
  const fence: PermissionRequest = { id: "per_f", sessionID: "ses_d", action: "shell", resources: [], metadata: { command: "echo '```' >> README.md\n```" }, message: "Closes the ``` block." };
  const question: FormInfo = {
    id: "frm_d",
    sessionID: "ses_d",
    title: "Header",
    metadata: { kind: "question" },
    fields: [{ key: "q0", type: "string", title: "Which cache?", description: "Results are ~40 KB each." }],
  };
  const untitled: FormInfo = { id: "frm_e", sessionID: "ses_d", title: "Deploy", fields: [{ key: "q0", type: "string", description: "No title here." }] };
  const needs = collectNeeds(member(session, { permissions: [request, bare, fence], forms: [question, untitled], error: { message: "It failed", messageID: "msg_i", since: NOW } }));
  const detail = (key: string) => needs.find((need) => need.key === key)?.detail;
  expect(detail("needs_user:ses_d:n1")).toBe("Line one. Line two.");
  // A code block's fence lines are left out; its command stays.
  expect(detail("needs_user:ses_d:n3")).toBe("Run this: bun run release Then tell me.");
  // So does one written with its fences on the same line.
  expect(detail("needs_user:ses_d:n4")).toBe("Run this: bun run release Then tell me.");
  expect("detail" in needs.find((need) => need.key === "needs_user:ses_d:n2")!).toBe(false);
  expect(detail("permission:ses_d:per_d")).toBe("Runs the suite. Takes ten minutes.");
  expect("detail" in needs.find((need) => need.key === "permission:ses_d:per_e")!).toBe(false);
  // A command is shown as it runs, and lone fence marks in a message are its text.
  expect(needs.find((need) => need.key === "permission:ses_d:per_f")).toMatchObject({ title: "echo '```' >> README.md ```", detail: "Closes the ``` block." });
  expect(detail("question:ses_d:frm_d")).toBe("Results are ~40 KB each.");
  // The form's own title stands in when no field has one; its fields' descriptions are not the message of that title.
  expect(needs.find((need) => need.key === "form:ses_d:frm_e")).toMatchObject({ title: "Deploy" });
  expect("detail" in needs.find((need) => need.key === "form:ses_d:frm_e")!).toBe(false);
  expect(needs.find((need) => need.kind === "error")).toBeDefined();
  expect("detail" in needs.find((need) => need.kind === "error")!).toBe(false);
});
