import { expect, test } from "bun:test";
import type { SessionInfo } from "@opencode/client";
import { makeClient, OwnServiceError } from "../runtime/own-service";
import { WorkError } from "../work/ops";
import { readWork, type WorkOp } from "../work/shared";
import { writeSessionWork } from "../work/writer";
import { BoardPolicyError } from "./errors";
import { linkItem, type WriteWork } from "./link";

const link = {
  sessionID: "ses_1",
  ref: "acme-co/acme-web#387",
  kind: "issue" as const,
  title: "#387 Fix the login",
};

/** The real work writer over an in-memory session: the metadata it would store comes back. */
function memorySession(id = "ses_1") {
  const state: { metadata: NonNullable<SessionInfo["metadata"]>; updates: number } = {
    metadata: {},
    updates: 0,
  };
  const session = (): SessionInfo => ({
    id,
    metadata: state.metadata,
    projectID: "project",
    location: { directory: "/fixture" },
    time: { created: 1, updated: 1 },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  const client = makeClient({ url: "http://fixture.invalid" });
  client.session.update = async ({ metadata }) => {
    if (!metadata) throw new Error("Expected metadata");
    state.metadata = metadata;
    state.updates++;
  };
  const write: WriteWork = async (sessionID, ops: WorkOp[], signal) => {
    if (sessionID !== id)
      throw Object.assign(new Error("missing"), { _tag: "SessionNotFoundError" });
    return (await writeSessionWork(client, session(), ops, signal ?? new AbortController().signal))
      .after;
  };
  return { state, session, write };
}

test("the link lands in the session's Work record, with no agent and no message to show in chat", async () => {
  const memory = memorySession();
  await linkItem(memory.write, link);
  const record = readWork(memory.session())!;
  expect(record.links).toHaveLength(1);
  expect(record.links[0]).toMatchObject({
    ref: "acme-co/acme-web#387",
    kind: "issue",
    title: "#387 Fix the login",
  });
  expect(record.links[0]).not.toHaveProperty("agent");
  expect(record.links[0]).not.toHaveProperty("messageID");
  expect(record.links[0]).not.toHaveProperty("callID");
  expect(record.links[0].added).toBeGreaterThan(0);
});

test("linking the same item again changes nothing", async () => {
  const memory = memorySession();
  await linkItem(memory.write, link);
  await linkItem(memory.write, link);
  expect(readWork(memory.session())!.links).toHaveLength(1);
  expect(memory.state.updates).toBe(1);
});

test("the op is work.link with the ref, kind and title only; a long title is clipped like the Work card's", async () => {
  const ops: WorkOp[][] = [];
  const capture: WriteWork = async (_id, written) => {
    ops.push(written);
    return { v: 1, sessionID: "ses_1", rev: 1, links: [], needs: [] };
  };
  await linkItem(capture, { ...link, title: "x".repeat(300) });
  const [[op]] = ops;
  expect(op).toMatchObject({ op: "work.link", link: { ref: link.ref, kind: "issue" } });
  if (op.op !== "work.link") throw new Error("Expected work.link");
  expect(Object.keys(op.link).toSorted()).toEqual(["kind", "ref", "title"]);
  expect(Array.from(op.link.title)).toHaveLength(120);
});

test("an unknown session is a refusal, not an error", async () => {
  const memory = memorySession("ses_other");
  await expect(linkItem(memory.write, link)).rejects.toMatchObject({ code: "session_not_found" });
  await expect(linkItem(memory.write, link)).rejects.toBeInstanceOf(BoardPolicyError);
});

test("the work area's own refusals keep their codes", async () => {
  const refuse =
    (error: unknown): WriteWork =>
    async () => {
      throw error;
    };
  await expect(
    linkItem(refuse(new WorkError("work_limit", "A session can have at most 50 links")), link),
  ).rejects.toMatchObject({ code: "work_limit", message: "A session can have at most 50 links" });
  await expect(
    linkItem(refuse(new WorkError("work_invalid", "bad ref")), { ...link, ref: "nope" }),
  ).rejects.toMatchObject({ code: "work_invalid" });
  await expect(
    linkItem(refuse(new OwnServiceError("service_unavailable")), link),
  ).rejects.toMatchObject({ code: "service_unavailable" });
  // Anything else is not the Board's to answer.
  await expect(linkItem(refuse(new Error("boom")), link)).rejects.toThrow("boom");
});

test("a bad ref is the writer's work_invalid, through the real ops", async () => {
  const memory = memorySession();
  await expect(linkItem(memory.write, { ...link, ref: "not a ref" })).rejects.toMatchObject({
    code: "work_invalid",
  });
});
