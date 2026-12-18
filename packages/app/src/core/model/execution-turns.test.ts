// executionTurns (rows.ts): each message's execution turn, read in absolute terms. The chat stream's
// differential test (rows-stream.test.ts) checks the incremental turn log against it, not what a turn is.
//   nsh test src/core/model/execution-turns.test.ts
import { expect, test } from "nsh/test";
import type { MessageInfo } from "../types";
import { executionTurns } from "./rows";

const SID = "ses_turns";
const model = { providerID: "p", id: "m" };
const user = (id: string, created: number) => ({ id, type: "user", text: "go", time: { created } }) as unknown as MessageInfo;
const reply = (id: string, created: number, extra: object = {}) =>
  ({ id, type: "assistant", agent: "build", model, content: [], time: { created }, ...extra }) as unknown as MessageInfo;
const idle = (id: string, created: number) => ({ id, type: "idle", time: { created } }) as unknown as MessageInfo;
const notice = (created: number) => ({ id: `msg_fork_notice_${SID}`, type: "synthetic", text: "ctx", time: { created } }) as unknown as MessageInfo;

test("a prompt opens a turn its replies share, idle closes it, and the last reply's failure is the turn's", () => {
  const read = executionTurns([user("u1", 1), reply("a1", 2), idle("i1", 3), user("u2", 4), reply("a2", 5, { error: { message: "boom" } })], undefined, SID);
  expect([...read.turns]).toEqual([["u1", "u1"], ["a1", "u1"], ["i1", "u1"], ["u2", "u2"], ["a2", "u2"]]);
  expect([read.turnId, read.failed]).toEqual(["u2", true]);
  const retrying = executionTurns([user("u1", 1), reply("a1", 2, { error: { message: "boom" }, retry: { attempt: 1 } })], undefined, SID);
  expect(retrying.failed).toBe(false);
  expect(executionTurns([user("u1", 1), reply("a1", 2), idle("i1", 3)], undefined, SID).turnId).toBe(undefined);
});

test("a fork: its notice has no turn, a copied open turn is not running, and the fork's own messages start afresh", () => {
  const copied = [notice(0), user("u1", 10), reply("a1", 20, { finish: "error" })];
  const read = executionTurns(copied, 100, SID);
  expect([...read.turns.keys()]).toEqual(["u1", "a1"]);
  expect([read.turnId, read.failed]).toEqual([undefined, true]);
  // A reply after the fork leaves the copied turn: no turn is open until a prompt.
  const after = executionTurns([...copied, reply("a2", 150)], 100, SID);
  expect([after.turns.get("a2"), after.turnId, after.failed]).toEqual([undefined, undefined, false]);
  const prompted = executionTurns([...copied, user("u2", 150), reply("a3", 160)], 100, SID);
  expect([prompted.turns.get("a3"), prompted.turnId]).toEqual(["u2", "u2"]);
  expect(prompted.created.get("a3")).toBe(160);
});
