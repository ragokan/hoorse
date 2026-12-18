import { expect, test } from "bun:test";
import { findScriptedCall, scriptedCall } from "./fixture-tools.js";

type History = Parameters<typeof findScriptedCall>[0];
type Part = NonNullable<ReturnType<typeof findScriptedCall>>;

function execute(id: string, code: string): Part {
  return {
    type: "tool",
    id,
    name: "execute",
    state: { status: "completed", input: { code }, content: [] },
  } as unknown as Part;
}

function turn(id: string, ...content: Part[]): History[number] {
  return { type: "assistant", id, content } as unknown as History[number];
}

const status = scriptedCall("subagent_status", { sessionID: "ses_a" }).args.code as string;
const wait = scriptedCall("subagent_wait", { group: "g" }).args.code as string;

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
