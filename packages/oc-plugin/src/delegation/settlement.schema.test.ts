import { expect, test } from "bun:test";
import { ArkErrors } from "arktype/runtime";
import {
  SessionSettlement,
  SessionSettlementOutput,
} from "#aot/src/delegation/settlement.schema.js";
import { settlement } from "./settlement";

test("the RPC output stays strict while a parse keeps the reason and drops unknown keys", () => {
  expect(SessionSettlementOutput).toEqual({
    type: "object",
    properties: {
      running: { type: "boolean" },
      settled: { type: "boolean" },
      settlement: { type: "string", const: settlement },
      reason: { type: "string", enum: ["deadline", "session_missing"] },
      commands: { type: "integer", exclusiveMinimum: 0 },
    },
    required: ["running", "settled", "settlement"],
    additionalProperties: false,
  });
  expect(
    SessionSettlement({ settlement, running: false, settled: false, reason: "deadline", extra: 1 }),
  ).toEqual({ settlement, running: false, settled: false, reason: "deadline" });
  expect(
    SessionSettlement({ settlement: "subtree-v0", running: false, settled: true }),
  ).toBeInstanceOf(ArkErrors);
});
