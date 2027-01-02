import { expect, test } from "bun:test";
import { overflowID, overflowRecord } from "./attention-overflow";

const overflow = {
  parentSessionID: "ses_parent",
  destinationHostID: "host_1",
  sessionID: "ses_root",
  episode: 1,
  noticeID: overflowID("ses_parent", "host_1", "ses_root", 1),
  status: "pending" as const,
  resume: true,
};
const read = (value: unknown) => overflowRecord(value, "ses_parent", "host_1", "ses_root");

test("an overflow record is read without extra fields, and a malformed blocked identity refuses it", () => {
  expect(read({ ...overflow, extra: 1 })).toEqual(overflow);
  expect(read({ ...overflow, blocked: null })).toBeUndefined();
  expect(
    read({ ...overflow, blocked: { kind: "form", hostID: "h", sessionID: "s", requestID: "r" } }),
  ).toBeUndefined();
  const blocked = { kind: "question" as const, hostID: "h", sessionID: "s", requestID: "r" };
  expect(read({ ...overflow, blocked: { ...blocked, extra: 1 } })?.blocked).toEqual(blocked);
});
