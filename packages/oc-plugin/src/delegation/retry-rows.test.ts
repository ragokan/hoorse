import { expect, test } from "bun:test";
import { overflowID, overflowRecord } from "./attention-overflow";
import { currentRetry, sweepRetry } from "./cleanup";

const sweep = {
  attempts: 2,
  failures: 3,
  after: 1_800_000_000_000,
  stage: "catalog",
  reason: "service_unavailable",
};
const overflow = {
  parentSessionID: "ses_parent",
  destinationHostID: "host_1",
  sessionID: "ses_root",
  episode: 1,
  noticeID: overflowID("ses_parent", "host_1", "ses_root", 1),
  status: "pending",
  resume: true,
};
const read = (value: unknown) => overflowRecord(value, "ses_parent", "host_1", "ses_root");

test("a sweep retry row is read without the fields it does not declare", () => {
  expect(sweepRetry({ ...sweep, extra: 1 })).toEqual(sweep as never);
  expect(Object.keys(sweepRetry({ ...sweep, extra: 1 }) ?? {}).sort()).toEqual(
    Object.keys(sweep).sort(),
  );
});

test("a stage that only stringifies to a real stage is refused", () => {
  expect(sweepRetry({ ...sweep, stage: ["service"] })).toBeUndefined();
  expect(sweepRetry({ ...sweep, stage: "service" })?.stage).toBe("service");
});

test("a cleanup retry for the operation is read without extra fields", () => {
  const row = { operationID: "op_1", attempts: 2, after: 5 };
  expect(currentRetry({ ...row, extra: 1 }, "op_1")).toEqual(row);
  expect(currentRetry(row, "op_2")).toBeUndefined();
});

test("an overflow record is read without extra fields, and a malformed blocked identity refuses it", () => {
  expect(read({ ...overflow, extra: 1 })).toEqual(overflow as never);
  expect(read({ ...overflow, blocked: null })).toBeUndefined();
  expect(
    read({ ...overflow, blocked: { kind: "form", hostID: "h", sessionID: "s", requestID: "r" } }),
  ).toBeUndefined();
  const blocked = { kind: "question", hostID: "h", sessionID: "s", requestID: "r" };
  expect(read({ ...overflow, blocked: { ...blocked, extra: 1 } })?.blocked).toEqual(
    blocked as never,
  );
});
