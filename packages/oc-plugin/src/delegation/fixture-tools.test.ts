import { expect, test } from "bun:test";
import { findScriptedCall, scriptedCall } from "./fixture-tools.js";

type History = Parameters<typeof findScriptedCall>[0];
type Part = NonNullable<ReturnType<typeof findScriptedCall>>;

function execute(id: string, code: string): Part {
  return {
    type: "tool",
    id,
    name: "execute",
    time: { created: 0 },
    state: { status: "completed", input: { code }, content: [{ type: "text", text: "" }] },
  };
}

function turn(id: string, ...content: Part[]): History[number] {
  return {
    type: "assistant",
    id,
    content,
    agent: "worker",
    model: { id: "test", providerID: "test" },
    time: { created: 0 },
  };
}

const status = scriptedCall("subagent_status", { sessionID: "ses_a" }).args.code;
const wait = scriptedCall("subagent_wait", { group: "g" }).args.code;

if (typeof status !== "string" || typeof wait !== "string")
  throw new Error("Expected execute scripts");
test("a call is found only in a message created after the prompt", () => {
  const history = [
    turn("msg_old", execute("old", status)),
    turn("msg_new", execute("other", wait)),
  ];
  const before = new Set(["msg_old"]);
  // The earlier turn called the very same tool, but this turn did not.
  expect(
    findScriptedCall(history, before, "subagent_status", { sessionID: "ses_a" }),
  ).toBeUndefined();
  expect(findScriptedCall(history, before, "subagent_wait", { group: "g" })?.id).toBe("other");
  history.push(turn("msg_next", execute("mine", status)));
  expect(findScriptedCall(history, before, "subagent_status", { sessionID: "ses_a" })?.id).toBe(
    "mine",
  );
});
