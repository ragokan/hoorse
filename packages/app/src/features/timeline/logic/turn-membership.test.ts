// Which rows share a turn: canonical turn IDs decide; older history without them starts a turn at each trigger.
//   nsh test src/features/timeline/logic/turn-membership.test.ts
import { describe, expect, test } from "nsh/test";
import type { StreamItem } from "./stream-types";
import { continuesTurn, isTurnBoundary, isTurnTrigger, startsNewTurn } from "./turn-membership";

const at = new Date(0);
const user = (turnId?: string) => ({ kind: "user_message", id: "u", turnId, timestamp: at, text: "hi" }) as unknown as StreamItem;
const reply = (turnId?: string) => ({ kind: "assistant_message", id: "a", turnId, timestamp: at, text: "ok" }) as unknown as StreamItem;
const tool = (turnId?: string, data: Record<string, unknown> = { name: "bash" }) =>
  ({ kind: "tool_call", id: "t", turnId, timestamp: at, payload: { source: "agent", data } }) as unknown as StreamItem;

describe("with canonical turn ids", () => {
  test("rows of one id share a turn, even a user message steered into the running one; another id is a new turn", () => {
    expect(continuesTurn(reply("t1"), tool("t1"))).toBe(true);
    expect(continuesTurn(reply("t1"), user("t1"))).toBe(true);
    expect(continuesTurn(reply("t1"), reply("t2"))).toBe(false);
    expect(isTurnBoundary(reply("t1"), user("t2"))).toBe(true);
    expect(isTurnBoundary(reply("t1"), reply("t1"))).toBe(false);
  });
});

describe("without turn ids", () => {
  test("a user message starts a turn; replies and tool calls carry on", () => {
    expect(continuesTurn(reply(), tool())).toBe(true);
    expect(continuesTurn(tool(), reply())).toBe(true);
    expect(continuesTurn(reply(), user())).toBe(false);
    expect(isTurnTrigger(user())).toBe(true);
    expect(isTurnTrigger(tool())).toBe(false);
    expect(isTurnTrigger(reply())).toBe(false);
  });

  test("an id on one side only cannot match, so the trigger rule decides", () => {
    expect(continuesTurn(reply("t1"), tool())).toBe(true);
    expect(continuesTurn(reply("t1"), user())).toBe(false);
    expect(continuesTurn(reply(), user("t1"))).toBe(false);
  });
});

test("the first row starts a turn, and nothing continues a missing neighbour", () => {
  expect(startsNewTurn(reply("t1"), null)).toBe(true);
  expect(startsNewTurn(tool("t1"), reply("t1"))).toBe(false);
  expect(startsNewTurn(user("t2"), reply("t1"))).toBe(true);
  expect(continuesTurn(null, reply())).toBe(false);
  expect(continuesTurn(reply(), null)).toBe(false);
  expect(isTurnBoundary(null, reply())).toBe(false);
});
