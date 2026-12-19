import type { OpenCodeClient } from "@opencode/client";
import { isRecord } from "../shared/record.js";

type Message = Awaited<ReturnType<OpenCodeClient["session"]["context"]>>[number];
type ToolPart = Extract<
  Extract<Message, { type: "assistant" }>["content"][number],
  { type: "tool" }
>;
type ToolState = ToolPart["state"];

/** Registered in Code Mode: agents call these inside `execute` as `tools.delegation.<name>`. */
const codeModeTools = new Set([
  "subagent_wait",
  "subagent_status",
  "subagent_list",
  "subagent_cancel",
  "subagent_archive",
]);

/** The tool call a fake model emits for `name`: Code Mode tools go through `execute`. */
export function scriptedCall(
  name: string,
  input: unknown,
): { name: string; args: Record<string, unknown> } {
  if (!codeModeTools.has(name)) {
    if (!isRecord(input)) throw new TypeError("Expected tool arguments to be an object");
    return { name, args: input };
  }
  return {
    name: "execute",
    args: { code: `return await tools.delegation.${name}(${JSON.stringify(input)});` },
  };
}

/** The script a recorded `execute` call ran, whichever state it is in. */
function recordedCode(state: ToolState): unknown {
  return isRecord(state.input) ? state.input.code : undefined;
}

/**
 * Whether a recorded tool part is the call `scriptedCall(name, input)` produced. A Code Mode tool is
 * an `execute` call, so the outer name is not enough: it must have run that tool's script. A direct
 * tool's recorded input is repaired by OpenCode, so its name decides.
 */
export function isScriptedCall(part: ToolPart, name: string, input: unknown) {
  const call = scriptedCall(name, input);
  if (part.name !== call.name) return false;
  return call.name !== "execute" || recordedCode(part.state) === call.args.code;
}

/** The IDs of the messages a session has now, taken before a scripted prompt starts its turn. */
export async function messageIDs(client: OpenCodeClient, sessionID: string) {
  return new Set((await client.session.context({ sessionID })).map((message) => message.id));
}

/**
 * The part the scripted call left in a message created after `before` (this turn), never an earlier
 * turn's call to the same tool.
 */
export function findScriptedCall(
  history: readonly Message[],
  before: ReadonlySet<string>,
  name: string,
  input: unknown,
): ToolPart | undefined {
  return history
    .flatMap((message) =>
      message.type === "assistant" && !before.has(message.id)
        ? message.content.filter(
            (part): part is ToolPart => part.type === "tool" && isScriptedCall(part, name, input),
          )
        : [],
    )
    .at(-1);
}

/**
 * The state a direct call would leave. `execute` completes even when its nested call is refused
 * and marks that in metadata, so a refusal reads as the error a direct call would have recorded.
 */
export function scriptedState(name: string, state: ToolState): ToolState {
  if (!codeModeTools.has(name) || state.status !== "completed" || state.metadata?.error !== true)
    return state;
  const text = state.content.find((item) => item.type === "text")?.text ?? "";
  return {
    status: "error",
    input: state.input,
    error: { type: "tool", message: text },
    content: state.content,
    metadata: state.metadata,
  };
}

export async function callTool(
  client: OpenCodeClient,
  sessionID: string,
  name: string,
  input: unknown,
  { archivedCaller = false } = {},
) {
  const before = await messageIDs(client, sessionID);
  await client.session.prompt({
    sessionID,
    text: `script:${JSON.stringify({ name, input })}`,
    ...(archivedCaller ? { resume: false } : {}),
  });
  // Stage the call before archive, then wake it with synthetic input, which leaves the archive in
  // place.
  if (archivedCaller) {
    await client.session.update({ sessionID, archived: true });
    await client.session.synthetic({ sessionID, text: "Wake the test turn", resume: true });
  }
  await client.experimental.session.wait({ sessionID });
  const history = await client.session.context({ sessionID });
  const part = findScriptedCall(history, before, name, input);
  if (part === undefined) throw new Error(JSON.stringify(history));
  return scriptedState(name, part.state);
}
