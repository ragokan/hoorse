import { expect, test } from "bun:test";
import { applyOps, applyOpsEach, WorkError } from "./ops.js";
import { WATCH, WORK_LIMITS, type WatchEvent, type WorkOp, type WorkRecord } from "./shared.js";

const NOW = 1_700_000_000_000;

function empty(): WorkRecord {
  return { v: 1, sessionID: "ses_1", rev: 0, links: [], needs: [] };
}

function linkInput(
  ref: string,
  over: Partial<{
    parent: string;
    title: string;
    kind: "issue" | "pr";
    watch: WatchEvent[];
  }> = {},
) {
  return {
    op: "work.link" as const,
    link: {
      ref,
      kind: over.kind ?? ("pr" as const),
      title: over.title ?? `Title ${ref}`,
      ...(over.parent === undefined ? {} : { parent: over.parent }),
      ...(over.watch === undefined ? {} : { watch: over.watch }),
    },
  };
}

test("linking adds a link, bumps rev once, and keeps every other field", () => {
  const record = empty();
  const next = applyOps(record, [linkInput("acme/widget#1")], NOW);
  expect(next).toEqual({
    v: 1,
    sessionID: "ses_1",
    rev: 1,
    links: [{ ref: "acme/widget#1", kind: "pr", title: "Title acme/widget#1", added: NOW }],
    needs: [],
  });
  expect(record.rev).toBe(0);
  expect(record.links).toEqual([]);
});

test("linking is idempotent per ref, case-insensitively, updates the title and keeps an omitted parent", () => {
  const first = applyOps(
    empty(),
    [
      linkInput("acme/widget#1", { title: "Parent issue" }),
      linkInput("acme/widget#2", { parent: "acme/widget#1" }),
    ],
    NOW,
  );
  const again = applyOps(
    first,
    [linkInput("Acme/Widget#2", { parent: "acme/widget#1", title: "  Renamed  " })],
    NOW + 10,
  );
  expect(again.links).toHaveLength(2);
  expect(again.links[1]).toEqual({
    ref: "acme/widget#2",
    kind: "pr",
    parent: "acme/widget#1",
    title: "Renamed",
    added: NOW,
  });
  expect(again.rev).toBe(2);
  // Omitting parent keeps it, as an omitted watch keeps the watch: a re-add that only stops
  // watching leaves the pull request under its issue.
  const watchOnly = applyOps(again, [linkInput("acme/widget#2", { watch: [] })], NOW + 20);
  expect(watchOnly.links[1].parent).toBe("acme/widget#1");
  // Removing and adding it again, in that order, moves it to the top level.
  const detached = applyOps(
    again,
    [{ op: "work.unlink", ref: "acme/widget#2" }, linkInput("acme/widget#2", { title: "Renamed" })],
    NOW + 20,
  );
  expect(detached.links[1]).toEqual({
    ref: "acme/widget#2",
    kind: "pr",
    title: "Renamed",
    added: NOW + 20,
  });
});

test("a link keeps messageID, callID and agent, and preserves them when a later link omits them", () => {
  const next = applyOps(
    empty(),
    [
      {
        op: "work.link",
        link: {
          ref: "acme/widget#1",
          kind: "issue",
          title: "Has provenance",
          messageID: "msg_1",
          callID: "call_1",
          agent: "Build",
        },
      },
    ],
    NOW,
  );
  expect(next.links[0]).toMatchObject({ messageID: "msg_1", callID: "call_1", agent: "Build" });
  const again = applyOps(
    next,
    [linkInput("acme/widget#1", { kind: "issue", title: "Updated" })],
    NOW + 1,
  );
  expect(again.links[0]).toMatchObject({
    title: "Updated",
    messageID: "msg_1",
    callID: "call_1",
    agent: "Build",
    added: NOW,
  });
});

test("link refusals: empty title, long title, bad ref, unknown or self parent, cycle, limit", () => {
  const badRef = () =>
    applyOps(empty(), [{ op: "work.link", link: { ref: "junk", kind: "pr", title: "x" } }]);
  expect(badRef).toThrow(WorkError);
  expect(badRef).toThrow(/valid GitHub/);

  const emptyTitle = () => applyOps(empty(), [linkInput("acme/widget#1", { title: "   " })]);
  expect(emptyTitle).toThrow(/title can't be empty/);
  const longTitle = () =>
    applyOps(empty(), [linkInput("acme/widget#1", { title: "x".repeat(WORK_LIMITS.title + 1) })]);
  expect(longTitle).toThrow(/at most 120 characters/);
  expect(
    applyOps(empty(), [linkInput("acme/widget#1", { title: "x".repeat(WORK_LIMITS.title) })])
      .links[0].title,
  ).toHaveLength(120);

  const missingParent = () =>
    applyOps(empty(), [linkInput("acme/widget#2", { parent: "acme/widget#1" })]);
  expect(missingParent).toThrow(/Link the parent first/);

  const self = () => applyOps(empty(), [linkInput("acme/widget#1", { parent: "acme/widget#1" })]);
  expect(self).toThrow(/nested under itself/);

  const chain = applyOps(
    empty(),
    [linkInput("acme/widget#1"), linkInput("acme/widget#2", { parent: "acme/widget#1" })],
    NOW,
  );
  const cycle = () => applyOps(chain, [linkInput("acme/widget#1", { parent: "acme/widget#2" })]);
  expect(cycle).toThrow(/cycle/);
  // A three-level chain stays allowed.
  const deeper = applyOps(chain, [linkInput("acme/widget#3", { parent: "acme/widget#2" })], NOW);
  expect(deeper.links[2].parent).toBe("acme/widget#2");
});

test("the 50-link limit refuses new links but still updates existing ones", () => {
  const links = Array.from({ length: WORK_LIMITS.links }, (_, index) => `acme/widget#${index + 1}`);
  let record = empty();
  for (const ref of links) record = applyOps(record, [linkInput(ref)], NOW);
  expect(record.links).toHaveLength(WORK_LIMITS.links);
  expect(() => applyOps(record, [linkInput("acme/widget#999")], NOW)).toThrow(/at most 50 links/);
  expect(
    applyOps(record, [linkInput("acme/widget#1", { title: "Still editable" })], NOW).links[0].title,
  ).toBe("Still editable");
});

test("unlinking removes the ref and everything nested under it at any depth", () => {
  const record = applyOps(
    empty(),
    [
      linkInput("acme/widget#1", { kind: "issue" }),
      linkInput("acme/widget#2", { parent: "acme/widget#1" }),
      linkInput("acme/widget#3", { parent: "acme/widget#2" }),
      linkInput("acme/widget#4", { parent: "acme/widget#3" }),
      linkInput("acme/widget#5", { parent: "acme/widget#1" }),
      linkInput("acme/widget#6"),
    ],
    NOW,
  );
  const next = applyOps(record, [{ op: "work.unlink", ref: "ACME/Widget#2" }], NOW + 1);
  expect(next.links.map((link) => link.ref)).toEqual([
    "acme/widget#1",
    "acme/widget#5",
    "acme/widget#6",
  ]);
  const top = applyOps(next, [{ op: "work.unlink", ref: "acme/widget#1" }], NOW + 2);
  expect(top.links.map((link) => link.ref)).toEqual(["acme/widget#6"]);
});

test("unlinking a ref that is not linked, or junk, is a no-op that still bumps rev", () => {
  const record = applyOps(empty(), [linkInput("acme/widget#1")], NOW);
  const next = applyOps(
    record,
    [
      { op: "work.unlink", ref: "acme/other#7" },
      { op: "work.unlink", ref: "junk" },
    ],
    NOW,
  );
  expect(next.links).toEqual(record.links);
  expect(next.rev).toBe(2);
});

test("needs.add trims title and detail, refuses empty title, long fields and the 20-need limit", () => {
  const need = (id: string, over: Partial<{ title: string; detail: string }> = {}) => ({
    op: "needs.add" as const,
    need: {
      id,
      title: over.title ?? "Pick a route",
      ...(over.detail === undefined ? {} : { detail: over.detail }),
      messageID: "msg_1",
      callID: "call_1",
      agent: "Build",
    },
  });
  const added = applyOps(empty(), [need("need_1", { detail: "  the detail  " })], NOW);
  expect(added.needs).toEqual([
    {
      id: "need_1",
      title: "Pick a route",
      detail: "the detail",
      messageID: "msg_1",
      callID: "call_1",
      agent: "Build",
      created: NOW,
    },
  ]);
  expect(() => applyOps(empty(), [need("need_1", { title: " " })])).toThrow(/title can't be empty/);
  expect(() => applyOps(empty(), [need("need_1", { title: "x".repeat(121) })])).toThrow(
    /at most 120/,
  );
  expect(() => applyOps(empty(), [need("need_1", { detail: "d".repeat(1001) })])).toThrow(
    /at most 1000/,
  );
  expect(
    applyOps(empty(), [need("need_1", { detail: "d".repeat(1000) })], NOW).needs[0].detail,
  ).toHaveLength(1000);
  // An empty or whitespace-only detail is dropped.
  expect(
    applyOps(empty(), [need("need_1", { detail: "   " })], NOW).needs[0].detail,
  ).toBeUndefined();

  let record = empty();
  for (let index = 0; index < WORK_LIMITS.needs; index++)
    record = applyOps(record, [need(`need_${index}`)], NOW);
  expect(record.needs).toHaveLength(WORK_LIMITS.needs);
  expect(() => applyOps(record, [need("need_overflow")], NOW)).toThrow(/at most 20 open needs/);
});

test("needs.resolve removes a known id and treats an unknown one as a no-op", () => {
  const record = applyOps(
    empty(),
    [
      {
        op: "needs.add",
        need: { id: "need_a", title: "A", messageID: "msg_1", callID: "call_1" },
      },
      {
        op: "needs.add",
        need: { id: "need_b", title: "B", messageID: "msg_2", callID: "call_2" },
      },
    ],
    NOW,
  );
  const resolved = applyOps(record, [{ op: "needs.resolve", id: "need_a" }], NOW);
  expect(resolved.needs.map((need) => need.id)).toEqual(["need_b"]);
  expect(resolved.rev).toBe(record.rev + 1);
  const unknown = applyOps(resolved, [{ op: "needs.resolve", id: "need_nope" }], NOW);
  expect(unknown.needs).toEqual(resolved.needs);
  expect(unknown.rev).toBe(resolved.rev + 1);
  const already = applyOps(unknown, [{ op: "needs.resolve", id: "need_a" }], NOW);
  expect(already.needs).toEqual(resolved.needs);
});

test("needs.resolve records who resolved the need: the agent unless the op says the user, and only a need that was open", () => {
  const add = (id: string) => ({
    op: "needs.add" as const,
    need: { id, title: id, messageID: "msg_1", callID: "call_1" },
  });
  const open = applyOps(empty(), [add("need_a"), add("need_b"), add("need_c")], NOW);
  // A record that never resolved a need has no field at all.
  expect(open.resolved).toBeUndefined();
  const next = applyOps(
    open,
    [
      { op: "needs.resolve", id: "need_a" },
      { op: "needs.resolve", id: "need_b", by: "user" },
      { op: "needs.resolve", id: "need_nope", by: "user" },
    ],
    NOW,
  );
  expect(next.resolved).toEqual([
    { id: "need_a", by: "agent" },
    { id: "need_b", by: "user" },
  ]);
  // The first resolve stands: a repeat by the other side changes nothing.
  const again = applyOps(next, [{ op: "needs.resolve", id: "need_a", by: "user" }], NOW);
  expect(again.resolved).toEqual(next.resolved);
  // Other ops carry the list through unchanged, and the input record is never touched.
  const linked = applyOps(next, [linkInput("acme/widget#1")], NOW);
  expect(linked.resolved).toEqual(next.resolved);
  expect(open.resolved).toBeUndefined();
});

test("the record keeps the newest resolved needs, WORK_LIMITS.resolved of them", () => {
  let record = empty();
  for (let index = 0; index < WORK_LIMITS.resolved + 5; index++) {
    record = applyOps(
      record,
      [
        { op: "needs.add", need: { id: `need_${index}`, title: "T", messageID: "m", callID: "c" } },
        { op: "needs.resolve", id: `need_${index}`, by: "user" },
      ],
      NOW,
    );
  }
  expect(record.resolved).toHaveLength(WORK_LIMITS.resolved);
  expect(record.resolved?.[0]).toEqual({ id: "need_5", by: "user" });
  expect(record.resolved?.at(-1)).toEqual({ id: `need_${WORK_LIMITS.resolved + 4}`, by: "user" });
});

test("a batch applies in order and a failing op throws before any result exists", () => {
  const record = empty();
  expect(() =>
    applyOps(
      record,
      [
        linkInput("acme/widget#1"),
        { op: "work.link", link: { ref: "acme/widget#2", kind: "pr", title: "" } },
      ],
      NOW,
    ),
  ).toThrow(WorkError);
  const batch = applyOps(
    record,
    [
      linkInput("acme/widget#1", { kind: "issue" }),
      linkInput("acme/widget#2", { parent: "acme/widget#1" }),
      { op: "needs.add", need: { id: "need_1", title: "Do it", messageID: "m", callID: "c" } },
      { op: "needs.resolve", id: "need_1" },
    ],
    NOW,
  );
  expect(batch.rev).toBe(1);
  expect(batch.links).toHaveLength(2);
  expect(batch.needs).toEqual([]);
});

test("linking can set a watch: normalized, ordered, de-duplicated, and kept or replaced on relink", () => {
  const linked = applyOps(
    empty(),
    [
      linkInput("acme/widget#1", { watch: ["review", "checks", "review"] }),
      linkInput("acme/widget#2", { kind: "issue", watch: ["close", "comment"] }),
      linkInput("acme/widget#3", { watch: [] }),
    ],
    NOW,
  );
  expect(linked.links[0].watch).toEqual(["checks", "review"]);
  expect(linked.links[1].watch).toEqual(["comment", "close"]);
  expect("watch" in linked.links[2]).toBe(false);
  expect("watch" in linkInput("acme/widget#9").link).toBe(false);

  // Omitting watch on an existing link keeps its watch.
  const kept = applyOps(linked, [linkInput("acme/widget#1", { title: "Renamed" })], NOW + 1);
  expect(kept.links[0].watch).toEqual(["checks", "review"]);
  expect(kept.links[0].watch).not.toBe(linked.links[0].watch);
  // A list replaces the watch.
  const replaced = applyOps(
    kept,
    [linkInput("acme/widget#1", { watch: ["comment", "merge"] })],
    NOW + 2,
  );
  expect(replaced.links[0].watch).toEqual(["comment", "merge"]);
  // [] clears it.
  const cleared = applyOps(replaced, [linkInput("acme/widget#1", { watch: [] })], NOW + 3);
  expect("watch" in cleared.links[0]).toBe(false);
  // The input record and its watch arrays are left untouched.
  expect(linked.links[0].watch).toEqual(["checks", "review"]);
  expect(linked.rev).toBe(1);
});

test("watch kind restrictions: an issue takes comment and close, and unknown events are refused", () => {
  const issueChecks = () =>
    applyOps(empty(), [linkInput("acme/widget#1", { kind: "issue", watch: ["checks"] })], NOW);
  expect(issueChecks).toThrow(WorkError);
  try {
    issueChecks();
  } catch (error) {
    if (!(error instanceof WorkError)) throw error;
    expect(error.code).toBe("work_invalid");
    expect(error.message).toBe("An issue can only watch comment and close");
  }
  const issueReview = () =>
    applyOps(
      empty(),
      [linkInput("acme/widget#1", { kind: "issue", watch: ["comment", "review"] })],
      NOW,
    );
  expect(issueReview).toThrow(/An issue can only watch comment and close/);
  const unknownEvents: WatchEvent[] = JSON.parse('["bogus"]');
  const unknown = () =>
    applyOps(empty(), [linkInput("acme/widget#1", { watch: unknownEvents })], NOW);
  expect(unknown).toThrow(WorkError);
  expect(unknown).toThrow(/Unknown watch event/);
  const scalar: Parameters<typeof linkInput>[1] = JSON.parse('{"watch":"checks"}');
  const notAList = () => applyOps(empty(), [linkInput("acme/widget#1", scalar)], NOW);
  expect(notAList).toThrow(/list of events/);
  // No link is created when its watch is refused.
  expect(() =>
    applyOps(empty(), [linkInput("acme/widget#1", { kind: "issue", watch: ["merge"] })]),
  ).toThrow(WorkError);
});

test("work.watch sets the exact watch of a linked ref, validates it, and clears with []", () => {
  const linked = applyOps(
    empty(),
    [
      linkInput("acme/widget#1", { watch: ["checks"] }),
      linkInput("acme/widget#2", { kind: "issue" }),
    ],
    NOW,
  );
  const set = applyOps(
    linked,
    [{ op: "work.watch", ref: "ACME/Widget#1", watch: ["close", "review", "close"] }],
    NOW + 1,
  );
  expect(set.links[0].watch).toEqual(["review", "close"]);
  expect(set.rev).toBe(2);
  const issue = applyOps(
    set,
    [{ op: "work.watch", ref: "acme/widget#2", watch: ["comment", "close"] }],
    NOW + 2,
  );
  expect(issue.links[1].watch).toEqual(["comment", "close"]);
  const cleared = applyOps(issue, [{ op: "work.watch", ref: "acme/widget#1", watch: [] }], NOW + 3);
  expect("watch" in cleared.links[0]).toBe(false);
  expect(cleared.links[1].watch).toEqual(["comment", "close"]);

  const unlinked = () =>
    applyOps(linked, [{ op: "work.watch", ref: "acme/widget#9", watch: ["checks"] }], NOW);
  expect(unlinked).toThrow(WorkError);
  try {
    unlinked();
  } catch (error) {
    if (!(error instanceof WorkError)) throw error;
    expect(error.code).toBe("work_invalid");
    expect(error.message).toContain("isn't linked");
  }
  expect(() =>
    applyOps(linked, [{ op: "work.watch", ref: "junk", watch: ["checks"] }], NOW),
  ).toThrow(/valid GitHub/);
  const numericRef: WorkOp = JSON.parse('{"op":"work.watch","ref":5,"watch":["checks"]}');
  expect(() => applyOps(linked, [numericRef], NOW)).toThrow(/must be text/);
  expect(() =>
    applyOps(linked, [{ op: "work.watch", ref: "acme/widget#2", watch: ["checks"] }], NOW),
  ).toThrow("An issue can only watch comment and close");
  const unknownEvents: WatchEvent[] = JSON.parse('["bogus"]');
  expect(() =>
    applyOps(linked, [{ op: "work.watch", ref: "acme/widget#1", watch: unknownEvents }], NOW),
  ).toThrow(/Unknown watch event/);
});

test("the per-session watch limit counts links with a non-empty watch", () => {
  let record = empty();
  for (let number = 1; number <= WATCH.perSession; number++)
    record = applyOps(record, [linkInput(`acme/widget#${number}`, { watch: ["checks"] })], NOW);
  expect(record.links.filter((link) => link.watch?.length)).toHaveLength(WATCH.perSession);

  // Unwatched links are not counted: an extra unwatched link is allowed.
  record = applyOps(record, [linkInput("acme/widget#100")], NOW);
  expect(record.links).toHaveLength(WATCH.perSession + 1);

  const eleventh = () =>
    applyOps(record, [linkInput("acme/widget#101", { watch: ["checks"] })], NOW);
  expect(eleventh).toThrow(WorkError);
  try {
    eleventh();
  } catch (error) {
    if (!(error instanceof WorkError)) throw error;
    expect(error.code).toBe("work_limit");
    expect(error.message).toBe(`A session can watch at most ${WATCH.perSession} items`);
  }
  // Watching an already-linked unwatched ref is refused too.
  expect(() =>
    applyOps(record, [{ op: "work.watch", ref: "acme/widget#100", watch: ["checks"] }], NOW),
  ).toThrow(`at most ${WATCH.perSession} items`);
  // Replacing the watch of an already watched link is allowed.
  expect(
    applyOps(record, [{ op: "work.watch", ref: "acme/widget#1", watch: ["close"] }], NOW).links[0]
      .watch,
  ).toEqual(["close"]);
  // Clearing one watch frees its slot.
  const cleared = applyOps(record, [{ op: "work.watch", ref: "acme/widget#1", watch: [] }], NOW);
  const watchedAgain = applyOps(
    cleared,
    [{ op: "work.watch", ref: "acme/widget#100", watch: ["checks"] }],
    NOW,
  );
  expect(watchedAgain.links.find((link) => link.ref === "acme/widget#100")?.watch).toEqual([
    "checks",
  ]);
});

test("unlinking drops the watch of the removed ref and of every nested link", () => {
  let record = empty();
  const refs = Array.from({ length: WATCH.perSession }, (_, index) => `acme/widget#${index + 1}`);
  for (const ref of refs) record = applyOps(record, [linkInput(ref, { watch: ["checks"] })], NOW);
  // Nest #2 and #3 under #1.
  record = applyOps(
    record,
    [
      linkInput("acme/widget#2", { parent: "acme/widget#1" }),
      linkInput("acme/widget#3", { parent: "acme/widget#2" }),
    ],
    NOW,
  );
  expect(record.links).toHaveLength(WATCH.perSession);
  // At the limit: one more watched link is refused before the unlink.
  expect(() => applyOps(record, [linkInput("acme/widget#20", { watch: ["checks"] })])).toThrow(
    /at most 10 items/,
  );
  const after = applyOps(record, [{ op: "work.unlink", ref: "acme/widget#1" }], NOW + 1);
  expect(after.links.map((link) => link.ref)).toEqual(refs.slice(3));
  expect(after.links.every((link) => link.watch?.length === 1)).toBe(true);
  // The three freed slots allow a new watched link.
  const added = applyOps(after, [linkInput("acme/widget#20", { watch: ["checks"] })], NOW + 2);
  expect(added.links.at(-1)?.watch).toEqual(["checks"]);
});

test("applyOpsEach applies what it can, names each refused op, and bumps rev once", () => {
  const record = empty();
  const { record: next, refused } = applyOpsEach(
    record,
    [
      linkInput("acme/widget#1"),
      // The parent is not linked, so only this op is refused.
      linkInput("acme/widget#2", { parent: "acme/widget#9" }),
      linkInput("acme/widget#3", { parent: "acme/widget#1" }),
      // An issue can't watch checks.
      linkInput("acme/widget#4", { kind: "issue", watch: ["checks"] }),
    ],
    NOW,
  );
  expect(next.links.map((link) => link.ref)).toEqual(["acme/widget#1", "acme/widget#3"]);
  expect(next.rev).toBe(1);
  expect(refused.map((error) => error?.message)).toEqual([
    undefined,
    "Link the parent first",
    undefined,
    "An issue can only watch comment and close",
  ]);
  expect(refused[1]).toBeInstanceOf(WorkError);
  expect(record).toEqual(empty());
});

test("an op refused after it changed a link leaves that link as it was", () => {
  const watched = (number: number) => ({
    ref: `acme/widget#${number}`,
    kind: "pr" as const,
    title: `Watched ${number}`,
    added: NOW,
    watch: ["checks" as const],
  });
  const record: WorkRecord = {
    ...empty(),
    links: Array.from({ length: WATCH.perSession }, (_, index) => watched(index + 1)),
  };
  // The watch limit is checked after the link is added, so a refused add must not stay added.
  const { record: next, refused } = applyOpsEach(
    record,
    [linkInput("acme/widget#99", { watch: ["checks"] }), linkInput("acme/widget#98")],
    NOW + 1,
  );
  expect(refused.map((error) => error?.code)).toEqual(["work_limit", undefined]);
  expect(next.links.map((link) => link.ref)).toEqual([
    ...record.links.map((link) => link.ref),
    "acme/widget#98",
  ]);
  // The same limit still fails the whole call of the strict apply.
  expect(() => applyOps(record, [linkInput("acme/widget#99", { watch: ["checks"] })], NOW)).toThrow(
    WorkError,
  );
});
