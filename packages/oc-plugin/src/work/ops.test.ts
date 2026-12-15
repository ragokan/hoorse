import { expect, test } from "bun:test";
import { applyOps, WorkError } from "./ops.js";
import { WORK_LIMITS, type WorkRecord } from "./shared.js";

const NOW = 1_700_000_000_000;

function empty(): WorkRecord {
  return { v: 1, sessionID: "ses_1", rev: 0, links: [], needs: [] };
}

function linkInput(
  ref: string,
  over: Partial<{ parent: string; title: string; kind: "issue" | "pr" }> = {},
) {
  return {
    op: "work.link" as const,
    link: {
      ref,
      kind: over.kind ?? ("pr" as const),
      title: over.title ?? `Title ${ref}`,
      ...(over.parent === undefined ? {} : { parent: over.parent }),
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

test("linking is idempotent per ref, case-insensitively, and updates title and parent", () => {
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
  // Omitting parent re-links at the top level.
  const detached = applyOps(
    again,
    [linkInput("acme/widget#2", { title: "Renamed", parent: undefined })],
    NOW + 20,
  );
  expect(detached.links[1]).toEqual({
    ref: "acme/widget#2",
    kind: "pr",
    title: "Renamed",
    added: NOW,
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
      .links[0]!.title,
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
  expect(deeper.links[2]!.parent).toBe("acme/widget#2");
});

test("the 50-link limit refuses new links but still updates existing ones", () => {
  const links = Array.from({ length: WORK_LIMITS.links }, (_, index) => `acme/widget#${index + 1}`);
  let record = empty();
  for (const ref of links) record = applyOps(record, [linkInput(ref)], NOW);
  expect(record.links).toHaveLength(WORK_LIMITS.links);
  expect(() => applyOps(record, [linkInput("acme/widget#999")], NOW)).toThrow(/at most 50 links/);
  expect(
    applyOps(record, [linkInput("acme/widget#1", { title: "Still editable" })], NOW).links[0]!
      .title,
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
    applyOps(empty(), [need("need_1", { detail: "d".repeat(1000) })], NOW).needs[0]!.detail,
  ).toHaveLength(1000);
  // An empty or whitespace-only detail is dropped.
  expect(
    applyOps(empty(), [need("need_1", { detail: "   " })], NOW).needs[0]!.detail,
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
