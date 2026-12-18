import { expect, test } from "bun:test";
import {
  worktreeMarks,
  checksLabel,
  readWork,
  shortRef,
  trimSharedPrefix,
  watchEventsFor,
  WORK_KEY,
  worktreesLabel,
  type WorkRecord,
} from "./shared.js";

const goodLink = {
  ref: "acme/widget#1",
  kind: "pr" as const,
  title: "First",
  added: 1_700_000_000_000,
};
const goodNeed = {
  id: "need_a",
  title: "Pick a route",
  messageID: "msg_1",
  callID: "call_1",
  created: 1_700_000_000_000,
};

function session(id: string, record: unknown) {
  return { id, metadata: { [WORK_KEY]: record } };
}

test("readWork accepts only v 1 records owned by the session", () => {
  const record: WorkRecord = {
    v: 1,
    sessionID: "ses_1",
    rev: 2,
    links: [goodLink],
    needs: [goodNeed],
  };
  expect(readWork(session("ses_1", record))).toEqual(record);
  // A copy in a child or fork names the original owner and reads as empty.
  expect(readWork(session("ses_child", record))).toBeNull();
  expect(readWork(session("ses_1", { ...record, v: "1" }))).toBeNull();
  expect(readWork(session("ses_1", { ...record, v: 2 }))).toBeNull();
  expect(readWork(session("ses_1", { ...record, rev: "2" }))).toBeNull();
  expect(readWork(session("ses_1", { ...record, rev: -1 }))).toBeNull();
  expect(readWork(session("ses_1", null))).toBeNull();
  expect(readWork(session("ses_1", []))).toBeNull();
  expect(readWork({ id: "ses_1" })).toBeNull();
  expect(readWork({ id: "ses_1", metadata: {} })).toBeNull();
});

test("readWork reads who resolved each need, drops entries it can't read, and reads an older record as before", () => {
  const record: WorkRecord = {
    v: 1,
    sessionID: "ses_1",
    rev: 4,
    links: [],
    needs: [],
    resolved: [
      { id: "need_a", by: "user" },
      { id: "need_b", by: "agent" },
    ],
  };
  expect(readWork(session("ses_1", record))).toEqual(record);
  const odd = {
    ...record,
    resolved: [
      { id: "need_a", by: "user" },
      { id: "need_b", by: "robot" },
      { by: "user" },
      "need_c",
      null,
    ],
  };
  expect(readWork(session("ses_1", odd))?.resolved).toEqual([{ id: "need_a", by: "user" }]);
  // No list, an empty one and one that is not a list all read as no field.
  const { resolved: _resolved, ...older } = record;
  expect(readWork(session("ses_1", older))).toEqual(older);
  expect(readWork(session("ses_1", { ...older, resolved: [] }))).toEqual(older);
  expect(readWork(session("ses_1", { ...older, resolved: "need_a" }))).toEqual(older);
});

test("readWork drops malformed entries one by one and keeps the good ones", () => {
  const value = {
    v: 1,
    sessionID: "ses_1",
    rev: 3,
    links: [
      goodLink,
      { ...goodLink, ref: "" },
      { ...goodLink, kind: "discussion" },
      { ...goodLink, title: 5 },
      { ...goodLink, added: "yesterday" },
      null,
      "junk",
      {
        ...goodLink,
        ref: "acme/widget#2",
        title: "Second",
        parent: "acme/widget#1",
        messageID: "m",
        callID: "c",
        agent: "Build",
      },
    ],
    needs: [
      { ...goodNeed, id: "need_bad_call", callID: "" },
      { ...goodNeed, id: "need_bad_created", created: "now" },
      { ...goodNeed, id: "need_bad_title", title: undefined },
      [],
      goodNeed,
    ],
  };
  const read = readWork(session("ses_1", value));
  expect(read).toEqual({
    v: 1,
    sessionID: "ses_1",
    rev: 3,
    links: [
      goodLink,
      {
        ref: "acme/widget#2",
        kind: "pr",
        title: "Second",
        added: 1_700_000_000_000,
        parent: "acme/widget#1",
        messageID: "m",
        callID: "c",
        agent: "Build",
      },
    ],
    needs: [goodNeed],
  });
  // Non-array lists read as empty lists.
  expect(
    readWork(session("ses_1", { v: 1, sessionID: "ses_1", rev: 1, links: {}, needs: "x" })),
  ).toEqual({
    v: 1,
    sessionID: "ses_1",
    rev: 1,
    links: [],
    needs: [],
  });
  // A detail survives and optional fields stay absent when empty.
  const withDetail = readWork(
    session("ses_1", {
      v: 1,
      sessionID: "ses_1",
      rev: 1,
      links: [],
      needs: [{ ...goodNeed, detail: "The detail", agent: "Build" }],
    }),
  );
  expect(withDetail?.needs[0]).toEqual({ ...goodNeed, detail: "The detail", agent: "Build" });
});

test("shortRef drops the repository when it matches the relative one", () => {
  expect(shortRef("acme/widget#12")).toBe("acme/widget#12");
  expect(shortRef("acme/widget#12", "acme/widget#1")).toBe("#12");
  expect(shortRef("Acme/Widget#12", "acme/widget#99")).toBe("#12");
  expect(shortRef("acme/widget#12", "acme/other#1")).toBe("acme/widget#12");
  expect(shortRef("acme/widget#12", undefined)).toBe("acme/widget#12");
  expect(shortRef("junk")).toBe("junk");
});

test("trimSharedPrefix drops the parent's shared leading words and separator", () => {
  expect(trimSharedPrefix("Better Auth reads", "Better Auth reads the admin route")).toBe(
    "The admin route",
  );
  expect(trimSharedPrefix("Better Auth reads", "Better Auth reads: admin route")).toBe(
    "Reads: admin route",
  );
  expect(trimSharedPrefix("Better Auth reads", "better auth reads - admin route")).toBe(
    "Admin route",
  );
  expect(trimSharedPrefix("Better Auth reads", "Better Auth")).toBe("Better Auth");
  expect(trimSharedPrefix("Better Auth reads", "Other title")).toBe("Other title");
  expect(trimSharedPrefix("Auth", "Auth route")).toBe("Route");
  expect(trimSharedPrefix("Auth reads", "Auth only")).toBe("Auth only");
  expect(trimSharedPrefix("Better Auth", "Better Auth reads")).toBe("Reads");
  expect(trimSharedPrefix("a b", "a b")).toBe("a b");
});

test("trimSharedPrefix keeps the whole title when only a reference or punctuation would be left", () => {
  const parent = "repository: the product moves into apps/app";
  expect(trimSharedPrefix(parent, `${parent} (#691)`)).toBe(`${parent} (#691)`);
  expect(trimSharedPrefix(parent, `${parent} - #691`)).toBe(`${parent} - #691`);
  expect(trimSharedPrefix(parent, `${parent} · acme/widget#12`)).toBe(`${parent} · acme/widget#12`);
  // A reference next to words is still a rest.
  expect(trimSharedPrefix(parent, `${parent} (#691) part 2`)).toBe("(#691) part 2");
});

test("checksLabel formats passed over total and hides absent or empty checks", () => {
  expect(checksLabel({ passed: 9, total: 9, state: "pass" })).toBe("9/9");
  expect(checksLabel({ passed: 0, total: 3, state: "fail", failed: ["e2e"] })).toBe("0/3");
  expect(checksLabel({ passed: 0, total: 0, state: "pass" })).toBeNull();
  expect(checksLabel(undefined)).toBeNull();
});

test("a link's watch keeps the valid events once each, in order, and only the ones its kind can watch", () => {
  const read = (link: object) =>
    readWork(session("ses_1", { v: 1, sessionID: "ses_1", rev: 1, links: [link], needs: [] }))!
      .links[0]!;
  expect(read({ ...goodLink, watch: ["merge", "checks", "checks", "bogus", 7] }).watch).toEqual([
    "checks",
    "merge",
  ]);
  expect(
    read({ ...goodLink, kind: "issue", watch: ["checks", "comment", "close", "merge"] }).watch,
  ).toEqual(["comment", "close"]);
  expect(read({ ...goodLink, watch: [] }).watch).toBeUndefined();
  expect(read({ ...goodLink, watch: "checks" }).watch).toBeUndefined();
  expect("watch" in read(goodLink)).toBe(false);
  expect(watchEventsFor("pr")).toEqual(["checks", "review", "comment", "merge", "close"]);
  expect(watchEventsFor("issue")).toEqual(["comment", "close"]);
});

test("the worktree labels count and say what a worktree has", () => {
  expect(worktreesLabel(1)).toBe("1 worktree");
  expect(worktreesLabel(46)).toBe("46 worktrees");
  expect(worktreesLabel(3, true)).toBe("3 other worktrees");
  expect(worktreeMarks({ files: 39, ahead: 0 })).toBe("39 files");
  expect(worktreeMarks({ files: 1, ahead: 2 })).toBe("1 file · ↑2");
  expect(worktreeMarks({ files: 0, ahead: 1 })).toBe("↑1");
  expect(worktreeMarks({ files: 0, ahead: 0 })).toBe("");
});
