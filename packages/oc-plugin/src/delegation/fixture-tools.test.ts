import { expect, test } from "bun:test";
import { findScriptedCall, isScriptedCall, scriptedCall, scriptedState } from "./fixture-tools.js";

type History = Parameters<typeof findScriptedCall>[0];
type Part = NonNullable<ReturnType<typeof findScriptedCall>>;

function execute(id: string, code: string, status: "completed" | "streaming" = "completed"): Part {
  return {
    type: "tool",
    id,
    name: "execute",
    state:
      status === "streaming" ? { status, input: code } : { status, input: { code }, content: [] },
  } as unknown as Part;
}

function turn(id: string, ...content: Part[]): History[number] {
  return { type: "assistant", id, content } as unknown as History[number];
}

const status = scriptedCall("subagent_status", { sessionID: "ses_a" }).args.code as string;
const wait = scriptedCall("subagent_wait", { group: "g" }).args.code as string;

test("a Code Mode tool is matched by the script it ran, not by the outer execute name", () => {
  const calls = [execute("other", wait), execute("mine", status)];
  expect(isScriptedCall(calls[0]!, "subagent_status", { sessionID: "ses_a" })).toBe(false);
  expect(isScriptedCall(calls[1]!, "subagent_status", { sessionID: "ses_a" })).toBe(true);
  // The same tool with other input is another call.
  expect(isScriptedCall(calls[1]!, "subagent_status", { sessionID: "ses_b" })).toBe(false);
  // A streaming part has its input as text and never matches by accident.
  expect(isScriptedCall(execute("s", status, "streaming"), "subagent_status", {})).toBe(false);
});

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

test("a direct tool is matched by name within the current turn", () => {
  const send = {
    type: "tool",
    id: "send",
    name: "subagent_send",
    state: { status: "completed", input: {}, content: [] },
  } as unknown as Part;
  const history = [turn("msg_old", send), turn("msg_new", send, execute("x", wait))];
  expect(findScriptedCall(history, new Set(["msg_old"]), "subagent_send", {})?.id).toBe("send");
  expect(findScriptedCall(history, new Set(["msg_old", "msg_new"]), "subagent_send", {})).toBe(
    undefined,
  );
  // `execute` called directly must also match its own script.
  expect(findScriptedCall(history, new Set(), "execute", { code: wait })?.id).toBe("x");
  expect(findScriptedCall(history, new Set(), "execute", { code: status })).toBeUndefined();
});

test("a refusal inside a script reads as the error a direct call would have recorded", () => {
  const state = {
    status: "completed",
    input: { code: status },
    content: [{ type: "text", text: "refused" }],
    metadata: { error: true },
  } as unknown as Part["state"];
  expect(scriptedState("subagent_status", state)).toMatchObject({
    status: "error",
    error: { message: "refused" },
  });
  // A direct tool or a call that succeeded is returned unchanged.
  expect(scriptedState("subagent_send", state)).toBe(state);
});
