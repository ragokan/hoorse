import { describe, expect, test } from "nsh/test";
import { IDLE_DONE_AFTER_MS, mostUrgentSessionStatus, nodeOwnBucket, rollupSessionStatus, sessionActivity, sessionIsDone, sessionIsUnread, sessionStatusModel, statusIconModel, type StatusBucket as Bucket, canMarkSessionDone, nodeNeedsInput, nodeOwnQuietness, nodeOwnStatusModel, questionInput, settleActivities, subtreesWorking, withDescendants, dockBadgeCount, ownedSideChats, workNeedsUser, type StatusSources } from "./status";
import { WORK_KEY } from "@hoorse/protocol/work";
import { testSession, testNode } from "../fixtures/test-helpers";
import { filterMissingFolderNodes, folderIdentityKey, folderIdentityRequests, resolvedFolderNodes } from "./tree";
import type { FormInfo, PermissionRequest, SessionInfo } from "../types";

describe("status", () => {
  // Every parent state against every single-child state. Column order of each row: needs_input,
  // failed, usage_limited, running, waiting, attention, idle, done, unknown (the child's state).
  const states: readonly Bucket[] = [
    "needs_input",
    "failed",
    "usage_limited",
    "running",
    "waiting",
    "attention",
    "idle",
    "done",
    "unknown",
  ];
  const table: Record<Bucket, readonly Bucket[]> = {
    needs_input: Array(9).fill("needs_input"),
    failed: ["needs_input", "failed", "failed", "failed", "failed", "failed", "failed", "failed", "failed"],
    usage_limited: [
      "needs_input",
      "failed",
      "usage_limited",
      "usage_limited",
      "usage_limited",
      "usage_limited",
      "usage_limited",
      "usage_limited",
      "usage_limited",
    ],
    running: ["needs_input", "failed", "usage_limited", "running", "running", "running", "running", "running", "running"],
    waiting: ["needs_input", "failed", "usage_limited", "waiting", "waiting", "waiting", "waiting", "waiting", "waiting"],
    attention: [
      "needs_input",
      "failed",
      "usage_limited",
      "waiting",
      "waiting",
      "attention",
      "attention",
      "attention",
      "attention",
    ],
    idle: ["needs_input", "failed", "usage_limited", "waiting", "waiting", "attention", "idle", "idle", "idle"],
    done: ["needs_input", "failed", "usage_limited", "waiting", "waiting", "attention", "done", "done", "done"],
    unknown: ["needs_input", "failed", "usage_limited", "running", "waiting", "attention", "idle", "done", "unknown"],
  };

  describe("rollup", () => {
    test("every parent state against every single child state", () => {
      for (const own of states)
        states.forEach((child, index) => {
          const got = rollupSessionStatus(own, [child]);
          if (got !== table[own][index]) throw new Error(`${own}+${child}: got ${got}, want ${table[own][index]}`);
        });
    });

    test("keeps the parent's own state when it has no children", () => {
      for (const own of states) expect(rollupSessionStatus(own, [])).toBe(own);
    });

    test("lets the most urgent of several children decide, in any order", () => {
      const children: Bucket[] = ["done", "idle", "attention", "waiting", "running", "unknown"];
      expect(rollupSessionStatus("done", children)).toBe("waiting");
      expect(rollupSessionStatus("done", [...children].reverse())).toBe("waiting");
      expect(rollupSessionStatus("done", [...children, "usage_limited"])).toBe("usage_limited");
      expect(rollupSessionStatus("done", [...children, "usage_limited", "failed"])).toBe("failed");
      expect(rollupSessionStatus("done", [...children, "failed", "needs_input"])).toBe("needs_input");
    });

    test("ranks a human request over a failure over a usage limit over work in flight", () => {
      states.forEach((state, index) => expect(mostUrgentSessionStatus(states.slice(index))).toBe(state));
      expect(mostUrgentSessionStatus([])).toBeNull();
    });
  });

  describe("status model", () => {
    test("reports a pending permission ahead of running state and read attention", () => {
      expect(sessionStatusModel({ type: "busy" }, "needs_input")).toMatchObject({
        label: "Needs input",
        variant: "warning",
        icon: "alert",
      });
    });

    test("preserves unknown status and uses native activity without inventing completion", () => {
      expect(sessionStatusModel(undefined, null).label).toBe("Unknown");
      expect(sessionStatusModel({ type: "busy" }, "running").label).toBe("Working");
      expect(sessionStatusModel({ type: "idle" }, null).label).toBe("Idle");
      expect(sessionStatusModel({ type: "idle" }, "attention").label).toBe("Ready to review");
      expect(sessionStatusModel({ type: "retry", attempt: 1, next: 1, message: "Retry" }, "running").label).toBe(
        "Waiting",
      );
    });

    test("Done never masks unread, failed, working, input or unknown state", () => {
      expect(sessionStatusModel({ type: "idle" }, null, true)).toMatchObject({ label: "Done", variant: "muted", icon: "check" });
      expect(sessionStatusModel({ type: "busy" }, "running", true).label).toBe("Working");
      expect(sessionStatusModel({ type: "idle" }, "needs_input", true).label).toBe("Needs input");
      expect(sessionStatusModel({ type: "idle" }, "attention", true).label).toBe("Ready to review");
      expect(sessionStatusModel({ type: "idle" }, "failed", true).label).toBe("Failed");
      expect(sessionStatusModel(undefined, null, true).label).toBe("Unknown");
    });

    test("uses an amber Usage limited warning instead of Failed, Waiting or Done", () => {
      expect(sessionStatusModel({ type: "idle" }, "usage_limited", true, true)).toEqual({
        bucket: "usage_limited",
        label: "Usage limited",
        variant: "warning",
        icon: "alert",
        tone: "warning",
      });
    });

    test("statusIconModel reads back every bucket", () => {
      for (const bucket of states) expect(statusIconModel(bucket).bucket).toBe(bucket);
    });
  });

  describe("activity", () => {
    test("keeps unread failure attention until its idle watermark is acknowledged", () => {
      const session = testSession("failure", { outcome: "failed", time: { created: 1, updated: 1, idle: 3, viewed: 2 }, metadata: {} });
      expect(sessionActivity({ session, status: { type: "idle" } })).toBe("failed");
      session.time.viewed = 3;
      expect(sessionActivity({ session, status: { type: "idle" } })).toBeNull();
      session.metadata = { "opencode-improved": { v: 1, sessionID: session.id, rev: 1, unread: { at: 4 } } };
      expect(sessionActivity({ session, status: { type: "idle" } })).toBe("failed");
      expect(sessionActivity({ session, status: { type: "busy" } })).toBe("running");
    });

    test("only classifies a failed session with a confirmed limit", () => {
      const session = testSession("limit", { outcome: "failed", time: { created: 1, updated: 1, idle: 3, viewed: 2 } });
      expect(sessionActivity({ session, status: { type: "idle" } })).toBe("failed");
      expect(sessionActivity({ session, status: { type: "idle" }, usageLimited: true })).toBe("usage_limited");
      session.outcome = "succeeded";
      expect(sessionActivity({ session, status: { type: "idle" }, usageLimited: true })).toBe("attention");
    });

    test("an interrupted, viewed session needs nothing; idle after viewed is unread", () => {
      const session = testSession("menu", { outcome: "interrupted", time: { created: 1, updated: 1, idle: 1, viewed: 2 } });
      expect(sessionActivity({ session, status: { type: "idle" } })).toBeNull();
      expect(sessionIsUnread(session)).toBe(false);
      session.time.idle = 3;
      expect(sessionIsUnread(session)).toBe(true);
    });

    test("a native child never reads unread: its parent owns read state", () => {
      const child = testSession("child", { parentID: "parent", time: { created: 1, updated: 1, idle: 3, viewed: 1 } });
      expect(sessionIsUnread(child)).toBe(false);
      expect(sessionIsUnread(child, false)).toBe(true);
    });

    test("a pending form or permission needs input whatever else holds", () => {
      const session = testSession("input", { time: { created: 1, updated: 1, idle: 3, viewed: 1 } });
      expect(sessionActivity({ session, status: { type: "busy" }, permissions: [{ id: "p", sessionID: "input", action: "edit", resources: [] }] })).toBe(
        "needs_input",
      );
      expect(sessionActivity({ session, status: { type: "idle" }, forms: [{ id: "f", sessionID: "input", fields: [] } as never] })).toBe(
        "needs_input",
      );
    });
  });

  describe("own buckets", () => {
    const sources = { connected: true, done: false };
    test("reads Unknown for every session of a disconnected host", () => {
      const unread = testSession("ready", { time: { created: 1, updated: 1, idle: 2, viewed: 1 } });
      expect(nodeOwnBucket(testSession("idle"), false, { ...sources, status: { type: "idle" } })).toBe("idle");
      expect(nodeOwnBucket(testSession("working"), false, { ...sources, status: { type: "busy" } })).toBe("running");
      expect(nodeOwnBucket(unread, false, { ...sources, status: { type: "idle" } })).toBe("attention");
      expect(nodeOwnBucket(testSession("unseen"), false, sources)).toBe("unknown");
      for (const status of [{ type: "idle" as const }, { type: "busy" as const }, undefined])
        expect(nodeOwnBucket(unread, false, { connected: false, done: false, status })).toBe("unknown");
    });
  });

  describe("done", () => {
    test("follows the explicit mark at the current stay and ages quiet sessions after 24h", () => {
      const session = testSession("session", { time: { created: 1000, updated: 2000, idle: 2000, viewed: 2000 } });
      expect(sessionIsDone(session, undefined, 3000)).toBe(false);
      expect(sessionIsDone(session, null, 3000)).toBe(false);
      expect(sessionIsDone(session, 2000, 3000)).toBe(true);
      session.time.idle = 2500;
      expect(sessionIsDone(session, 2000, 3000)).toBe(false);
      expect(sessionIsDone(session, null, 2500 + IDLE_DONE_AFTER_MS - 1)).toBe(false);
      expect(sessionIsDone(session, null, 2500 + IDLE_DONE_AFTER_MS)).toBe(true);
    });
  });
});

describe("status sources", () => {
  const idle = { type: "idle" as const };
  const busy = { type: "busy" as const };
  const permission = { id: "per_1", sessionID: "s", action: "edit", resources: [] } as unknown as PermissionRequest;
  const parentQuestion = { id: "frm_q", sessionID: "s", metadata: { kind: "question" }, fields: [] } as unknown as FormInfo;
  const humanOnly = { id: "frm_h", sessionID: "s", metadata: { kind: "question", humanOnly: true }, fields: [] } as unknown as FormInfo;
  const elicitation = { id: "frm_e", sessionID: "s", fields: [] } as unknown as FormInfo;

  function sources(changes: Partial<StatusSources> = {}): StatusSources {
    return { connected: true, status: idle, permissions: [], forms: [], done: false, ...changes };
  }

  describe("running jobs", () => {
    test("attention waits while the session or a descendant works; input and failure never wait", () => {
      const entries = [
        { id: "parent", activity: "attention" as const, working: false },
        { id: "child", parentID: "parent", activity: null, working: false },
        { id: "grandchild", parentID: "child", activity: null, working: true },
        { id: "asks", activity: "needs_input" as const, working: true },
        { id: "failed", activity: "failed" as const, working: true },
        { id: "loop-a", parentID: "loop-b", activity: "attention" as const, working: false },
        { id: "loop-b", parentID: "loop-a", activity: null, working: false },
      ];
      expect(subtreesWorking(entries)).toEqual([true, true, true, true, true, false, false]);
      expect(settleActivities(entries)).toEqual(["running", null, null, "needs_input", "failed", "attention", null]);
      expect(dockBadgeCount(settleActivities(entries))).toBe(3);
      expect(dockBadgeCount([null, "running"])).toBe(undefined);
    });

    test("withDescendants lists roots first, then unarchived descendants in other folders", () => {
      const root = testSession("root");
      const child = testSession("child", { parentID: "root" });
      const archived = testSession("gone", { parentID: "root", time: { created: 1, updated: 1, archived: 2 } });
      const grandchild = testSession("grandchild", { parentID: "child" });
      expect(withDescendants([grandchild, archived, child, root], [root]).map((session) => session.id)).toEqual(["root", "child", "grandchild"]);
    });
  });

  describe("background shells", () => {
    test("keeps Waiting for an idle session with shells, then restores native attention", () => {
      let session: SessionInfo = testSession("shell-owner", { time: { created: 1, updated: 1 } });
      const bucket = (changes: Partial<StatusSources> = {}) => nodeOwnBucket(session, false, sources(changes));
      expect(bucket()).toBe("idle");
      expect(bucket({ jobs: true })).toBe("waiting");
      session = { ...session, time: { ...session.time, idle: 2, viewed: 1 } };
      expect(bucket({ jobs: true })).toBe("waiting");
      session = { ...session, outcome: "failed" };
      expect(bucket({ jobs: true })).toBe("failed");
      expect(bucket({ jobs: true, permissions: [permission] })).toBe("needs_input");
      session = { ...session, outcome: "succeeded" };
      expect(bucket({ jobs: true, status: busy })).toBe("running");
      expect(bucket()).toBe("attention");
      session = { ...session, time: { ...session.time, viewed: 2 } };
      expect(bucket()).toBe("idle");
    });
  });

  describe("usage limits", () => {
    const limited = testSession("limited", { outcome: "failed", time: { created: 1, updated: 1, idle: 3, viewed: 3 } });

    test("reads Usage limited instead of Failed, Waiting or Done, even when read", () => {
      expect(sessionStatusModel(idle, "usage_limited", true, true).bucket).toBe("usage_limited");
      const bucket = (changes: Partial<StatusSources>) => nodeOwnBucket(limited, false, sources({ usageLimit: { retryAt: null }, ...changes }));
      expect(bucket({ jobs: true, done: true })).toBe("usage_limited");
      expect(bucket({ permissions: [permission] })).toBe("needs_input");
      expect(bucket({ status: busy })).toBe("running");
      expect(bucket({ status: { type: "retry", attempt: 1, next: 1, message: "Retry" } })).toBe("waiting");
      expect(bucket({ connected: false })).toBe("unknown");
      // The boolean form says the same.
      expect(nodeOwnBucket(limited, false, sources({ usageLimited: true }))).toBe("usage_limited");
    });

    for (const usageLimit of [undefined, null, { retryAt: 1234 }]) {
      test(`only classifies a failed session with a confirmed limit (${JSON.stringify(usageLimit)})`, () => {
        const session = testSession("classification", { outcome: "failed", time: { created: 1, updated: 1, idle: 3, viewed: 2 } });
        expect(sessionActivity({ session, status: idle, usageLimit })).toBe(usageLimit ? "usage_limited" : "failed");
        expect(sessionActivity({ session, status: busy, usageLimit })).toBe("running");
      });
    }
  });

  describe("needs_user attention", () => {
    const need = { id: "need_1", title: "Pick the admin route slug", messageID: "msg_1", callID: "call_1", created: 5 };
    const work = (sessionID: string, needs: unknown[]) => ({
      v: 1,
      sessionID,
      rev: 1,
      links: [],
      needs,
    });

    test("an open needs_user item shows needs_input exactly like a pending question, even on a busy or failed session", () => {
      const session = testSession("needs", { metadata: { [WORK_KEY]: work("needs", [need]) } });
      expect(workNeedsUser(session)).toBe(true);
      expect(sessionActivity({ session, status: idle })).toBe("needs_input");
      expect(sessionActivity({ session, status: busy })).toBe("needs_input");
      expect(sessionActivity({ session })).toBe("needs_input");
      // Same bucket, model and icon as a pending permission or question.
      expect(nodeOwnBucket(session, false, sources())).toBe("needs_input");
      expect(nodeOwnStatusModel(session, false, sources())).toEqual(
        nodeOwnStatusModel(testSession("asked"), false, sources({ permissions: [permission] })),
      );
      expect(nodeOwnStatusModel(session, false, sources())).toEqual(
        nodeOwnStatusModel(testSession("asked"), false, sources({ forms: [parentQuestion] })),
      );
      expect(nodeNeedsInput({ needsUser: true })).toBe(true);
      expect(nodeNeedsInput({ needsUser: false })).toBe(false);
    });

    test("clears when the item resolves (the record's needs list becomes empty)", () => {
      const session = testSession("needs", { metadata: { [WORK_KEY]: work("needs", [need]) } });
      expect(nodeOwnBucket(session, false, sources())).toBe("needs_input");
      session.metadata = { [WORK_KEY]: work("needs", []) };
      expect(workNeedsUser(session)).toBe(false);
      expect(sessionActivity({ session, status: idle })).toBeNull();
      expect(nodeOwnBucket(session, false, sources())).toBe("idle");
      // No record, or one that does not parse, is no need either.
      expect(nodeOwnBucket(testSession("needs", { metadata: {} }), false, sources())).toBe("idle");
      expect(nodeOwnBucket(testSession("needs", { metadata: { [WORK_KEY]: { v: 2, sessionID: "needs", rev: 1, links: [], needs: [need] } } }), false, sources())).toBe("idle");
    });

    test("a nested child's needs_user item leaves a count that passes countNeedsUser: false; its own row keeps it", () => {
      const child = testSession("child", { parentID: "parent", metadata: { [WORK_KEY]: work("child", [need]) } });
      expect(sessionActivity({ session: child, nested: true, status: idle })).toBe("needs_input");
      expect(sessionActivity({ session: child, nested: true, status: idle, countNeedsUser: false })).toBeNull();
      // Its permission still counts, and a root's item counts without the flag.
      expect(sessionActivity({ session: child, nested: true, status: idle, permissions: [permission], countNeedsUser: false })).toBe("needs_input");
      const root = testSession("needs", { metadata: { [WORK_KEY]: work("needs", [need]) } });
      expect(sessionActivity({ session: root, status: idle })).toBe("needs_input");
    });

    test("a record copied from another session (parent or fork) reads as no need", () => {
      const copied = testSession("fork", { metadata: { [WORK_KEY]: work("parent", [need]) } });
      expect(workNeedsUser(copied)).toBe(false);
      expect(sessionActivity({ session: copied, status: idle })).toBeNull();
      // A malformed need entry is dropped by readWork, leaving no open item.
      const malformed = testSession("needs", { metadata: { [WORK_KEY]: work("needs", [{ id: "need_1" }]) } });
      expect(workNeedsUser(malformed)).toBe(false);
    });

    test("a child's needs_user item stays on the child; a child's permission or question still rolls up", () => {
      const parent = testNode("parent", [testNode("child", [], { parentID: "parent", metadata: { [WORK_KEY]: work("child", [need]) } })]);
      const child = parent.children[0]!.session;
      expect(nodeOwnBucket(parent.session, false, sources())).toBe("idle");
      // The child's own row shows the need; its contribution to the parent's rollup leaves it out.
      expect(nodeOwnBucket(child, true, sources())).toBe("needs_input");
      const contribution = nodeOwnBucket(child, true, sources({ countNeedsUser: false }));
      expect(contribution).toBe("idle");
      expect(rollupSessionStatus("idle", [contribution])).toBe("idle");
      expect(rollupSessionStatus("done", [contribution])).toBe("done");
      // A child's permission or question still rolls up as needs_input.
      const asked = testSession("asked", { parentID: "parent" });
      expect(rollupSessionStatus("idle", [nodeOwnBucket(asked, true, sources({ permissions: [permission] }))])).toBe("needs_input");
      expect(rollupSessionStatus("done", [nodeOwnBucket(asked, true, sources({ forms: [parentQuestion] }))])).toBe("needs_input");
      // Resolving the child's need leaves nothing to roll up.
      child.metadata = { [WORK_KEY]: work("child", []) };
      expect(rollupSessionStatus("idle", [nodeOwnBucket(child, true, sources())])).toBe("idle");
    });

    test("a need makes the session not quiet, exactly like a pending question", () => {
      const session = testSession("needs", { metadata: { [WORK_KEY]: work("needs", [need]) }, time: { created: 1, updated: 1, idle: 2, viewed: 2 } });
      expect(nodeOwnQuietness(session, false, sources())).toBe("needs_input");
      expect(nodeOwnQuietness(session, false, sources())).toBe(nodeOwnQuietness(testSession("asked"), false, sources({ permissions: [permission] })));
      session.metadata = { [WORK_KEY]: work("needs", []) };
      expect(nodeOwnQuietness(session, false, sources())).toBe("idle");
    });
  });

  describe("question audience", () => {
    test("a parent-routed question reads Working, a human one Needs input", () => {
      const session = testSession("child", { parentID: "parent" });
      expect(questionInput([parentQuestion], true)).toEqual({ human: 0, waitingForParent: true });
      expect(questionInput([parentQuestion], false)).toEqual({ human: 1, waitingForParent: false });
      expect(questionInput([parentQuestion], undefined)).toEqual({ human: 1, waitingForParent: false });
      // Human-only questions and other forms always need a person.
      expect(questionInput([humanOnly, elicitation], true)).toEqual({ human: 2, waitingForParent: false });
      expect(nodeOwnBucket(session, true, sources({ forms: [parentQuestion], questionAudience: true }))).toBe("running");
      expect(nodeOwnBucket(session, true, sources({ forms: [parentQuestion], questionAudience: undefined }))).toBe("needs_input");
      expect(nodeNeedsInput({ forms: [parentQuestion], questionAudience: true })).toBe(false);
      expect(nodeNeedsInput({ forms: [parentQuestion] })).toBe(true);
    });
  });

  describe("Mark as done", () => {
    test("quietness ignores the usage-limit warning and the nested failure mark", () => {
      const limited = testSession("limited", { outcome: "failed", time: { created: 1, updated: 1, idle: 3, viewed: 3 } });
      expect(nodeOwnBucket(limited, false, sources({ usageLimit: { retryAt: null } }))).toBe("usage_limited");
      expect(nodeOwnQuietness(limited, false, sources({ usageLimit: { retryAt: null } }))).toBe("idle");
      const child = testSession("child", { parentID: "p", outcome: "failed" });
      expect(nodeOwnBucket(child, true, sources())).toBe("failed");
      expect(nodeOwnQuietness(child, true, sources())).toBe("idle");
      expect(nodeOwnQuietness(child, true, sources({ jobs: true }))).toBe("waiting");
      expect(nodeOwnQuietness(child, true, sources({ connected: false }))).toBe("unknown");
    });

    test("applies only to a supported, connected, idle, quiet, unarchived session not already done", () => {
      const session = testSession("quiet", { time: { created: 1, updated: 1, idle: 2, viewed: 3 } });
      const base = { supported: true, connected: true, session, done: false, status: idle, nested: false };
      expect(canMarkSessionDone(base)).toBe(true);
      expect(canMarkSessionDone({ ...base, supported: false })).toBe(false);
      expect(canMarkSessionDone({ ...base, connected: false })).toBe(false);
      expect(canMarkSessionDone({ ...base, done: true })).toBe(false);
      expect(canMarkSessionDone({ ...base, status: busy })).toBe(false);
      expect(canMarkSessionDone({ ...base, status: undefined })).toBe(false);
      expect(canMarkSessionDone({ ...base, permissions: [permission] })).toBe(false);
      expect(canMarkSessionDone({ ...base, session: { ...session, time: { ...session.time, archived: 4 } } })).toBe(false);
      // Unread (Ready to review) is something to show, not quiet.
      expect(canMarkSessionDone({ ...base, session: { ...session, time: { ...session.time, viewed: 1 } } })).toBe(false);
      // A nested child has no unread of its own.
      expect(canMarkSessionDone({ ...base, nested: true, session: { ...session, time: { ...session.time, viewed: 1 } } })).toBe(true);
      // A session that never ran has no execution boundary to mark.
      expect(canMarkSessionDone({ ...base, session: testSession("never-run") })).toBe(false);
    });
  });

  describe("missing folders", () => {
    test("keeps all sessions in an actionable folder and promotes surviving descendants", () => {
      const make = (id: string, directory: string, children = [] as ReturnType<typeof testNode>[]) =>
        testNode(id, children, { location: { directory } }, "a");
      const nodes = [make("one", "/gone"), make("two", "/gone"), make("missing-parent", "/other", [make("survivor", "/live")])];
      const identities = new Map([
        [JSON.stringify(["a", "/gone"]), null],
        [JSON.stringify(["a", "/other"]), null],
      ]);
      const visible = filterMissingFolderNodes(nodes, identities, (node) => node.session.id === "two");
      expect(visible.map((node) => node.session.id)).toEqual(["one", "two", "survivor"]);
      expect(nodes[2]!.children[0]!.session.id).toBe("survivor");
      // Unconfirmed (unknown) folders stay.
      expect(filterMissingFolderNodes(nodes, new Map(), () => false).map((node) => node.session.id)).toEqual([
        "one",
        "two",
        "missing-parent",
      ]);
    });

    test("holds rows whose folder identity is pending and asks once per folder", () => {
      const make = (id: string, directory: string, children = [] as ReturnType<typeof testNode>[]) =>
        testNode(id, children, { location: { directory } }, "a");
      const nodes = [make("root", "/live", [make("held", "/slow", [make("deep", "/live")])]), make("other", "/slow")];
      const pending = new Set([folderIdentityKey("a", "/slow")]);
      const ready = resolvedFolderNodes(nodes, pending);
      expect(ready.map((node) => node.session.id)).toEqual(["root"]);
      expect(ready[0]!.children).toEqual([]);
      const archived = make("archived", "/archived");
      archived.session.time.archived = 5;
      expect(folderIdentityRequests([...nodes, archived]).map(([key]) => key)).toEqual([
        folderIdentityKey("a", "/live"),
        folderIdentityKey("a", "/slow"),
      ]);
    });
  });
  describe("the plugin's record, one field at a time (protocol session-annotation.ts)", () => {
    test("a malformed unread mark doesn't hide Side chats; a malformed Side chat list lists none", () => {
      const record = (fields: Record<string, unknown>) =>
        testSession("own", { metadata: { "opencode-improved": { v: 1, sessionID: "own", rev: 2, ...fields } }, time: { created: 1, updated: 1, idle: 1, viewed: 5 } });
      expect(ownedSideChats(record({ sideChats: ["side_a"], unread: { at: "soon" } }))).toEqual(["side_a"]);
      expect(ownedSideChats(record({ sideChats: ["side_a", ""] }))).toEqual([]);
      expect(ownedSideChats(record({ sideChats: ["side_a"] }))).toEqual(["side_a"]);
      // A copy of another session's record counts for nothing.
      const copied = testSession("fork", { metadata: { "opencode-improved": { v: 1, sessionID: "own", rev: 2, sideChats: ["side_a"] } } });
      expect(ownedSideChats(copied)).toEqual([]);
      // A malformed Side chat list doesn't hide the unread mark.
      expect(sessionIsUnread(record({ sideChats: [""], unread: { at: 9 } }))).toBe(true);
    });
  });
});


test("status models are shared per bucket", () => {
  expect(statusIconModel("running")).toBe(statusIconModel("running"));
  expect(sessionStatusModel({ type: "busy" }, "running")).toBe(statusIconModel("running"));
  expect(sessionStatusModel({ type: "idle" }, null, true)).toBe(statusIconModel("done"));
});
